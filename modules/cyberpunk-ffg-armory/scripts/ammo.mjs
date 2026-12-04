import { physical, writeInventory } from "./inventory.mjs";
import { augmentData } from "./augment-state.mjs";
import { activeProfile, fixtureAmmoFamily, magazineFor, moduleId, weaponState } from "./profiles.mjs";

const weaponPath = `flags.${moduleId}.weapon`;
const quantityPath = "system.quantity.value";
const fixtureAmmo = [["QA — Патроны стандартные", 0], ["QA — Патроны усиленные", 3]];

export function ammunition(item) {
  if (item?.type !== "gear" || physical(item).backpack) return null;
  const definition = item.getFlag(moduleId, "ammo");
  return definition?.family && Number.isSafeInteger(definition.damageBonus) ? definition : null;
}

function quantity(item) {
  const value = Number(item.system.quantity?.value);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function reloadOptions(weapon, magazine) {
  return Array.from(weapon.actor.items).flatMap(item => {
    const definition = ammunition(item);
    const available = definition?.family === magazine.family ? quantity(item) : 0;
    return available > 0 ? [{ id: item.id, name: item.name, available, ...definition }] : [];
  });
}

function replaceProfile(state, profile) {
  return { ...state, profiles: state.profiles.map(entry => entry.id === profile.id ? profile : entry) };
}

function sourceMatches(loaded, item, actor) {
  const definition = ammunition(item);
  return Boolean(definition && loaded?.sourceId === item.id && loaded.sourceActorUuid === actor.uuid
    && loaded.family === definition.family && loaded.damageBonus === definition.damageBonus);
}

function roundsItem(name, img, definition, rounds, size) {
  return {
    name, type: "gear", img,
    system: { quantity: { value: rounds } },
    flags: { [moduleId]: { ammo: definition, inventory: size } },
  };
}

export function planReload(weapon, state, source) {
  const actor = weapon.actor;
  const profile = activeProfile(state);
  const magazine = magazineFor(state, profile);
  const definition = ammunition(source);
  if (!magazine || !definition || definition.family !== magazine.family) throw new Error("Патроны несовместимы с профилем.");
  const previous = profile.loaded;
  const toppingUp = sourceMatches(previous, source, actor);
  const existingRounds = toppingUp ? previous.rounds : 0;
  if (existingRounds >= magazine.capacity) throw new Error("Магазин уже полон.");
  const used = Math.min(magazine.capacity - existingRounds, quantity(source));
  if (used < 1) throw new Error("В пачке закончились патроны.");

  const updates = [{ _id: source.id, [quantityPath]: quantity(source) - used }];
  let returned;
  if (!toppingUp && previous?.family && previous.rounds > 0) {
    const original = actor.items.get(previous.sourceId);
    if (sourceMatches(previous, original, actor)) {
      updates.push({ _id: original.id, [quantityPath]: quantity(original) + previous.rounds });
    } else {
      returned = roundsItem(previous.label, previous.img, {
        family: previous.family, damageBonus: previous.damageBonus,
      }, previous.rounds, previous.size);
    }
  }

  const { w, h } = physical(source);
  const loaded = {
    ...definition, label: source.name, img: source.img, size: { w, h },
    sourceId: source.id, sourceActorUuid: actor.uuid, rounds: existingRounds + used,
  };
  updates.push({ _id: weapon.id, [weaponPath]: replaceProfile(state, { ...profile, loaded }) });
  return { updates, returned };
}

export function reloadWeapon(weapon, profileId, sourceId) {
  return writeInventory(async () => {
    const actor = weapon.actor;
    const state = weaponState(weapon);
    const source = actor?.items.get(sourceId);
    if (!weapon.isOwner || !actor?.isOwner || !actor.items.has(weapon.id) || !source?.isOwner) {
      throw new Error("Нет доступа к оружию или запасу патронов.");
    }
    if (!state || state.activeId !== profileId) throw new Error("Профиль изменился. Открой перезарядку заново.");
    const { updates, returned } = planReload(weapon, state, source);
    if (!returned) return actor.updateEmbeddedDocuments("Item", updates);
    if (!actor.isToken) {
      return foundry.documents.modifyBatch([
        { action: "update", documentName: "Item", parent: actor, updates },
        { action: "create", documentName: "Item", parent: actor, data: [returned] },
      ]);
    }
    const [stack] = await actor.createEmbeddedDocuments("Item", [returned]);
    try {
      return await actor.updateEmbeddedDocuments("Item", updates);
    } catch (error) {
      if (stack) await actor.deleteEmbeddedDocuments("Item", [stack.id]);
      throw error;
    }
  });
}

function familyKey(value) {
  const family = String(value).trim().toLowerCase();
  if (!family || family.length > 40) throw new Error("Семейство патронов должно содержать от 1 до 40 символов.");
  return family;
}

export function saveAmmoDefinition(item, family, bonus) {
  return writeInventory(async () => {
    if (!game.user.isGM || !item.isOwner || item.type !== "gear" || physical(item).backpack
      || item.getFlag(moduleId, "attachment")?.slot || augmentData(item)) {
      throw new Error("Настройка патронов доступна ведущему для предметов снаряжения.");
    }
    const damageBonus = Number(bonus);
    if (!Number.isSafeInteger(damageBonus)) throw new Error("Поправка к урону должна быть целым числом.");
    await item.setFlag(moduleId, "ammo", { family: familyKey(family), damageBonus });
  });
}

export function saveMagazine(weapon, profileId, family, capacity) {
  return writeInventory(async () => {
    if (!game.user.isGM || !weapon.isOwner) throw new Error("Настройка профиля доступна ведущему.");
    const state = weaponState(weapon);
    const profile = state?.profiles.find(entry => entry.id === profileId);
    if (!profile) throw new Error("Профиль уже недоступен.");
    const size = Number(capacity);
    if (!Number.isSafeInteger(size) || size < 1) throw new Error("Ёмкость должна быть целым положительным числом.");
    const key = familyKey(family);
    if (profile.loaded?.rounds > 0 && (size < profile.loaded.rounds || (profile.loaded.family && profile.loaded.family !== key))) {
      throw new Error("В профиле ещё есть заряженные патроны. Сначала израсходуй их.");
    }
    const magazine = { family: key, capacity: size };
    await weapon.setFlag(moduleId, "weapon", replaceProfile(state, { ...profile, magazine }));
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
