import { canPlace, footprint } from "./grid.mjs";
import { physical, preflightInventoryBatch, requireInventoryAccess, snapshot, transferredData, writeInventory } from "./inventory.mjs";
import { equipmentReady, validatePlatformChange } from "./equipment.mjs";
import { moduleId, platformState } from "./profiles.mjs";
import { augmentData } from "./augment-state.mjs";
import { containerData } from "./containers.mjs";
import { mergeQualities, qualityList } from "./qualities.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { validWeaponState } from "./schema.mjs";

export const attachmentSlots = [
  { key: "stock", label: "Приклад" },
  { key: "muzzle", label: "Дульный слот" },
  { key: "underbarrel", label: "Подствольный слот" },
  { key: "sight", label: "Прицел" },
  { key: "plate", label: "Бронепластина", armour: true },
  { key: "lining", label: "Подкладка", armour: true },
];

const assets = `modules/${moduleId}/assets/workbench`;
const fixtureFamily = "qa-carbine";
const inventoryPath = `flags.${moduleId}.inventory`;
export const attachmentFields = [
  { key: "damage", label: "Поправка к урону" },
  { key: "critical", label: "Поправка к порогу крита" },
  { key: "boost", label: "Поправка к кубикам усиления" },
  { key: "setback", label: "Поправка к кубикам помехи" },
  { key: "soak", label: "Поправка к поглощению" },
  { key: "defence", label: "Поправка к защите" },
];

export function weaponVisual(weapon, state = platformState(weapon)) {
  const config = state?.workbench;
  return {
    baseImage: config?.baseImage || (state?.fixture ? `${assets}/carbine.png` : weapon.img),
    family: config?.family ?? (state?.fixture ? fixtureFamily : ""),
    slots: attachmentSlots.filter(slot => Boolean(slot.armour) === (weapon.type === "armour")
      && (!config?.slots || config.slots.includes(slot.key))),
    installed: config?.installed ?? [],
    hardpoints: Number(weapon.system?.hardpoints?.adjusted ?? weapon.system?.hardpoints?.value ?? 0) || 0,
  };
}

export function attachment(item) {
  if (!item || !["gear", "itemattachment"].includes(item.type) || containerData(physical(item)) || augmentData(item)?.installed
    || item.getFlag(moduleId, "ammo")?.family) return null;
  const definition = item.getFlag(moduleId, "attachment");
  return attachmentSlots.some(slot => slot.key === definition?.slot) ? definition : null;
}

function compatible(definition, visual) {
  return definition && visual.slots.some(slot => slot.key === definition.slot)
    && (!definition.family || definition.family === visual.family);
}

function amount(item) {
  return Number(item.system.quantity?.value ?? 1);
}

export function attachmentOptions(weapon, visual) {
  return Array.from(weapon.actor.items).flatMap(item => {
    const definition = attachment(item);
    if (item === weapon || !item.isOwner || !compatible(definition, visual)) return [];
    try { requireInventoryAccess(item); } catch { return []; }
    return Number.isSafeInteger(amount(item)) && amount(item) > 0
      ? [{ item, definition }] : [];
  });
}

function installedEntry(item, definition) {
  const data = transferredData(item);
  if (data.system.quantity) data.system.quantity.value = 1;
  return { definition, name: item.name, actorUuid: item.actor.uuid, data };
}

export function resolveBuild(visual, options, selections) {
  return visual.slots.flatMap(slot => {
    const current = visual.installed.find(entry => entry.definition.slot === slot.key);
    const selection = selections[slot.key];
    if (selection === "installed" && current) return [current];
    if (!selection) return [];
    const option = options.find(entry => entry.item.id === selection && entry.definition.slot === slot.key);
    if (!option) throw new Error(`Обвес для слота «${slot.label}» больше недоступен.`);
    return [installedEntry(option.item, option.definition)];
  });
}

export function weaponSprite(visual, installed = visual.installed) {
  return {
    baseImage: visual.baseImage,
    layers: installed.filter(entry => entry.definition.layerImage).map(entry => ({
      src: entry.definition.layerImage, name: entry.name, slot: entry.definition.slot,
    })),
  };
}

export function effectiveProfile(profile, installed) {
  const matching = installed.filter(({ definition }) => !definition.profileId || definition.profileId === profile.id);
  const total = key => matching.reduce((sum, { definition }) => sum + (definition[key] ?? 0), 0);
  return {
    ...profile,
    damage: profile.damage + total("damage"),
    critical: profile.critical > 0 ? Math.max(1, profile.critical + total("critical")) : profile.critical,
    attachmentBoost: total("boost"),
    attachmentSetback: total("setback"),
    attachmentNames: matching.map(entry => entry.name),
    qualities: mergeQualities(profile.qualities, [...matching.map(entry => entry.definition), profile.loaded?.effects]),
  };
}

export function attachmentProfiles(state, installed) {
  const generated = installed.flatMap(entry => (entry.definition.profiles ?? []).map(profile => {
    const id = `attachment-${entry.definition.slot}-${profile.id}`;
    const prior = state.profiles.find(candidate => candidate.id === id && candidate.providedBy === entry.definition.slot);
    if (prior?.loaded?.rounds > 0 && !state.workbench?.installed?.includes(entry)) {
      throw new Error("Сначала разряди профиль заменяемого обвеса.");
    }
    return { ...profile, id, providedBy: entry.definition.slot, ...(prior?.loaded ? { loaded: prior.loaded } : {}) };
  }));
  const removed = state.profiles.filter(profile => profile.providedBy && !generated.some(entry => entry.id === profile.id));
  if (removed.some(profile => profile.loaded?.rounds > 0)) throw new Error("Сначала разряди профиль снимаемого обвеса.");
  const profiles = [...state.profiles.filter(profile => !profile.providedBy), ...generated];
  const activeId = profiles.some(profile => profile.id === state.activeId) ? state.activeId : profiles[0]?.id ?? null;
  const next = { ...state, profiles, activeId, workbench: { ...state.workbench, installed } };
  if (!validWeaponState(next)) throw new Error("У обвесов конфликтуют профили.");
  return next;
}

function restoreItem(entry, state, consumed) {
  const data = foundry.utils.deepClone(entry.data);
  const inventory = data.flags?.[moduleId]?.inventory;
  const placement = inventory?.placement;
  if (!placement) return data;
  const surface = state.bySurface.get(placement.surface);
  const box = { ...placement, ...footprint(inventory, placement.rotated) };
  if (state.actorUuid === entry.actorUuid && canPlace(surface, surface?.occupants.filter(occupant => !consumed.includes(occupant.id)) ?? [], box)) {
    // Reserve the cell for subsequent returns in the same build.
    surface.occupants.push({ ...box, id: Symbol() });
  } else {
    foundry.utils.setProperty(data, inventoryPath, { ...inventory, placement: null });
  }
  return data;
}

export function planBuild(weapon, state, selections) {
  const visual = weaponVisual(weapon, state);
  const options = attachmentOptions(weapon, visual);
  const installed = resolveBuild(visual, options, selections);
  if (installed.reduce((sum, entry) => sum + (entry.definition.hardpoints ?? 0), 0) > visual.hardpoints) {
    throw new Error("Недостаточно очков крепления FFG.");
  }
  const selected = options.filter(({ item, definition }) => selections[definition.slot] === item.id);
  const consumed = selected.filter(({ item }) => amount(item) === 1).map(({ item }) => item.id);
  const decreased = selected.filter(({ item }) => amount(item) > 1).map(({ item }) => ({
    _id: item.id, "system.quantity.value": amount(item) - 1,
  }));
  const removed = visual.installed.filter(entry => !installed.includes(entry));
  const inventory = snapshot(weapon.actor);
  const restored = removed.map(entry => restoreItem(entry, inventory, consumed));
  const returns = restored.map((data, index) => {
    const placement = data.flags?.[moduleId]?.inventory?.placement ?? null;
    return {
      name: data.name,
      slot: removed[index].definition.slot,
      placement,
      destination: placement
        ? `${inventory.bySurface.get(placement.surface).label} · столбец ${placement.x + 1}, строка ${placement.y + 1}`
        : "Вне сетки",
    };
  });
  return { installed, consumed, decreased, restored, returns };
}

export function previewBuild(weapon, selections, original) {
  const actor = weapon.actor;
  const state = platformState(weapon);
  if (!state || !weapon.isOwner || !actor?.isOwner || !actor.items.has(weapon.id)) throw new Error("Предмет недоступен.");
  if (JSON.stringify(weaponVisual(weapon, state)) !== original) throw new Error("Сборка изменилась. Сбрось черновик.");
  requireInventoryAccess(weapon);
  const plan = planBuild(weapon, state, selections);
  const next = attachmentProfiles(state, plan.installed);
  validatePlatformChange(weapon, next);
  return { ...plan, next };
}

export function applyBuild(weapon, selections, original, expectedReturns) {
  return writeInventory(async () => {
    const actor = weapon.actor;
    const { consumed, decreased, restored, returns, next } = previewBuild(weapon, selections, original);
    if (expectedReturns && JSON.stringify(returns) !== JSON.stringify(expectedReturns)) {
      throw new Error("Место возврата обвеса изменилось. Проверь предпросмотр и повтори установку.");
    }
    if (!consumed.length && !decreased.length && !restored.length) return;
    const operations = [{ action: "update", documentName: "Item", parent: actor,
      updates: [{ _id: weapon.id, [`flags.${moduleId}.weapon`]: next,
        [qualityProjectionPath]: qualityProjection(weapon, next, { ready: equipmentReady(weapon) }) }, ...decreased] }];
    if (consumed.length) operations.push({ action: "delete", documentName: "Item", parent: actor, ids: consumed });
    if (restored.length) operations.push({ action: "create", documentName: "Item", parent: actor, data: restored });
    const rejection = "Foundry отклонил изменение сборки.";
    const expected = await preflightInventoryBatch(operations, rejection);
    const result = await foundry.documents.modifyBatch(operations);
    if (!expected.every((count, index) => result?.[index]?.length === count)) throw new Error(rejection);
  });
}

export function saveAttachment(item, values) {
  return writeInventory(async () => {
    if (!game.user.isGM || !item.isOwner || !["gear", "itemattachment"].includes(item.type)
      || containerData(physical(item)) || item.getFlag(moduleId, "ammo")?.family || augmentData(item)) throw new Error("Этот предмет нельзя настроить как обвес.");
    const slot = values.get("slot");
    if (!attachmentSlots.some(entry => entry.key === slot)) throw new Error("Выбери слот обвеса.");
    const modifiers = Object.fromEntries(attachmentFields.map(({ key }) => [key, Number(values.get(key))]));
    if (!Object.values(modifiers).every(Number.isSafeInteger)) throw new Error("Поправки должны быть целыми числами.");
    const hardpoints = Number(values.get("hardpoints") ?? 0);
    const profiles = JSON.parse(String(values.get("profiles") || "[]"));
    if (!Number.isSafeInteger(hardpoints) || hardpoints < 0
      || !validWeaponState({ profiles, activeId: profiles[0]?.id ?? null })) throw new Error("Проверь очки крепления и добавляемые профили.");
    await item.setFlag(moduleId, "attachment", {
      slot, profileId: String(values.get("profileId")).trim(), family: String(values.get("family")).trim().toLowerCase(),
      layerImage: String(values.get("layerImage")).trim(), ...modifiers, hardpoints, profiles,
      addQualities: qualityList(String(values.get("addQualities") ?? "").split(",")),
      removeQualities: qualityList(String(values.get("removeQualities") ?? "").split(",")),
    });
  });
}

export function saveWeaponVisual(weapon, values) {
  return writeInventory(async () => {
    const state = platformState(weapon);
    if (!game.user.isGM || !weapon.isOwner || !state) throw new Error("Настройка оружия доступна ведущему.");
    const visual = weaponVisual(weapon, state);
    const family = String(values.get("family")).trim().toLowerCase();
    const slots = attachmentSlots.filter(({ key }) => values.has(key)).map(({ key }) => key);
    if (visual.installed.some(({ definition }) => !slots.includes(definition.slot)
      || (definition.family && definition.family !== family))) throw new Error("Сначала сними несовместимый обвес.");
    await weapon.setFlag(moduleId, "weapon", { ...state, workbench: {
      ...state.workbench, family, slots, baseImage: String(values.get("baseImage")).trim(),
    } });
  });
}

const fixtureAttachments = [
  { name: "QA — Импульсный компенсатор", slot: "muzzle", file: "muzzle", damage: 2, critical: -1 },
  { name: "QA — Коллиматор", slot: "sight", file: "sight", boost: 1 },
];

export function missingAttachmentFixtures(actor) {
  const names = new Set(actor.items.map(item => item.name));
  for (const item of actor.items) for (const entry of weaponVisual(item).installed) names.add(entry.name);
  return fixtureAttachments.filter(entry => !names.has(entry.name));
}

export function makeAttachmentFixture(weapon) {
  return writeInventory(async () => {
    const state = weaponState(weapon);
    if (!game.user.isGM || !state?.fixture || !weapon.isOwner) return;
    const actor = weapon.actor;
    const samples = missingAttachmentFixtures(actor);
    if (samples.length) await actor.createEmbeddedDocuments("Item", samples.map(({ name, file, ...definition }) => ({
      name, type: "gear", img: `icons/svg/${file === "sight" ? "target" : "upgrade"}.svg`,
      system: { quantity: { value: 1 } },
      flags: { [moduleId]: { attachment: {
        ...definition, family: fixtureFamily, profileId: "primary", layerImage: `${assets}/${file}.png`,
      } } },
    })));
  });
}
