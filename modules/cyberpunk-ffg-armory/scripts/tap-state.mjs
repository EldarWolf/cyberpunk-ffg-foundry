import { containerData } from "./containers.mjs";
import { augmentData } from "./augment-state.mjs";
import { applyEquipmentUpdates } from "./equipment.mjs";
import { basePhysical, placementFor, requireInventoryAccess, snapshot, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { tapDefinition, tapLocation, tapLocations, tapMount } from "./tap-data.mjs";

const mountPath = `flags.${moduleId}.tapMount`;
const inventoryPath = `flags.${moduleId}.inventory`;

export function tapState(actor) {
  const entries = Array.from(actor.items).flatMap(item => {
    const data = tapDefinition(item);
    const mount = tapMount(item);
    return data || mount ? [{ item, data, mount }] : [];
  });
  const at = location => entries.filter(entry => entry.mount?.location === location && tapLocation(entry.data?.kind) === location);
  const [device] = at("tap");
  const [firewall] = at("firewall");
  const core = at("core");
  const capacity = device?.data.capacity ?? 0;
  const used = core.reduce((sum, entry) => sum + entry.data.ams, 0);
  const brawn = Number(actor.system?.characteristics?.Brawn?.value);
  const neuralArmor = device ? core.filter(entry => entry.mount.active).reduce((sum, entry) => sum + entry.data.neuralArmor, 0) : 0;
  const baseFirewall = device?.data.firewall;
  const firewallBonus = firewall?.data.bonus ?? 0;
  return { entries, device, firewall, core, storage: at("storage"), capacity, used, free: Math.max(0, capacity - used),
    neuralToughness: Number.isSafeInteger(brawn) ? brawn + neuralArmor : null,
    firewallRating: baseFirewall == null ? null : baseFirewall + firewallBonus, firewallBonus, range: device?.data.range };
}

function assertOwned(actor, item) {
  if (!actor?.isOwner || !item?.isOwner || actor.uuid !== item.actor?.uuid || actor.items.get(item.id) !== item) {
    throw new Error("TAP работает только с предметами из инвентаря этого персонажа.");
  }
}

function returnItem(item, state, destination) {
  const original = tapMount(item).returnPlacement;
  let inventory = placementFor(item, state, { kind: "loose" });
  if (destination) {
    if (destination.kind !== "grid") throw new Error("Сначала верни предмет в инвентарь.");
    inventory = placementFor(item, state, destination);
  } else if (original) {
    try { inventory = placementFor(item, state, { kind: "grid", ...original }); }
    catch { /* The same item returns outside the grid if its cell is occupied or inaccessible. */ }
  }
  const label = state.bySurface.get(inventory.placement?.surface)?.label;
  return { update: { _id: item.id, [mountPath]: null, [inventoryPath]: inventory },
    destination: label ? `${label} · ${inventory.placement.x + 1}, ${inventory.placement.y + 1}` : "Вне сетки" };
}

export function planTapChange(actor, item, location, destination) {
  assertOwned(actor, item);
  const mount = tapMount(item);
  if (location === (mount?.location ?? "inventory")) return { updates: [], returns: [] };
  const tap = tapState(actor);
  const state = snapshot(actor);
  if (location === "inventory") {
    if (tap.device?.item === item && tap.used) throw new Error(`Сначала выгрузи ${tap.used} AMS.`);
    return { updates: [returnItem(item, state, destination).update], returns: [] };
  }
  const data = tapDefinition(item);
  if (!data) throw new Error("Для предмета не настроены параметры TAP.");
  const allowed = tapLocation(data.kind);
  if (allowed !== location) throw new Error(`Этот предмет предназначен для «${tapLocations[allowed]}».`);
  requireInventoryAccess(item, state);
  const inventory = basePhysical(item);
  if (Number(item.system?.quantity?.value ?? 1) !== 1 || inventory.worn || inventory.equippedSlot
    || containerData(inventory) || augmentData(item)) {
    throw new Error("Для установки нужна отдельная единица снаряжения в инвентаре.");
  }
  if (!tap.device && ["core", "firewall"].includes(location)) throw new Error("Сначала установи TAP.");
  if (location === "core" && data.ams > tap.free) throw new Error(`Нужно ${data.ams} AMS, свободно ${tap.free}.`);
  if (location === "tap" && data.capacity < tap.used) {
    throw new Error(`Сначала высвободи ${tap.used - data.capacity} AMS. Программы остались в ядре.`);
  }
  const updates = [{ _id: item.id, [mountPath]: { actorUuid: actor.uuid, itemId: item.id, location, active: false,
    returnPlacement: inventory.placement ?? null }, [inventoryPath]: { ...inventory, placement: null } }];
  const returns = [];
  const replaced = (location === "tap" ? tap.device : location === "firewall" ? tap.firewall : null)?.item;
  if (replaced) {
    assertOwned(actor, replaced);
    const back = returnItem(replaced, snapshot(actor, { omitted: [item.id] }));
    updates.push(back.update);
    returns.push({ name: replaced.name, destination: back.destination });
  }
  return { updates, returns };
}

export function changeTapMount(actor, itemId, location, expected, destination) {
  return writeInventory(() => {
    const plan = planTapChange(actor, actor.items.get(itemId), location, destination);
    if (JSON.stringify(plan.updates) !== expected) throw new Error("Состояние TAP изменилось. Повтори действие.");
    return applyEquipmentUpdates(actor, plan.updates);
  });
}

export function setTapProgramActive(actor, itemId, active) {
  return writeInventory(() => {
    const item = actor.items.get(itemId);
    assertOwned(actor, item);
    const { core, device, capacity, used } = tapState(actor);
    const entry = core.find(candidate => candidate.item === item);
    if (!entry || !device) throw new Error("Сначала загрузи программу в TAP.");
    if (active && used > capacity) throw new Error(`Сначала выгрузи ${used - capacity} AMS.`);
    if (entry.mount.active !== active) return item.update({ [`${mountPath}.active`]: active });
  });
}
