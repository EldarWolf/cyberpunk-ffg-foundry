import { accessToSurface, containerData } from "./containers.mjs";
import { augmentData, externalInstalledImplants } from "./augment-state.mjs";
import { basePhysical, physical, physicalItem, requireInventoryAccess, snapshot, writeInventory } from "./inventory.mjs";
import { moduleId, platformState, selectProfile, weaponState } from "./profiles.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";

export const equipmentSlots = Object.freeze([
  { id: "primary", label: "Основная рука" }, { id: "offhand", label: "Вторая рука" },
  { id: "holster", label: "Вторичное оружие" }, { id: "melee", label: "Малое оружие ближнего боя" },
  { id: "head", label: "Голова" }, { id: "face", label: "Лицо" },
  { id: "underlay", label: "Поддоспешник" }, { id: "armour", label: "Корпус" },
  { id: "rig", label: "Разгрузка" }, { id: "backpack", label: "Спина" },
]);

export const retiredEquipmentSlots = Object.freeze(["belt", "accessory1", "accessory2"]);

const path = `flags.${moduleId}.inventory`;
const equipped = "system.equippable.equipped";
const clothingSlots = ["face", "underlay"];
const aliases = { body: "armour", back: "backpack", loadBearingGear: "rig", meleeSlot: "melee",
  weaponSlot1: "primary", weaponSlot2: "offhand", backWeapon: "primary-3" };
let equipmentRoute;
let profileRoute;

export function primarySlot(index) {
  return ["primary", "offhand"][index] ?? `primary-${index + 1}`;
}

function primaryIndex(slot) {
  if (slot === "primary") return 0;
  if (slot === "offhand") return 1;
  const index = /^primary-(\d+)$/.exec(slot)?.[1];
  return Number.isSafeInteger(Number(index)) && Number(index) > 2 ? Number(index) - 1 : -1;
}

export function isPrimarySlot(slot) {
  return primaryIndex(slot) >= 0;
}

export function normalizeEquipmentSlot(slot) {
  return Object.hasOwn(aliases, slot) ? aliases[slot] : slot;
}

export function slotOf(item) {
  const data = physical(item);
  if (data.equippedSlot) return normalizeEquipmentSlot(data.equippedSlot);
  if (data.worn && containerData(data)?.kind === "backpack") return "backpack";
  return null;
}

export function isTwoHanded(item, profile = weaponState(item)?.profiles.find(entry => entry.id === weaponState(item)?.activeId)) {
  if (!item) return false;
  return Number(profile?.hands?.required ?? profile?.hands ?? 0) > 1 || physical(item).twoHanded === true
    || Object.values(item.system?.itemmodifier ?? {}).some(modifier =>
      String(modifier?.name ?? "").toLowerCase().replace(/[^a-z]/g, "") === "twohanded");
}

export function primaryCost(item, profile) {
  if (!item) return 0;
  const value = Number(physical(item).primaryCost ?? item.flags?.["cm-core"]?.inventory?.equipment?.primaryCost);
  return value === 1 || value === 2 ? value : isTwoHanded(item, profile) ? 2 : 1;
}

function capacityModifiers(actor) {
  const raw = actor.flags?.[moduleId]?.equipment?.primaryCapacity
    ?? actor.flags?.["cm-core"]?.equipmentModifiers?.primaryCapacity;
  return listModifiers(raw).map(Number).filter(value => Number.isSafeInteger(value) && value >= 0);
}

function listModifiers(raw) {
  return Array.isArray(raw) ? raw : raw == null ? [] : [raw];
}

export function primaryCapacity(actor) {
  return 2 + capacityModifiers(actor).reduce((total, value) => total + value, 0);
}

function nativeSlots(item, data) {
  const container = containerData(data);
  if (container?.kind === "backpack") return ["backpack"];
  if (["rig", "bandolier"].includes(container?.kind)) return ["rig"];
  const state = weaponState(item);
  const melee = state?.profiles.some(profile => /melee|brawl|lightsaber/i.test(profile.skill))
    || /melee|brawl|lightsaber/i.test(String(item.system?.skill?.value ?? ""));
  const acceptsCombat = item.type === "weapon" || Boolean(state);
  const combat = acceptsCombat ? ["primary", "offhand", ...(primaryCost(item) === 1
    ? ["holster", ...(melee ? ["melee"] : [])] : [])] : [];
  const wear = ["armour", "gear"].includes(item.type) ? ["armour", "head", "rig", "backpack"] : [];
  return [...combat, ...wear];
}

export function suitableSlots(item) {
  if (!physicalItem(item)) return [];
  const data = physical(item);
  const ids = nativeSlots(item, data);
  const allowed = data.allowedSlots ?? item.flags?.["cm-core"]?.inventory?.equipment?.allowedSlots;
  if (!Array.isArray(allowed)) return ids;
  // These positions are explicit designations on the item, with no change to legacy defaults.
  if (Array.isArray(data.allowedSlots) && ["armour", "gear"].includes(item.type) && !containerData(data)) {
    ids.push(...clothingSlots);
  }
  const declared = allowed.map(normalizeEquipmentSlot);
  const declaresPrimary = declared.some(slot => primaryIndex(slot) >= 0);
  return ids.filter(slot => primaryIndex(slot) >= 0 ? declaresPrimary : declared.includes(slot));
}

function setSlot(item, slot, ready) {
  const data = basePhysical(item);
  const worn = Boolean(slot && containerData(data) && ["backpack", "rig", "belt"].includes(slot));
  const update = { _id: item.id, [path]: { ...data, equippedSlot: slot, worn, placement: null } };
  if (item.system && typeof item.system === "object") {
    // The FFG equipped flag on armour contributes to protection. These two slots are for carried clothing.
    update[equipped] = Boolean(slot) && (item.type !== "armour" || !clothingSlots.includes(slot));
  }
  const state = platformState(item);
  if (state) update[qualityProjectionPath] = qualityProjection(item, state, { ready });
  return update;
}

export function loadout(actor) {
  const slots = new Map();
  for (const item of actor.items) {
    if (!physicalItem(item)) continue;
    const slot = slotOf(item);
    if (slot && !slots.has(slot)) slots.set(slot, item);
  }
  return slots;
}

function primaryOrder(slots) {
  return [...slots].filter(([slot]) => primaryIndex(slot) >= 0)
    .sort(([a], [b]) => primaryIndex(a) - primaryIndex(b)).map(([, item]) => item);
}

function handItems(items, cost = primaryCost) {
  const [main = null, second = null] = items;
  return { main, offhand: main && second && cost(main) === 1 && cost(second) === 1 ? second : null };
}

export function primaryLoadout(actor) {
  const items = primaryOrder(loadout(actor));
  const used = items.reduce((total, item) => total + primaryCost(item), 0);
  const capacity = primaryCapacity(actor);
  return { items, itemIds: items.map(item => item.id), used, capacity, free: capacity - used, ...handItems(items) };
}

export function equipmentReady(item) {
  const slot = slotOf(item);
  if (!item.actor || item.type === "armour" || !slot) return Boolean(item.system?.equippable?.equipped);
  if (!isPrimarySlot(slot)) return false;
  const { main, offhand } = primaryLoadout(item.actor);
  return main?.id === item.id || offhand?.id === item.id;
}

export function equipmentRows(actor, slots = loadout(actor)) {
  const primary = primaryLoadout(actor);
  const extra = primary.items.slice(2).map((_, index) => ({ id: primarySlot(index + 2), label: `Primary · ${index + 3}` }));
  const primaryRows = [...equipmentSlots.slice(0, 2), ...extra].map((row, i) => ({
    ...row, item: primary.items[i] ?? null,
    ...(i === 1 && primary.items[i] && !primary.offhand ? { label: "Primary · 2" } : {}),
  }));
  return [...primaryRows, ...equipmentSlots.slice(2).map(row => ({ ...row, item: slots.get(row.id) ?? null }))];
}

export function primarySlotCards(rows) {
  const [main, offhand, ...remaining] = rows;
  const joined = primaryCost(main.item) === 2;
  const reserve = offhand.item && (joined || primaryCost(offhand.item) === 2);
  const hands = joined ? [{ ...main, label: "Primary · обе руки", joined: true }]
    : [main, reserve ? { ...offhand, item: null } : offhand];
  return [...hands, ...remaining, ...(reserve ? [{ ...offhand, id: "primary-reserve", label: "Резерв Primary", noDrop: true }] : [])];
}

export function combatSources(actor) {
  if (!actor?.isOwner) return [];
  const found = [];
  const seen = new Set();
  function add(item, channel) {
    if (!item?.isOwner || seen.has(item.id)
      || (!weaponState(item) && !(item.type === "weapon" && item.system?.skill?.value))) return;
    seen.add(item.id);
    found.push({ item, channel });
  }
  const slots = loadout(actor);
  const primary = primaryLoadout(actor);
  primary.items.forEach(item => add(item, item === primary.offhand ? "offhand" : "primary"));
  add(slots.get("holster"), "sidearm");
  add(slots.get("melee"), "melee");
  // Old equipment continues contributing until its instance is moved or removed.
  for (const id of [...equipmentSlots.slice(4).map(row => row.id), ...retiredEquipmentSlots]) {
    if (!clothingSlots.includes(id)) add(slots.get(id), "integrated");
  }
  for (const item of actor.items) {
    const marker = platformState(item)?.combatSource ?? item.flags?.["cm-core"]?.armoury?.combatSource;
    if (marker?.availability === "always") add(item, marker.kind ?? "digital");
  }
  for (const item of [...Array.from(actor.items).filter(item => augmentData(item)?.installed), ...externalInstalledImplants(actor)]) {
    add(item, "augmetic");
  }
  const state = snapshot(actor);
  for (const surface of state.bySurface.values()) {
    if (accessToSurface(state, surface).tier === "quick") surface.occupants.forEach(entry => add(entry.item, "quick"));
  }
  return found;
}

function canUseSlot(item, slot) {
  const possible = suitableSlots(item);
  return primaryIndex(slot) >= 0 ? possible.includes("primary") : possible.includes(slot);
}

export function planEquip(actor, item, slot, { append = false, replace = false, ready = false } = {}) {
  return planSlots(actor, item, slot, { append, replace, ready });
}

export function planIntakeEquip(actor, item, slot) {
  return planSlots(actor, item, slot, { pendingItem: true, replace: true });
}

function planSlots(actor, item, slot, { append, replace, ready, pendingItem = false }) {
  if (!item || item.actor?.uuid !== actor?.uuid || !actor.isOwner || !item.isOwner || actor.items.has(item.id) === pendingItem
    || !physicalItem(item)) throw new Error("Экипировка недоступна.");
  slot = normalizeEquipmentSlot(slot);
  const old = slotOf(item);
  const before = loadout(actor);
  const oldPrimary = primaryOrder(before);
  if (slot === "offhand" && !append) {
    if (primaryCost(item) === 2) slot = "primary";
    else if (old !== slot && primaryCost(oldPrimary[0]) === 2) {
      throw new Error("Обе руки заняты двуручным предметом. Выбери общую ячейку Primary для замены.");
    }
  }
  if (old === slot && !append) return [];
  if (ready && primaryIndex(old) < 0) throw new Error("Сначала убери оружие в Primary.");
  if (slot !== null && !canUseSlot(item, slot)) throw new Error("Предмет не подходит для выбранного слота.");
  requireInventoryAccess(item, snapshot(actor));
  const next = new Map([...before].filter(([key, equippedItem]) => primaryIndex(key) < 0 && equippedItem !== item));
  const primary = oldPrimary.filter(equippedItem => equippedItem !== item);
  const insertAt = primaryIndex(slot);
  if (insertAt >= 0) {
    const position = append ? primary.length : Math.min(insertAt, primary.length);
    if (!append && primaryIndex(old) < 0 && primary[position]) {
      const [replaced] = primary.splice(position, 1);
      if (old && canUseSlot(replaced, old) && !replace) next.set(old, replaced);
    }
    primary.splice(position, 0, item);
    if (replace && primaryIndex(old) < 0) {
      while (primary.length > 1 && primary.reduce((sum, entry) => sum + primaryCost(entry), 0) > primaryCapacity(actor)) {
        primary.splice(primary.findIndex(entry => entry !== item), 1);
      }
    }
  } else if (slot) {
    const other = next.get(slot);
    if (other && old && canUseSlot(other, old)) {
      const index = primaryIndex(old);
      if (index >= 0) primary.splice(index, 0, other);
      else next.set(old, other);
    }
    next.set(slot, item);
  }
  const used = primary.reduce((sum, entry) => sum + primaryCost(entry), 0);
  const capacity = primaryCapacity(actor);
  if (used > capacity) throw new Error(`Лимит Primary ${used}/${capacity}. Освободи место в основной или второй руке.`);
  primary.forEach((entry, index) => next.set(primarySlot(index), entry));
  const desired = new Map([...next].map(([key, entry]) => [entry, key]));
  const hand = handItems(primary);
  const previousHands = handItems(oldPrimary);
  const changed = [...new Set([item, ...before.values(), ...next.values()])].filter(entry =>
    slotOf(entry) !== (desired.get(entry) ?? null)
    || (entry === hand.main || entry === hand.offhand) !== (entry === previousHands.main || entry === previousHands.offhand));
  if (changed.some(entry => !entry.isOwner)) throw new Error("Слот занят недоступным предметом.");
  return changed.map(entry => {
    const key = desired.get(entry) ?? null;
    return setSlot(entry, key, key === "armour" || entry === hand.main || entry === hand.offhand
      || (key !== null && entry.type === "armour"));
  });
}

export function equipmentPlanKey(actor, item, updates) {
  return JSON.stringify([actor.uuid, item.id, updates.map(update => {
    const source = actor.items.get(update._id) ?? item;
    const current = physical(source);
    return [update._id, slotOf(source), current.placement ?? null, update[path].equippedSlot, primaryCost(source)];
  })]);
}

export function equipmentReturns(actor, item, updates) {
  const slots = new Map(equipmentRows(actor).map(({ id, label }) => [id, label]));
  const before = primaryLoadout(actor);
  const nextPrimary = updates.find(update => update[path].equippedSlot === "primary");
  const joined = nextPrimary && primaryCost(actor.items.get(nextPrimary._id) ?? item) === 2;
  return updates.flatMap(update => {
    const other = actor.items.get(update._id);
    const target = update[path].equippedSlot;
    const reserve = joined && target === "offhand";
    if (!other || other.id === item.id || (slotOf(other) === target && !(reserve && before.offhand === other))) return [];
    const destination = reserve ? "Резерв Primary" : slots.get(target) ?? target ?? "Вне сетки";
    return [{ name: other.name, destination }];
  });
}

export function setEquipmentRoute(route, select) {
  equipmentRoute = route;
  profileRoute = select;
}

export function equipItem(item, slot, options = {}) {
  if (equipmentRoute && item?.actor) return equipmentRoute(item, slot, options);
  return equipItemLocal(item, slot, options);
}

export function equipItemLocal(item, slot, options) {
  return writeInventory(async () => {
    const updates = planEquip(item?.actor, item, slot, options);
    if (options?.expected && equipmentPlanKey(item.actor, item, updates) !== options.expected) {
      throw new Error("Экипировка изменилась. Проверь новое положение предметов.");
    }
    return applyEquipmentUpdates(item.actor, updates);
  });
}

export async function applyEquipmentUpdates(actor, updates) {
  if (!updates.length) return [];
  const count = updates.length;
  if (count > 1 && globalThis.foundry?.documents?.modifyBatch) {
    const preview = { action: "update", documentName: "Item", parent: actor, dryRun: true, updates: structuredClone(updates) };
    await foundry.documents.modifyBatch([preview]);
    if (preview.updates.length !== count) throw new Error("Foundry отклонил смену экипировки до записи.");
  }
  const result = await actor.updateEmbeddedDocuments("Item", updates);
  if (result?.length !== count) throw new Error("Foundry отклонил смену экипировки.");
  return result;
}

export function readyWeapon(item) {
  return equipItem(item, "primary", { ready: true });
}

export function setPrimaryCapacity(actor, values) {
  return writeInventory(() => {
    if (!game.user.isGM || !actor?.isOwner || !Array.isArray(values)
      || values.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error("Модификаторы Primary настраивает ведущий.");
    const capacity = 2 + values.reduce((total, value) => total + value, 0);
    if (!Number.isSafeInteger(capacity) || primaryLoadout(actor).used > capacity) throw new Error("Сначала освободи место в Primary.");
    return actor.setFlag(moduleId, "equipment", { ...actor.flags?.[moduleId]?.equipment, primaryCapacity: values });
  });
}

export function setPrimaryCost(item, value) {
  return writeInventory(() => {
    if (!game.user.isGM || !item?.isOwner || !physicalItem(item) || ![null, 1, 2].includes(value)) {
      throw new Error("Цену Primary настраивает ведущий.");
    }
    const data = basePhysical(item);
    const next = { ...data, primaryCost: value };
    const candidate = { type: item.type, system: item.system, flags: item.flags, getFlag: (scope, key) =>
      key === "inventory" ? next : item.getFlag(scope, key) };
    const cost = primaryCost(candidate);
    const slot = slotOf(item);
    if (item.actor && isPrimarySlot(slot)) {
      const { used, capacity } = primaryLoadout(item.actor);
      if (used - primaryCost(item) + cost > capacity) throw new Error("Сначала освободи место в Primary.");
    }
    if (cost === 2 && ["holster", "melee"].includes(slot)) throw new Error("Сначала убери оружие из текущего слота.");
    return item.setFlag(moduleId, "inventory", next);
  });
}

export function validatePlatformChange(item, state) {
  if (!item.actor) return;
  const slot = slotOf(item);
  if (slot === "holster" || slot === "melee") {
    const active = state?.profiles?.find(entry => entry.id === state.activeId);
    if ((item.type !== "weapon" && !active) || primaryCost(item, active) > 1
      || (slot === "melee" && !state?.profiles?.some(entry => /melee|brawl|lightsaber/i.test(entry.skill)))) {
      throw new Error("Сначала убери оружие из текущего слота экипировки.");
    }
  }
  if (primaryIndex(slot) < 0) return;
  const primary = primaryLoadout(item.actor);
  const active = state?.profiles?.find(entry => entry.id === state.activeId);
  if ((!active && item.type !== "weapon") || primary.used - primaryCost(item) + primaryCost(item, active) > primary.capacity) {
    throw new Error("Сначала освободи место в Primary или перемести оружие.");
  }
}

export function selectEquipmentProfile(item, profileId) {
  if (profileRoute && item?.actor) return profileRoute(item, profileId);
  return selectEquipmentProfileLocal(item, profileId);
}

export function selectEquipmentProfileLocal(item, profileId) {
  return writeInventory(async () => {
    const state = weaponState(item);
    const active = state?.profiles.find(profile => profile.id === profileId);
    if (!active || !item.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id)) {
      throw new Error("Профиль оружия недоступен.");
    }
    if (state.activeId === profileId) return;
    const next = { ...state, activeId: profileId };
    validatePlatformChange(item, next);
    const primary = primaryLoadout(item.actor);
    const hand = handItems(primary.items, entry => primaryCost(entry, entry === item ? active : undefined));
    const ready = hand.main === item || hand.offhand === item;
    if (hand.offhand !== primary.offhand) {
      const updates = [{ _id: item.id, [`flags.${moduleId}.weapon`]: next,
        [qualityProjectionPath]: qualityProjection(item, next, { ready }) }];
      const other = hand.offhand ?? primary.offhand;
      if (other !== item && platformState(other)) {
        updates.push({ _id: other.id, [qualityProjectionPath]: qualityProjection(other, platformState(other),
          { ready: hand.offhand === other }) });
      }
      return (await applyEquipmentUpdates(item.actor, updates))[0];
    }
    return selectProfile(item, profileId, { ready });
  });
}
