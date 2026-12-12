import { containerData } from "./containers.mjs";
import { equipmentPlanKey, equipmentReturns, planIntakeEquip } from "./equipment.mjs";
import { footprint } from "./grid.mjs";
import { confirmDrop, gridDrop, returnMessage, showDrop } from "./inventory-move.mjs";
import { basePhysical, firstFit, physicalItem, placementFor, preflightInventoryBatch, snapshot, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { validInventory, validWeaponState } from "./schema.mjs";

let intakeEquipmentRoute;

function sourceAllowed(item, user) {
  if (!item || item.documentName !== "Item" || item.actor || !physicalItem(item)) return false;
  if (!item.pack) return item.testUserPermission(user, "LIMITED");
  const pack = game.packs.get(item.pack);
  return user === game.user ? Boolean(pack?.visible) : Boolean(pack?.testUserPermission(user, "OBSERVER"));
}

function catalogueInventory(item, id) {
  const old = basePhysical(item);
  const inventory = { ...old, placement: null, worn: false, equippedSlot: null };
  if (inventory.backpack) inventory.backpack = { ...inventory.backpack, id };
  if (inventory.container) inventory.container = { ...inventory.container, id, open: false };
  return inventory;
}

export function catalogueFlags(flags, inventory) {
  const picked = structuredClone(Object.fromEntries(
    ["ammo", "attachment", "consumable", "spriteLayout", "tap"].filter(key => flags[key]).map(key => [key, flags[key]]),
  ));
  if (flags.weapon?.profiles) {
    const profiles = flags.weapon.profiles.filter(profile => !profile.providedBy).map(({ loaded, ammoState, ...profile }) => profile);
    const { workbench, armourQualities } = flags.weapon;
    picked.weapon = structuredClone({ profiles, armourQualities,
      activeId: profiles.find(profile => profile.id === flags.weapon.activeId)?.id ?? profiles[0]?.id ?? null,
      ...(workbench ? { workbench: { ...workbench, installed: [] } } : {}) });
  }
  if (flags.augment?.slot && !containerData(inventory)) picked.augment = { slot: flags.augment.slot, installed: false };
  return { ...picked, inventory };
}

export function prepareNativeCatalogueCopy(item, data) {
  const flags = data.flags?.[moduleId];
  if (!flags || item.pack || item.actor || !data._stats?.compendiumSource) return;
  const copied = catalogueFlags(flags, catalogueInventory(item, item.id ?? foundry.utils.randomID()));
  const flagChanges = Object.fromEntries(["imported", "lastUse", "tapMount"].filter(key => key in flags).map(key => [`-=${key}`, null]));
  if (copied.weapon) {
    copied.weapon["-=lastAttackId"] = null;
    copied.weapon["-=combatSource"] = null;
  }
  const system = { ...data.system };
  if (system.equippable) system.equippable = { ...system.equippable, equipped: false };
  if (Array.isArray(system.itemmodifier)) {
    system.itemmodifier = system.itemmodifier.filter(entry => !entry.flags?.[moduleId]?.qualityMirror);
  }
  item.updateSource({
    [`flags.${moduleId}`]: { ...flagChanges, ...copied },
    system,
    effects: (data.effects ?? []).filter(effect => !effect.flags?.[moduleId]?.protectionProjection),
  });
}

function clean(item, actor, state, destination, id) {
  const data = item.toObject();
  const flags = data.flags?.[moduleId] ?? {};
  const inventory = catalogueInventory(item, id);
  // Catalogue copies discard installed parts, so fit the base geometry.
  const draft = { id: undefined, type: item.type, getFlag: (_scope, key) => key === "inventory" ? inventory
    : key === "weapon" ? undefined : flags[key] };
  const target = destination ?? (inventory.backpack ? { kind: "loose" } : firstFit(draft, state, { personal: true, accessible: true }));
  if (!target) throw new Error("Для предмета нет места в инвентаре.");
  const placed = target.kind === "slot" ? inventory : placementFor(draft, state, target);
  if (placed.placement) {
    const { surface, x, y, rotated } = placed.placement;
    state.bySurface.get(surface).occupants.push({ id, x, y, ...footprint(placed, rotated) });
  }
  const picked = catalogueFlags(flags, placed);
  if (data.system?.equippable) data.system.equippable.equipped = false;
  if (Array.isArray(data.system?.itemmodifier)) {
    data.system.itemmodifier = data.system.itemmodifier.filter(entry => !entry.flags?.[moduleId]?.qualityMirror);
  }
  return {
    name: data.name, type: data.type, img: data.img, system: data.system,
    effects: (data.effects ?? []).filter(effect => !effect.flags?.[moduleId]?.protectionProjection),
    flags: { ...data.flags, [moduleId]: { ...picked, imported: { source: item.uuid, id, actor: actor.uuid } } },
  };
}

export function planIntake(item, actor, options) {
  return planIntakeAs(game.user, item, actor, options);
}

function planIntakeAs(user, item, actor, { destination, id = foundry.utils.randomID() } = {}) {
  if (!actor?.isOwner || !sourceAllowed(item, user)) throw new Error("Источник или персонаж недоступны.");
  if (actor.items.some(entry => entry.getFlag(moduleId, "imported")?.id === id)) return null;
  const data = clean(item, actor, snapshot(actor), destination, id);
  if (destination?.kind !== "slot") return { data, returns: [], updates: [] };
  const draft = { ...data, id, actor, isOwner: true, getFlag: (scope, key) => data.flags?.[scope]?.[key] };
  const plan = planIntakeEquip(actor, draft, destination.slot);
  const returns = equipmentReturns(actor, draft, plan);
  const expected = equipmentPlanKey(actor, draft, plan);
  const [incoming, ...updates] = plan;
  for (const [path, value] of Object.entries(incoming)) {
    if (path !== "_id") foundry.utils.setProperty(data, path, value);
  }
  return { data, returns, updates, expected };
}

export function previewIntake(item, actor, options) {
  return planIntake(item, actor, options)?.data ?? null;
}

export function importItem(item, actor, options) {
  if (intakeEquipmentRoute && options?.destination?.kind === "slot") {
    return intakeEquipmentRoute(item, actor, { ...options, id: options.id ?? foundry.utils.randomID() });
  }
  return importItemLocal(game.user, item, actor, options);
}

export function setIntakeEquipmentRoute(route) {
  intakeEquipmentRoute = route;
}

export function importItemLocal(user, item, actor, options) {
  return writeInventory(async () => {
    if (user !== game.user && !actor?.testUserPermission(user, "OWNER")) throw new Error("Персонаж недоступен.");
    const plan = planIntakeAs(user, item, actor, options);
    if (!plan) return null;
    const { data, updates, expected } = plan;
    if (options?.expected && expected !== options.expected) throw new Error("Экипировка изменилась. Проверь новое положение предметов.");
    if (updates.length) return importReplacing(actor, data, updates);
    const [created] = await actor.createEmbeddedDocuments("Item", [data]);
    if (!created) throw new Error("Foundry отклонил импорт предмета.");
    return created;
  });
}

async function importReplacing(actor, data, updates) {
  const { getProperty, deepClone } = foundry.utils;
  const originals = updates.map(update => {
    const document = actor.items.get(update._id);
    return Object.fromEntries(Object.keys(update).map(key =>
      [key, key === "_id" ? update._id : deepClone(getProperty(document, key)) ?? null]));
  });
  const operations = [
    { action: "create", documentName: "Item", parent: actor, data: [data] },
    { action: "update", documentName: "Item", parent: actor, updates },
  ];
  await preflightInventoryBatch(operations, "Foundry отклонил смену экипировки до записи.");
  try {
    const result = await foundry.documents.modifyBatch(operations);
    if (result?.[0]?.length === 1 && result[1]?.length === updates.length) return result[0][0];
  } catch (error) {
    // Reconcile returned documents even if Foundry throws after accepting part of the batch.
    console.warn("Cyberpunk FFG Armory | Intake batch interrupted", error);
  }
  const receipt = data.flags[moduleId].imported.id;
  const added = actor.items.find(entry => entry.getFlag(moduleId, "imported")?.id === receipt);
  const changed = originals.filter(record => Object.entries(record).some(([key, value]) => key !== "_id"
    && JSON.stringify(getProperty(actor.items.get(record._id), key) ?? null) !== JSON.stringify(value)));
  if (changed.length) await actor.updateEmbeddedDocuments("Item", changed, { recursive: false });
  if (added) await actor.deleteEmbeddedDocuments("Item", [added.id], { cpInventoryTransfer: true });
  throw new Error("Foundry отклонил импорт и смену экипировки.");
}

export async function listSources(query, packId = "") {
  const term = String(query ?? "").trim().toLowerCase();
  const pack = packId && game.packs.get(packId);
  if (packId && (!pack?.visible || pack.documentName !== "Item")) return [];
  const all = pack ? await pack.getIndex({ fields: ["type", "img"] }) : game.items;
  return Array.from(all).filter(item => ["weapon", "armour", "gear", "itemattachment"].includes(item.type)
    && item.name.toLowerCase().includes(term) && (pack || sourceAllowed(item, game.user)))
    .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100)
    .map(item => ({ name: item.name, img: item.img, uuid: item.uuid ?? `Compendium.${pack.collection}.Item.${item._id}` }));
}

export function planLibraryImport(payload, existing) {
  const rows = Array.isArray(payload) ? payload : payload?.schemaVersion === 1 ? payload.items : null;
  if (!Array.isArray(rows) || !rows.length) throw new Error("Ожидается список Item или пакет schemaVersion 1.");
  const seen = new Set(existing.map(item => item.getFlag(moduleId, "catalogueId")).filter(Boolean));
  const records = [];
  const duplicates = [];
  for (const raw of rows) {
    const item = raw?.item ?? raw;
    const key = String(raw?.sourceId ?? raw?.id ?? item?._id ?? "").trim();
    if (!/^[\w.:-]{1,160}$/.test(key) || !item?.name?.trim()
      || !["gear", "armour", "weapon", "itemattachment"].includes(item.type)
      || (item.system != null && typeof item.system !== "object")) throw new Error("В пакете найден некорректный Item.");
    const passport = item.flags?.[moduleId]?.inventory;
    const platform = item.flags?.[moduleId]?.weapon;
    if (passport && !validInventory(passport) || platform && !validWeaponState(platform)) {
      throw new Error(`У «${item.name}» некорректная геометрия или профили.`);
    }
    if (seen.has(key)) {
      duplicates.push(key);
      continue;
    }
    seen.add(key);
    const { _id, _stats, ownership, folder, ...source } = structuredClone(item);
    const { imported, lastUse, ...flags } = source.flags?.[moduleId] ?? {};
    if (source.system?.equippable) source.system.equippable.equipped = false;
    records.push({ ...source, flags: { ...source.flags, [moduleId]: {
      ...flags, catalogueId: key, ...(passport ? { inventory: { ...passport, worn: false, equippedSlot: null, placement: null } } : {}),
      ...(platform ? { weapon: { ...platform, profiles: platform.profiles.map(({ loaded, ammoState, ...profile }) => profile) } } : {}),
    } } });
  }
  return { records, duplicates };
}

export function importLibrary(payload) {
  return writeInventory(async () => {
    if (!game.user.isGM) throw new Error("Пакет предметов импортирует ведущий.");
    const { records, duplicates } = planLibraryImport(payload, Array.from(game.items));
    if (records.length) {
      const imported = await Item.createDocuments(records);
      if (imported?.length !== records.length) throw new Error("Foundry отклонил библиотеку предметов.");
    }
    return { created: records.length, duplicates };
  });
}

export function registerItemIntake(actorFor) {
  Hooks.on("preCreateItem", prepareNativeCatalogueCopy);
  let native;
  let clear = () => {};
  function payload(event) {
    try {
      const { type, uuid } = JSON.parse(event.dataTransfer.getData("text/plain"));
      if (type === "Item" && typeof uuid === "string" && /^(?:Item\.|Compendium\.)/.test(uuid)) return uuid;
    } catch { /* Foundry carries several types of native drag payload. */ }
  }
  function target(event) {
    const zone = event.target.closest("[data-inventory-drop]");
    const actor = actorFor(zone?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    return actor?.isOwner ? { zone, actor } : null;
  }
  function destination(zone, actor, event, size) {
    if (zone.dataset.inventoryDrop === "slot") return { kind: "slot", slot: zone.dataset.slot };
    if (zone.dataset.inventoryDrop === "loose") return { kind: "loose" };
    const surface = snapshot(actor).bySurface.get(zone.dataset.surface);
    if (!surface) throw new Error("Эта сетка недоступна.");
    return gridDrop(zone, surface, { x: event.clientX, y: event.clientY }, size, event.shiftKey);
  }
  function start(event) {
    if (native?.event === event) return;
    const uuid = payload(event);
    if (!uuid) return;
    const session = { uuid, event, id: foundry.utils.randomID() };
    native = session;
    void foundry.utils.fromUuid(uuid).then(item => { session.item = item; }).catch(() => undefined);
  }
  document.addEventListener("dragstart", event => {
    native = undefined;
    // Foundry writes the payload on the draggable row, even when the gesture starts on its image or label.
    const draggable = event.target.closest("[draggable='true']") ?? event.target;
    draggable.addEventListener("dragstart", start, { once: true });
  }, true);
  document.addEventListener("dragstart", start);
  function showNativeTarget(event) {
    clear();
    const host = target(event);
    if (!host || !native || !event.dataTransfer?.types.includes("text/plain")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!native.item) return;
    const { zone, actor } = host;
    const size = basePhysical(native.item);
    let spot;
    let plan;
    let error;
    try {
      spot = destination(zone, actor, event, size);
      plan = planIntake(native.item, actor, { destination: spot, id: native.id });
    } catch (problem) {
      error = problem.message;
    }
    event.dataTransfer.dropEffect = error ? "none" : "copy";
    clear = showDrop(zone, spot, size, error, returnMessage(plan?.returns ?? []));
  }
  document.addEventListener("dragenter", showNativeTarget);
  document.addEventListener("dragover", showNativeTarget);
  document.addEventListener("dragend", () => { clear(); native = undefined; });
  document.addEventListener("dragleave", event => {
    if (!event.relatedTarget?.closest?.("[data-inventory-drop]")) clear();
  });
  document.addEventListener("drop", async event => {
    clear();
    const session = native;
    native = undefined;
    const host = target(event);
    const uuid = payload(event);
    if (!host || !uuid) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      const { zone, actor } = host;
      const item = await foundry.utils.fromUuid(uuid);
      if (!item) throw new Error("Источник предмета недоступен.");
      const spot = destination(zone, actor, event, basePhysical(item));
      const options = { destination: spot, id: session?.uuid === uuid ? session.id : foundry.utils.randomID() };
      const plan = planIntake(item, actor, options);
      if (plan) await confirmDrop(plan, () => importItem(item, actor, { ...options, expected: plan.expected }));
    } catch (error) {
      ui.notifications.warn(error.message);
    }
  }, true);
}
