import { physical, requireInventoryAccess, snapshot, writeInventory } from "./inventory.mjs";
import { ammoSnapshot, backpackDespair, backpackRule, backpackSeconds, loadedSources, matchesOutOfAmmo,
  sameAmmunition } from "./ammo-reserve.mjs";
import { accessToSurface, containerData } from "./containers.mjs";
import { canPlace, footprint } from "./grid.mjs";
import { augmentData } from "./augment-state.mjs";
import { activeProfile, fixtureAmmoFamily, magazineFor, moduleId, weaponState } from "./profiles.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { validAmmoDefinition } from "./schema.mjs";
import { qualityList } from "./qualities.mjs";
import { equipmentReady } from "./equipment.mjs";
import { canAuthorItem } from "./item-authority.mjs";

const weaponPath = `flags.${moduleId}.weapon`;
const quantityPath = "system.quantity.value";
const fixtureAmmo = [["QA — Патроны стандартные", 0], ["QA — Патроны усиленные", 3]];

export function ammunition(item) {
  if (item?.type !== "gear" || containerData(physical(item))) return null;
  const definition = item.getFlag(moduleId, "ammo");
  return validAmmoDefinition(definition) ? definition : null;
}

function quantity(item) {
  const value = Number(item.system.quantity?.value);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function reloadOptions(weapon, magazine) {
  const state = snapshot(weapon.actor);
  return Array.from(weapon.actor.items).flatMap(item => {
    const definition = ammunition(item);
    const available = definition?.family === magazine.family && canUseSource(weapon.actor, item, state) ? quantity(item) : 0;
    return available > 0 ? [{ id: item.id, name: item.name, available, ...definition }] : [];
  });
}

export function reloadQuote(weapon, profile, source) {
  const definition = ammunition(source);
  if (!definition || !profile) return null;
  const state = weaponState(weapon);
  const magazine = state && magazineFor(state, profile);
  if (!magazine) return null;
  const backpack = backpackRule(profile, state?.workbench?.installed, definition);
  if (!backpack) return { backpack: false };
  const options = reloadOptions(weapon, magazine).filter(value => sameAmmunition(value, definition));
  return { backpack, reloadUnits: 3 * (definition.reloadUnits ?? 1), duration: backpackSeconds,
    available: options.reduce((total, entry) => total + entry.available, 0) };
}

function replaceProfile(state, profile) {
  return { ...state, profiles: state.profiles.map(entry => entry.id === profile.id ? profile : entry) };
}

function canUseSource(actor, item, state) {
  try {
    if (item?.actor?.uuid !== actor.uuid) return false;
    requireInventoryAccess(item, state);
    return true;
  } catch {
    return false;
  }
}

function roundsItem(name, img, definition, rounds, size) {
  return {
    name, type: "gear", img,
    system: { quantity: { value: rounds } },
    flags: { [moduleId]: { ammo: definition, inventory: size } },
  };
}

function returnReserve(actor, state, previous, quantities) {
  const returns = [];
  if (!previous?.family) return returns;
  const definition = ammoSnapshot(previous);
  for (const source of loadedSources(previous)) {
    if (source.rounds <= 0) continue;
    const item = actor.items.get(source.sourceId);
    if (source.sourceActorUuid === actor.uuid && sameAmmunition(definition, ammunition(item))) {
      quantities.set(item.id, (quantities.get(item.id) ?? quantity(item)) + source.rounds);
      continue;
    }
    const size = { ...source.size };
    const position = source.sourceActorUuid === actor.uuid ? source.placement : null;
    const surface = state.bySurface.get(position?.surface);
    if (surface && accessToSurface(state, surface).allowed) {
      const expected = footprint({ w: 1, h: 1, ...size }, position.rotated);
      const positions = [position, ...Array.from({ length: surface.w * surface.h }, (_, index) =>
        ({ ...position, x: index % surface.w, y: Math.floor(index / surface.w) }))]
        .sort((a, b) => Math.abs(a.x - position.x) + Math.abs(a.y - position.y)
          - Math.abs(b.x - position.x) - Math.abs(b.y - position.y));
      const placed = positions.find(target => canPlace(surface, surface.occupants, { ...target, ...expected }));
      if (placed) {
        size.placement = placed;
        surface.occupants.push({ id: Symbol(), ...placed, ...expected });
      }
    }
    const data = source.data ? structuredClone(source.data)
      : roundsItem(source.label || previous.label, source.img, definition, source.rounds, size);
    data.system.quantity.value = source.rounds;
    data.flags[moduleId] = { ...data.flags[moduleId], ammo: definition, inventory: size };
    returns.push(data);
  }
  return returns;
}

export function planReload(weapon, state, source, { time = 0, loadId } = {}) {
  const actor = weapon.actor;
  const selected = Array.isArray(source) ? source : [source];
  const profile = activeProfile(state);
  const magazine = magazineFor(state, profile);
  const definition = ammunition(selected[0]);
  const inventory = snapshot(actor);
  if (!magazine || !definition || definition.family !== magazine.family
    || selected.some(item => !sameAmmunition(definition, ammunition(item)) || !canUseSource(actor, item, inventory))) {
    throw new Error("Патроны несовместимы с профилем, смешаны или недоступны.");
  }
  if (profile.ammoState === "jammed") throw new Error("Сначала устрани задержку оружия.");
  const capacity = magazine.tracking === "narrative" ? 1 : magazine.capacity;
  const previous = profile.loaded;
  const backpack = backpackRule(profile, state.workbench?.installed, definition);
  if (backpack && previous?.backpack?.fresh && sameAmmunition(previous, definition)) {
    return { updates: [], returns: [], deletions: [] };
  }
  const toppingUp = !backpack && !previous?.backpack && sameAmmunition(previous, definition);
  const existing = toppingUp ? previous.rounds : 0;
  if (existing >= capacity) throw new Error("Магазин уже полон.");
  const quantities = new Map();
  const returns = toppingUp ? [] : returnReserve(actor, inventory, previous, quantities);
  const sources = new Map((toppingUp ? loadedSources(previous) : []).map(entry => [entry.sourceId, { ...entry }]));
  const deleted = [];
  const debited = [];
  const required = backpack ? 3 * (definition.reloadUnits ?? 1) : capacity - existing;
  const candidates = backpack ? [...selected, ...Array.from(actor.items).filter(item =>
    sameAmmunition(definition, ammunition(item)) && canUseSource(actor, item, inventory))] : selected;
  let missing = required;
  for (const item of new Set(candidates)) {
    const available = quantities.get(item.id) ?? quantity(item);
    const used = Math.min(missing, available);
    if (used < 1) continue;
    missing -= used;
    quantities.set(item.id, available - used);
    debited.push(item.id);
    const { w, h, mask, placement } = physical(item);
    const earlier = sources.get(item.id);
    let data;
    if (backpack && available === used) {
      data = item.toObject();
      delete data._id;
      delete data._stats;
      delete data.ownership;
      delete data.folder;
      quantities.delete(item.id);
      deleted.push(item.id);
    }
    sources.set(item.id, {
      sourceId: item.id, sourceActorUuid: actor.uuid, rounds: (earlier?.rounds ?? 0) + used,
      size: { w, h, ...(mask ? { mask } : {}) }, placement: earlier?.placement ?? placement, label: item.name, img: item.img,
      ...(data ? { data } : {}),
    });
  }
  if (backpack && missing) throw new Error(`Backpack: нужно ${required} единиц боеприпасов одного типа.`);
  if (missing === required) throw new Error("В выбранных пачках закончились патроны.");
  const firstSource = sources.values().next().value;
  const loaded = {
    ...ammoSnapshot(definition), label: firstSource.label, img: firstSource.img, size: firstSource.size,
    sourceId: firstSource.sourceId, sourceActorUuid: firstSource.sourceActorUuid,
    rounds: backpack ? capacity : capacity - missing, sources: [...sources.values()],
    ...(loadId ? { loadId } : {}),
    ...(backpack ? { backpack: { id: loadId, fresh: true, readyAt: time + backpackSeconds } } : {}),
  };
  const updates = Array.from(new Set([...debited, ...quantities.keys()])).filter(id => quantities.has(id))
    .map(id => ({ _id: id, [quantityPath]: quantities.get(id) }));
  updates.push({ _id: weapon.id, [weaponPath]: replaceProfile(state, { ...profile, loaded, ammoState: "loaded" }) });
  return { updates, returned: returns[0], returns, deletions: deleted };
}

async function applyAmmoChanges(actor, updates, returns, deletions = []) {
  if (!returns.length && !deletions.length) return actor.updateEmbeddedDocuments("Item", updates);
  const operations = [{ action: "update", documentName: "Item", parent: actor, updates }];
  if (returns.length) operations.push({ action: "create", documentName: "Item", parent: actor, data: returns });
  if (deletions.length) operations.push({ action: "delete", documentName: "Item", parent: actor, ids: deletions });
  const shape = operation => (operation.updates ?? operation.data ?? operation.ids).length;
  const expected = operations.map(shape);
  if (deletions.length) {
    const preview = operations.map(({ updates, data, ids, ...op }) => ({
      ...op, dryRun: true, ...(updates ? { updates: structuredClone(updates) } : {}),
      ...(data ? { data: structuredClone(data) } : {}), ...(ids ? { ids: [...ids] } : {}),
    }));
    await foundry.documents.modifyBatch(preview);
    if (preview.some((op, index) => shape(op) !== expected[index])) throw new Error("Foundry отклонил изменение запаса до записи.");
  }
  const result = await foundry.documents.modifyBatch(operations);
  if (expected.some((length, index) => result?.[index]?.length !== length)) throw new Error("Foundry отклонил изменение запаса.");
  return result;
}

export function reloadWeapon(weapon, profileId, sourceId) {
  return writeInventory(async () => {
    const actor = weapon.actor;
    const state = weaponState(weapon);
    const ids = Array.isArray(sourceId) ? sourceId : [sourceId];
    const sources = ids.map(id => actor?.items.get(id));
    if (!weapon.isOwner || !actor?.isOwner || !actor.items.has(weapon.id) || !sources.length
      || sources.some(source => !source?.isOwner)) {
      throw new Error("Нет доступа к оружию или запасу патронов.");
    }
    requireInventoryAccess(weapon);
    if (!state || state.activeId !== profileId) throw new Error("Профиль изменился. Открой перезарядку заново.");
    const { updates, returns, deletions } = planReload(weapon, state, sources,
      { time: game.time.worldTime, loadId: foundry.utils.randomID() });
    if (!updates.length) return null;
    updates.at(-1)[qualityProjectionPath] = qualityProjection(weapon, updates.at(-1)[weaponPath], { ready: equipmentReady(weapon) });
    return applyAmmoChanges(actor, updates, returns, deletions);
  });
}

export function setAmmoState(weapon, profileId, status, { messageId } = {}) {
  return writeInventory(async () => {
    const state = weaponState(weapon);
    const profile = state?.profiles.find(entry => entry.id === profileId);
    if (!game.user.isGM || !weapon.isOwner || !profile || !magazineFor(state, profile)
      || !["jammed", "depleted", "clear"].includes(status)) throw new Error("Изменение состояния доступно ведущему.");
    if (status === "depleted" && (profile.loaded?.backpack || backpackRule(profile, state.workbench?.installed))
      && !backpackDespair(weapon, profile, game.messages.get(messageId))) {
      throw new Error("Backpack исчерпывается по Despair на карточке текущего заряда.");
    }
    const next = status === "clear" ? (profile.loaded?.rounds > 0 ? "loaded" : "empty") : status;
    const loaded = status === "depleted" ? null : profile.loaded;
    if (profile.ammoState === next && profile.loaded === loaded) return;
    return weapon.setFlag(moduleId, "weapon", replaceProfile(state, { ...profile, loaded, ammoState: next }));
  });
}

export function spendOutOfAmmo(messageId) {
  if (!game.user.isGM) throw new Error("Исчерпание заряда доступно ведущему.");
  return writeInventory(async () => {
    const message = game.messages.get(messageId);
    const result = message?.isContentVisible && message.getFlag(moduleId, "result");
    const weapon = result?.itemUuid && await foundry.utils.fromUuid(result.itemUuid);
    const state = weaponState(weapon);
    const profile = state?.profiles.find(entry => entry.id === result.profileId);
    if (!weapon?.isOwner || !weapon.actor?.items.has(weapon.id) || !matchesOutOfAmmo(weapon, profile, result)) {
      throw new Error("Этот заряд уже исчерпан или заменён.");
    }
    const next = replaceProfile(state, { ...profile, loaded: null, ammoState: "depleted" });
    return weapon.update({ [weaponPath]: next, [qualityProjectionPath]: qualityProjection(weapon, next, { ready: equipmentReady(weapon) }) });
  });
}

export function unloadWeapon(weapon, profileId) {
  return writeInventory(async () => {
    const actor = weapon?.actor;
    const state = weaponState(weapon);
    const profile = state?.profiles.find(entry => entry.id === profileId);
    if (!weapon?.isOwner || !actor?.isOwner || !actor.items.has(weapon.id) || !profile) throw new Error("Профиль недоступен.");
    requireInventoryAccess(weapon);
    if (!profile.loaded) return null;
    const quantities = new Map();
    const returns = returnReserve(actor, snapshot(actor), profile.loaded, quantities);
    const updates = Array.from(quantities, ([id, count]) => ({ _id: id, [quantityPath]: count }));
    const next = replaceProfile(state, { ...profile, loaded: null, ammoState: profile.ammoState === "jammed" ? "jammed" : "empty" });
    updates.push({ _id: weapon.id, [weaponPath]: next, [qualityProjectionPath]: qualityProjection(weapon, next, { ready: equipmentReady(weapon) }) });
    return applyAmmoChanges(actor, updates, returns);
  });
}

export function familyKey(value) {
  const family = String(value).trim().toLowerCase();
  if (!family || family.length > 40) throw new Error("Семейство патронов должно содержать от 1 до 40 символов.");
  return family;
}

export function planAmmoDefinition(item, family, bonus, { ammoKey, reloadUnits, addQualities, removeQualities, replacing = [] } = {}) {
    if (!canAuthorItem(item, game.user) || item.type !== "gear" || physical(item).backpack
      || (physical(item).container && !replacing.includes("container"))
      || (item.getFlag(moduleId, "attachment")?.slot && !replacing.includes("attachment")) || augmentData(item)) {
      throw new Error("Настройка патронов доступна ведущему для предметов снаряжения.");
    }
    const damageBonus = Number(bonus);
    if (!Number.isSafeInteger(damageBonus)) throw new Error("Поправка к урону должна быть целым числом.");
    const units = Number(reloadUnits ?? 1);
    if (!Number.isSafeInteger(units) || units < 1 || units > Math.floor(Number.MAX_SAFE_INTEGER / 3)) {
      throw new Error("Размер единицы перезарядки должен быть целым положительным числом.");
    }
    const before = ammunition(item);
    const effects = { ...before?.effects, ...(addQualities ? { addQualities: qualityList(addQualities) } : {}),
      ...(removeQualities ? { removeQualities: qualityList(removeQualities) } : {}) };
    return { ...before, family: familyKey(family), damageBonus,
      ...(ammoKey ? { ammoKey: familyKey(ammoKey) } : {}), ...(units > 1 ? { reloadUnits: units } : { reloadUnits: 1 }),
      ...(Object.keys(effects).length ? { effects } : {}),
    };
}

export function saveAmmoDefinition(item, family, bonus, options) {
  return writeInventory(() => item.setFlag(moduleId, "ammo", planAmmoDefinition(item, family, bonus, options)));
}

export function saveMagazine(weapon, profileId, family, capacity, tracking = "perShot", backpack = false) {
  return writeInventory(async () => {
    if (!canAuthorItem(weapon, game.user)) throw new Error("Настройка профиля доступна ведущему.");
    const state = weaponState(weapon);
    const profile = state?.profiles.find(entry => entry.id === profileId);
    if (!profile) throw new Error("Профиль уже недоступен.");
    const size = Number(capacity);
    if (!Number.isSafeInteger(size) || size < 1) throw new Error("Ёмкость должна быть целым положительным числом.");
    const key = familyKey(family);
    if (profile.loaded?.rounds > 0 && (size < profile.loaded.rounds || (profile.loaded.family && profile.loaded.family !== key)
      || (profile.magazine?.tracking ?? "perShot") !== tracking || Boolean(profile.houseRules?.backpack) !== backpack)) {
      throw new Error("В профиле ещё есть заряженные патроны. Сначала израсходуй их.");
    }
    const magazine = tracking === "narrative" ? { family: key, capacity: 1, tracking } : { family: key, capacity: size };
    await weapon.setFlag(moduleId, "weapon", replaceProfile(state, {
      ...profile, magazine, houseRules: { ...profile.houseRules, backpack: backpack === true },
    }));
  });
}

export function missingAmmoFixture(actor) {
  return fixtureAmmo.filter(([name]) => !actor.items.some(item => item.name === name && ammunition(item)?.family === fixtureAmmoFamily));
}

export function makeAmmoFixture(actor) {
  return writeInventory(async () => {
    if (!game.user.isGM) return;
    const samples = missingAmmoFixture(actor);
    if (samples.length) await actor.createEmbeddedDocuments("Item", samples.map(([name, damageBonus]) =>
      roundsItem(name, "icons/svg/lightning.svg", { family: fixtureAmmoFamily, damageBonus }, 24, { w: 1, h: 1 })));
  });
}
