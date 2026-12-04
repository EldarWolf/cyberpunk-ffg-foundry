import { canPlace, footprint } from "./grid.mjs";
import { physical, snapshot, transferredData, writeInventory } from "./inventory.mjs";
import { moduleId, weaponState } from "./profiles.mjs";
import { augmentData } from "./augment-state.mjs";

export const attachmentSlots = [
  { key: "stock", label: "Приклад" },
  { key: "muzzle", label: "Дульный слот" },
  { key: "underbarrel", label: "Подствольный слот" },
  { key: "sight", label: "Прицел" },
];

const assets = `modules/${moduleId}/assets/workbench`;
const fixtureFamily = "qa-carbine";
const inventoryPath = `flags.${moduleId}.inventory`;
export const attachmentFields = [
  { key: "damage", label: "Поправка к урону" },
  { key: "critical", label: "Поправка к порогу крита" },
  { key: "boost", label: "Поправка к кубикам усиления" },
  { key: "setback", label: "Поправка к кубикам помехи" },
];

export function weaponVisual(weapon, state = weaponState(weapon)) {
  const config = state?.workbench;
  return {
    baseImage: config?.baseImage || (state?.fixture ? `${assets}/carbine.png` : weapon.img),
    family: config?.family ?? (state?.fixture ? fixtureFamily : ""),
    slots: attachmentSlots.filter(slot => !config?.slots || config.slots.includes(slot.key)),
    installed: config?.installed ?? [],
  };
}

export function attachment(item) {
  if (!item || !["gear", "itemattachment"].includes(item.type) || physical(item).backpack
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
    return item.isOwner && Number.isSafeInteger(amount(item)) && amount(item) > 0 && compatible(definition, visual)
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
  };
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
  const selected = options.filter(({ item, definition }) => selections[definition.slot] === item.id);
  const consumed = selected.filter(({ item }) => amount(item) === 1).map(({ item }) => item.id);
  const decreased = selected.filter(({ item }) => amount(item) > 1).map(({ item }) => ({
    _id: item.id, "system.quantity.value": amount(item) - 1,
  }));
  const removed = visual.installed.filter(entry => !installed.includes(entry));
  const inventory = snapshot(weapon.actor);
  const restored = removed.map(entry => restoreItem(entry, inventory, consumed));
  return { installed, consumed, decreased, restored };
}

export function applyBuild(weapon, selections, original) {
  return writeInventory(async () => {
    const actor = weapon.actor;
    const state = weaponState(weapon);
    if (!state || !weapon.isOwner || !actor?.isOwner || !actor.items.has(weapon.id)) throw new Error("Оружие недоступно.");
    if (JSON.stringify(weaponVisual(weapon, state)) !== original) throw new Error("Сборка изменилась. Открой верстак заново.");
    const { installed, consumed, decreased, restored } = planBuild(weapon, state, selections);
    if (!consumed.length && !decreased.length && !restored.length) return;
    const next = { ...state, workbench: { ...state.workbench, installed } };
    const operations = [{ action: "update", documentName: "Item", parent: actor,
      updates: [{ _id: weapon.id, [`flags.${moduleId}.weapon`]: next }, ...decreased] }];
    if (consumed.length) operations.push({ action: "delete", documentName: "Item", parent: actor, ids: consumed });
    if (restored.length) operations.push({ action: "create", documentName: "Item", parent: actor, data: restored });
    const result = await foundry.documents.modifyBatch(operations);
    if (!result?.[0]?.[0]) throw new Error("Foundry отклонил изменение сборки.");
  });
}

export function saveAttachment(item, values) {
  return writeInventory(async () => {
    if (!game.user.isGM || !item.isOwner || !["gear", "itemattachment"].includes(item.type)
      || physical(item).backpack || item.getFlag(moduleId, "ammo")?.family || augmentData(item)) throw new Error("Этот предмет нельзя настроить как обвес.");
    const slot = values.get("slot");
    if (!attachmentSlots.some(entry => entry.key === slot)) throw new Error("Выбери слот обвеса.");
    const modifiers = Object.fromEntries(attachmentFields.map(({ key }) => [key, Number(values.get(key))]));
    if (!Object.values(modifiers).every(Number.isSafeInteger)) throw new Error("Поправки должны быть целыми числами.");
    await item.setFlag(moduleId, "attachment", {
      slot, profileId: String(values.get("profileId")).trim(), family: String(values.get("family")).trim().toLowerCase(),
      layerImage: String(values.get("layerImage")).trim(), ...modifiers,
    });
  });
}

export function saveWeaponVisual(weapon, values) {
  return writeInventory(async () => {
    const state = weaponState(weapon);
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
