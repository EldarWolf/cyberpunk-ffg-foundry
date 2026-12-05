import { containerData } from "./containers.mjs";
import { physical, physicalItem, placementFor, requireInventoryAccess, snapshot, transferredData, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";

const quantityPath = "system.quantity.value";

export function stackOf(item) {
  if (!physicalItem(item) || !item.system?.quantity) return null;
  const data = physical(item);
  if (containerData(data) || data.equippedSlot || data.worn) return null;
  const { key, max, enabled = true } = data.stack ?? {};
  const quantity = Number(item.system.quantity.value);
  if (!enabled || typeof key !== "string" || !key || !Number.isSafeInteger(max) || max < 2
    || !Number.isSafeInteger(quantity) || quantity <= 0) return null;
  return { key, max, quantity };
}

function requireStack(item, expected) {
  const stack = stackOf(item);
  if (!item?.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id) || !stack) {
    throw new Error("Стопка недоступна.");
  }
  if (expected !== stack.quantity) throw new Error("Количество изменилось. Обнови окно стопки.");
  requireInventoryAccess(item);
  return stack;
}

function comparable(item) {
  const data = item.toObject();
  const { quantity, ...system } = data.system;
  const flags = data.flags?.[moduleId] ?? {};
  const { placement, ...inventory } = flags.inventory ?? {};
  return JSON.stringify([item.type, item.name, item.img, system, { ...flags, inventory }, data.effects]);
}

export function planSplit(item, amount, expected, destination) {
  const source = requireStack(item, expected);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount >= source.quantity || amount > source.max) {
    throw new Error("Отдели от стопки часть доступного количества.");
  }
  const state = snapshot(item.actor);
  // A new stack needs its own cells, including when source and destination actor are identical.
  const projected = { type: item.type, actor: item.actor, getFlag: item.getFlag.bind(item), id: undefined };
  const inventory = placementFor(projected, state, destination);
  const data = transferredData(item, inventory);
  data.system.quantity.value = amount;
  return [
    { action: "update", documentName: "Item", parent: item.actor, updates: [{ _id: item.id, [quantityPath]: source.quantity - amount }] },
    { action: "create", documentName: "Item", parent: item.actor, data: [data] },
  ];
}

export function planMerge(item, target, expected, expectedTarget) {
  const source = requireStack(item, expected);
  const other = requireStack(target, expectedTarget);
  if (item.id === target.id || item.actor.uuid !== target.actor.uuid
    || source.key !== other.key || source.max !== other.max || comparable(item) !== comparable(target)) {
    throw new Error("Объединить можно только одинаковые стопки своего персонажа.");
  }
  const amount = Math.min(source.quantity, other.max - other.quantity);
  if (amount <= 0) throw new Error("Стопка заполнена.");
  const updates = [{ _id: target.id, [quantityPath]: other.quantity + amount }];
  if (amount < source.quantity) updates.push({ _id: item.id, [quantityPath]: source.quantity - amount });
  const result = [{ action: "update", documentName: "Item", parent: item.actor, updates }];
  if (amount === source.quantity) result.push({ action: "delete", documentName: "Item", parent: item.actor, ids: [item.id] });
  return result;
}

function mutate(plan, args) {
  return writeInventory(async () => {
    const operations = plan(...args);
    const result = await foundry.documents.modifyBatch(operations);
    if (!result?.[0]?.length) throw new Error("Foundry отклонил изменение стопки.");
    return result;
  });
}

export const splitStack = (...args) => mutate(planSplit, args);
export const mergeStacks = (...args) => mutate(planMerge, args);
