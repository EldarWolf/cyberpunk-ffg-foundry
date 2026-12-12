import { canPlace, footprint, gridSpritePath } from "./grid.mjs";
import { geometryForBuild } from "./attachment-geometry.mjs";
import { basePhysical, physical, preflightInventoryBatch, requireInventoryAccess, snapshot, transferredData, writeInventory } from "./inventory.mjs";
import { equipmentReady, validatePlatformChange } from "./equipment.mjs";
import { moduleId, platformState } from "./profiles.mjs";
import { augmentData } from "./augment-state.mjs";
import { containerData } from "./containers.mjs";
import { mergeQualities, qualityList } from "./qualities.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { validWeaponState } from "./schema.mjs";
import { canAuthorItem } from "./item-authority.mjs";
import { composeSprite, hasSpriteLayout, pngAnchors, readSpriteLayout, upgradeMaskKey } from "./sprite-layout.mjs";
import { attachmentCategory, attachmentPlatformKind, platformCategories } from "./attachment-categories.mjs";

const assets = `modules/${moduleId}/assets/workbench`;
const fixtureFamily = "qa-carbine";
const inventoryPath = `flags.${moduleId}.inventory`;
let buildRoute;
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
  const kind = attachmentPlatformKind(weapon, state, basePhysical(weapon));
  return {
    baseImage: config?.baseImage || (state?.fixture ? `${assets}/carbine.png` : weapon.img),
    family: config?.family ?? (state?.fixture ? fixtureFamily : ""),
    kind,
    slots: platformCategories(kind, config?.slots),
    installed: config?.installed ?? [],
    hardpoints: Number(weapon.system?.hardpoints?.adjusted ?? weapon.system?.hardpoints?.value
      ?? (kind === "armour" ? config?.hardpoints : 0)) || 0,
  };
}

export function attachment(item) {
  if (!item || !["gear", "itemattachment"].includes(item.type) || containerData(physical(item)) || augmentData(item)?.installed
    || item.getFlag(moduleId, "ammo")?.family) return null;
  const definition = item.getFlag(moduleId, "attachment");
  return definition && (typeof definition.category === "string" || typeof definition.slot === "string") ? definition : null;
}

export function compatibleAttachment(definition, visual) {
  const category = attachmentCategory(definition);
  return category && visual.slots.some(slot => slot.key === category.key)
    && (!definition.family || definition.family === visual.family);
}

function amount(item) {
  return Number(item.system.quantity?.value ?? 1);
}

export function attachmentOptions(weapon, visual) {
  return Array.from(weapon.actor.items).flatMap(item => {
    const definition = attachment(item);
    if (item === weapon || !item.isOwner || !compatibleAttachment(definition, visual)) return [];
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

export function installedAssignments(visual) {
  const available = new Set(visual.slots.map(({ key }) => key));
  return new Map(visual.installed.map((entry, index) => {
    const category = attachmentCategory(entry.definition);
    const key = category && available.delete(category.key) ? category.key : `legacy-${index}`;
    return [key, entry];
  }));
}

export function resolveBuild(visual, options, selections) {
  const current = installedAssignments(visual);
  const slots = new Map(visual.slots.map(slot => [slot.key, slot]));
  const planned = new Map([...current].filter(([key]) => !slots.has(key) && !Object.hasOwn(selections, key)));
  for (const [key, selection] of Object.entries(selections)) {
    const slot = slots.get(key);
    if (!slot && !current.has(key)) throw new Error("Категория обвеса несовместима с платформой.");
    if (!selection) continue;
    if (selection === "installed" && current.has(key)) {
      planned.set(key, current.get(key));
      continue;
    }
    const option = slot && options.find(entry => entry.item.id === selection && attachmentCategory(entry.definition)?.key === key);
    if (!option) throw new Error(`Обвес${slot ? ` категории «${slot.label}»` : ""} недоступен или несовместим с платформой.`);
    planned.set(key, installedEntry(option.item, option.definition));
  }
  const installed = [];
  const used = new Set();
  for (const key of new Set([...current.keys(), ...slots.keys()])) {
    const entry = planned.get(key);
    if (!entry) continue;
    const category = attachmentCategory(entry.definition);
    if (category && used.has(category.key)) throw new Error(`В категории «${category.label}» уже есть обвес. Сними лишнюю деталь.`);
    if (category && !compatibleAttachment(entry.definition, visual)) {
      throw new Error(`Категория «${category.label}» несовместима с платформой. Сними эту деталь.`);
    }
    if (category) used.add(category.key);
    installed.push(entry);
  }
  return installed;
}

export function spriteBaseImage(item, visual) {
  return platformState(item) ? visual.baseImage : gridSpritePath(basePhysical(item)) ?? visual.baseImage;
}

export function weaponSprite(visual, installed = visual.installed, item) {
  const sprite = {
    baseImage: visual.baseImage,
    layers: installed.filter(entry => entry.definition.layerImage).map(entry => ({
      src: entry.definition.layerImage, name: entry.name, slot: entry.definition.slot,
    })),
  };
  const layout = readSpriteLayout(item);
  if (!hasSpriteLayout(layout)) return sprite;
  const conditions = new Set(installed.map(entry => upgradeMaskKey(entry.name, entry.definition)));
  return composeSprite({ ...sprite, baseImage: spriteBaseImage(item, visual) }, layout, pngAnchors(), item.img, conditions);
}

export function attachmentBudget(visual, installed) {
  const capacity = visual.hardpoints;
  const used = installed.reduce((sum, entry) => sum + (entry.definition.hardpoints ?? 0), 0);
  const missing = Math.max(0, used - capacity);
  return { used, capacity, missing, remaining: Math.max(0, capacity - used),
    problem: missing ? `Не хватает ${missing} HP` : null };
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
    const key = attachmentCategory(entry.definition)?.key ?? entry.definition.slot;
    const id = `attachment-${key}-${profile.id}`;
    const prior = state.profiles.find(candidate => candidate.id === id && candidate.providedBy === key);
    if (prior?.loaded?.rounds > 0 && !state.workbench?.installed?.includes(entry)) {
      throw new Error("Сначала разряди профиль заменяемого обвеса.");
    }
    return { ...profile, id, providedBy: key, ...(prior?.loaded ? { loaded: prior.loaded } : {}) };
  }));
  const removed = state.profiles.filter(profile => profile.providedBy && !generated.some(entry => entry.id === profile.id));
  if (removed.some(profile => profile.loaded?.rounds > 0)) throw new Error("Сначала разряди профиль снимаемого обвеса.");
  const profiles = [...state.profiles.filter(profile => !profile.providedBy), ...generated];
  const activeId = profiles.some(profile => profile.id === state.activeId) ? state.activeId : profiles[0]?.id ?? null;
  const next = { ...state, profiles, activeId, workbench: { ...state.workbench, installed } };
  if (!validWeaponState(next)) throw new Error("У обвесов конфликтуют профили.");
  return next;
}

function restoreItem(entry, state) {
  const data = foundry.utils.deepClone(entry.data);
  const inventory = data.flags?.[moduleId]?.inventory;
  const placement = inventory?.placement;
  if (!placement) return data;
  const surface = state.bySurface.get(placement.surface);
  const assembled = geometryForBuild(inventory, data.flags?.[moduleId]?.weapon?.workbench?.installed);
  const box = { ...placement, ...footprint(assembled, placement.rotated) };
  if (state.actorUuid === entry.actorUuid && canPlace(surface, surface?.occupants ?? [], box)) {
    // Reserve the cell for subsequent returns in the same build.
    surface.occupants.push({ ...box, id: Symbol() });
  } else {
    foundry.utils.setProperty(data, inventoryPath, { ...inventory, placement: null });
  }
  return data;
}

function inventoryAfterBuild(weapon, projected, consumed, change) {
  const plans = { omitted: consumed, resized: { id: weapon.id, data: projected } };
  const { placement, before, after } = change;
  if (!placement || (before.w === after.w && before.h === after.h)) return snapshot(weapon.actor, plans);
  const { surface: id } = placement;
  const surface = snapshot(weapon.actor).bySurface.get(id);
  const box = { id: weapon.id, ...placement, ...after };
  const message = `Новый след ${after.w}×${after.h} не помещается на текущих клетках.`;
  if (!surface || !canPlace(surface, [], box)) throw new Error(`${message} Граница сетки или закрытая клетка.`);
  const neighbours = surface.occupants.filter(entry => entry.id !== weapon.id && !consumed.includes(entry.id));
  if (!canPlace(surface, neighbours, box)) throw new Error(`${message} Соседние клетки заняты.`);
  const inventory = snapshot(weapon.actor, plans);
  const remaining = new Set(inventory.bySurface.get(id)?.occupants.map(entry => entry.id));
  if (!remaining.has(weapon.id) || neighbours.some(entry => !remaining.has(entry.id))) {
    throw new Error(`${message} Пересекается с сохранённой позицией другой вещи.`);
  }
  return inventory;
}

export function buildPlacement(weapon, saved, installed) {
  const base = basePhysical(weapon);
  const rotated = Boolean(base.placement?.rotated);
  const before = footprint(geometryForBuild(base, saved), rotated);
  const after = footprint(geometryForBuild(base, installed), rotated);
  return { before, after, placement: base.placement ?? null, equippedSlot: base.equippedSlot ?? null };
}

export function planBuild(weapon, state, selections) {
  const visual = weaponVisual(weapon, state);
  const options = attachmentOptions(weapon, visual);
  const installed = resolveBuild(visual, options, selections);
  const { problem } = attachmentBudget(visual, installed);
  if (problem) throw new Error(problem);
  const selected = options.filter(({ item, definition }) => selections[attachmentCategory(definition).key] === item.id);
  const consumed = selected.filter(({ item }) => amount(item) === 1).map(({ item }) => item.id);
  const decreased = selected.filter(({ item }) => amount(item) > 1).map(({ item }) => ({
    _id: item.id, "system.quantity.value": amount(item) - 1,
  }));
  const removed = [...installedAssignments(visual)].filter(([, entry]) => !installed.includes(entry));
  const placement = buildPlacement(weapon, visual.installed, installed);
  const projected = geometryForBuild(basePhysical(weapon), installed);
  const inventory = inventoryAfterBuild(weapon, projected, consumed, placement);
  const restored = removed.map(([, entry]) => restoreItem(entry, inventory));
  const returns = restored.map((data, index) => {
    const placement = data.flags?.[moduleId]?.inventory?.placement ?? null;
    return {
      name: data.name,
      slot: removed[index][0],
      placement,
      destination: placement
        ? `${inventory.bySurface.get(placement.surface).label} · столбец ${placement.x + 1}, строка ${placement.y + 1}`
        : "Вне сетки",
    };
  });
  return { installed, consumed, decreased, restored, returns, placement };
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

export function setAttachmentBuildRoute(route) {
  buildRoute = route;
}

export function applyBuild(weapon, selections, original, expectedReturns, expectedPlacement) {
  return buildRoute
    ? buildRoute(weapon, selections, original, expectedReturns, expectedPlacement)
    : applyBuildLocal(weapon, selections, original, expectedReturns, expectedPlacement);
}

export function applyBuildLocal(weapon, selections, original, expectedReturns, expectedPlacement, user) {
  return writeInventory(async () => {
    const actor = weapon.actor;
    if (user && (!weapon.testUserPermission(user, "OWNER") || !actor.testUserPermission(user, "OWNER")
      || Object.values(selections).some(id => id && id !== "installed" && !actor.items.get(id)?.testUserPermission(user, "OWNER")))) {
      throw new Error("Сборка или выбранный обвес недоступны.");
    }
    const plan = previewBuild(weapon, selections, original);
    const { consumed, decreased, restored, returns, placement, next } = plan;
    if (expectedPlacement && JSON.stringify(placement) !== JSON.stringify(expectedPlacement)) {
      throw new Error("Размер или позиция изменились. Проверь предпросмотр сборки.");
    }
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
    if (JSON.stringify(previewBuild(weapon, selections, original)) !== JSON.stringify(plan)) {
      throw new Error("Сборка или занятость клеток изменились. Проверь предпросмотр.");
    }
    const result = await foundry.documents.modifyBatch(operations);
    if (!expected.every((count, index) => result?.[index]?.length === count)) throw new Error(rejection);
  });
}

export function saveAttachment(item, values) {
  return writeInventory(() => item.setFlag(moduleId, "attachment", planAttachment(item, {
    ...Object.fromEntries(values), profiles: JSON.parse(String(values.get("profiles") || "[]")),
  })));
}

export function planAttachment(item, fields, replacing = []) {
    if (!canAuthorItem(item, game.user) || !["gear", "itemattachment"].includes(item.type)
      || (containerData(physical(item)) && (!replacing.includes("container") || physical(item).backpack))
      || (item.getFlag(moduleId, "ammo")?.family && !replacing.includes("ammo"))
      || augmentData(item)) throw new Error("Этот предмет нельзя настроить как обвес.");
    const previous = item.getFlag(moduleId, "attachment");
    const category = attachmentCategory(fields.category ?? fields.slot)?.key;
    const keepLegacy = fields.category === "" && previous && !attachmentCategory(previous);
    if (!category && !keepLegacy) {
      const error = new Error("Выбери категорию обвеса.");
      error.field = "attachment.category";
      throw error;
    }
    const modifiers = Object.fromEntries(attachmentFields.map(({ key }) => [key, Number(fields[key] ?? 0)]));
    const widthDelta = Number(fields.widthDelta ?? 0);
    const heightDelta = Number(fields.heightDelta ?? 0);
    if (![...Object.values(modifiers), widthDelta, heightDelta].every(Number.isSafeInteger)) {
      throw new Error("Поправки должны быть целыми числами.");
    }
    const hardpoints = Number(fields.hardpoints ?? 0);
    const profiles = fields.profiles.map(profile => ({ ...profile, qualities: qualityList(profile.qualities) }));
    if (!Number.isSafeInteger(hardpoints) || hardpoints < 0
      || !validWeaponState({ profiles, activeId: profiles[0]?.id ?? null })) throw new Error("Проверь очки крепления и добавляемые профили.");
    return {
      ...previous,
      slot: previous?.slot ?? category,
      ...(category ? { category } : {}),
      profileId: String(fields.profileId ?? "").trim(), family: String(fields.family ?? "").trim().toLowerCase(),
      layerImage: String(fields.layerImage ?? "").trim(), ...modifiers, hardpoints, profiles, widthDelta, heightDelta,
      addQualities: qualityList(Array.isArray(fields.addQualities) ? fields.addQualities : String(fields.addQualities ?? "").split(",")),
      removeQualities: qualityList(Array.isArray(fields.removeQualities) ? fields.removeQualities : String(fields.removeQualities ?? "").split(",")),
    };
}

export function saveWeaponVisual(weapon, values) {
  return writeInventory(async () => {
    if (!canAuthorItem(weapon, game.user)) throw new Error("Настройка платформы доступна ведущему.");
    const state = platformState(weapon) ?? { profiles: [], activeId: null };
    const workbench = planWeaponVisual(weapon, state, { family: values.get("family"),
      kind: values.get("kind"), baseImage: values.get("baseImage") });
    await weapon.setFlag(moduleId, "weapon", { ...state, workbench });
  });
}

export function planWeaponVisual(weapon, state, fields) {
  const previous = weaponVisual(weapon);
  const visual = weaponVisual(weapon, state);
  const family = String(fields.family ?? "").trim().toLowerCase();
  const workbench = { ...state.workbench, family, baseImage: String(fields.baseImage ?? "").trim() };
  if (fields.kind === "ranged" || fields.kind === "melee") workbench.kind = fields.kind;
  else if (fields.kind === "" && workbench.kind !== "armour") delete workbench.kind;
  if (visual.kind === "armour") workbench.kind = "armour";
  if (fields.hardpoints !== undefined && visual.kind === "armour" && !weapon.system?.hardpoints) {
    workbench.hardpoints = fields.hardpoints;
  }
  const updated = weaponVisual(weapon, { ...state, workbench });
  if (visual.installed.some(({ definition }) =>
    (definition.family && definition.family !== family)
      || (compatibleAttachment(definition, previous) && !compatibleAttachment(definition, updated)))) {
    throw new Error("Сначала сними несовместимый обвес.");
  }
  return workbench;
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
