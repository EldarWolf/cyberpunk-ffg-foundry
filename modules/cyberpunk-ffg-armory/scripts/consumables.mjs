import { physical, requireInventoryAccess, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { canAuthorItem } from "./item-authority.mjs";

const quantityPath = "system.quantity.value";
const flag = `flags.${moduleId}.consumable`;
const effectFlag = `flags.${moduleId}.consumableEffect`;
const durationUnits = new Set(["years", "months", "days", "hours", "minutes", "seconds", "rounds", "turns"]);
export const consumableModes = Object.freeze(["manual", "effect", "attack"]);

export function consumable(item) {
  const value = item?.getFlag(moduleId, "consumable");
  return consumableModes.includes(value?.mode) && Number.isSafeInteger(value.units) && value.units > 0 ? value : null;
}

function quantity(item) {
  const amount = Number(item.system.quantity?.value);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Количество расходника недоступно.");
  return amount;
}

function effectKey(item, config) {
  return `cp-consumable-${config.key || item.id}`;
}

function legacyTokenStatus(key) {
  const stable = String(key).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 72);
  return `cm-consumable-reminder-${stable || "item"}`;
}

export function planReminderRepair(actor) {
  const updates = [];
  for (const effect of actor.effects) {
    const data = effect.toObject();
    const reminder = data.flags?.["cm-core"]?.consumableReminder;
    if (!reminder || typeof reminder !== "object") continue;
    const { duration = {}, start = {} } = data;
    const update = { _id: effect.id };
    const status = legacyTokenStatus(reminder.sourceKey ?? effect.id);
    if (!Array.from(data.statuses ?? []).includes(status)) update.statuses = [...(data.statuses ?? []), status];
    if (data.transfer) update.transfer = false;
    if (data.showIcon !== 2) update.showIcon = 2;
    if (!durationUnits.has(duration.units) || duration.value == null) {
      const legacyUnits = ["rounds", "turns", "seconds"].filter(key => Number.isFinite(duration[key]) && duration[key] > 0);
      const [units] = legacyUnits;
      if (legacyUnits.length === 1) update.duration = { value: duration[units], units, expiry: duration.expiry ?? null };
    }
    const legacyStart = { time: duration.startTime, round: duration.startRound, turn: duration.startTurn };
    for (const [key, value] of Object.entries(legacyStart)) {
      if (start[key] == null && Number.isFinite(value)) update[`start.${key}`] = value;
    }
    const item = actor.items.get(reminder.sourceItemId);
    const config = consumable(item);
    if (!effect.getFlag(moduleId, "consumableEffect") && config?.mode === "effect"
      && (!reminder.sourceItemUuid || reminder.sourceItemUuid === item.uuid)) {
      update[effectFlag] = effectKey(item, config);
    }
    if (Object.keys(update).length > 1) updates.push(update);
  }
  return updates;
}

export function repairReminders(actor) {
  return writeInventory(async () => {
    if (!game.user.isGM || actor?.documentName !== "Actor" || !actor.isOwner) {
      throw new Error("Старые эффекты расходников восстанавливает ведущий.");
    }
    const updates = planReminderRepair(actor);
    if (!updates.length) return 0;
    return (await actor.updateEmbeddedDocuments("ActiveEffect", updates)).length;
  });
}

function assertAccess(item) {
  const actor = item?.actor;
  if (!actor?.isOwner || !item.isOwner || !actor.items.has(item.id)) throw new Error("Расходник недоступен.");
  requireInventoryAccess(item);
  return actor;
}

function makeEffect(item, config, key) {
  const effect = { name: config.label || item.name, img: item.img, statuses: [key], transfer: false, disabled: false,
    flags: { [moduleId]: { consumableEffect: key } } };
  if (config.duration && config.duration.unit !== "none") {
    effect.duration = { value: config.duration.value, units: config.duration.unit };
    effect.start = { time: game.time.worldTime, combat: game.combat?.id ?? null,
      round: game.combat?.round ?? null, turn: game.combat?.turn ?? null };
  }
  return effect;
}

export function planUse(item, request) {
  const actor = assertAccess(item);
  const config = consumable(item);
  if (!config || request.mode !== config.mode) throw new Error("Режим расходника изменился.");
  const receipt = item.getFlag(moduleId, "lastUse");
  if (request.id && receipt === request.id) return [];
  const amount = quantity(item);
  if (!request.id || amount !== request.expected || amount < config.units) throw new Error("Количество изменилось или расходник закончился.");
  const update = { _id: item.id, [quantityPath]: amount - config.units, [`flags.${moduleId}.lastUse`]: request.id };
  const operations = [{ action: "update", documentName: "Item", parent: actor, updates: [update] }];
  if (config.mode === "effect") {
    const key = effectKey(item, config);
    const existing = actor.effects?.find(effect => effect.getFlag(moduleId, "consumableEffect") === key);
    if (existing && config.stacking === "deny") throw new Error("Этот эффект уже действует.");
    const effect = makeEffect(item, config, key);
    if (existing && config.stacking === "refresh") {
      operations.push({ action: "update", documentName: "ActiveEffect", parent: actor, updates: [{ ...effect, _id: existing.id }] });
    } else {
      operations.push({ action: "create", documentName: "ActiveEffect", parent: actor, data: [effect] });
    }
  }
  return operations;
}

export function useConsumable(item, request) {
  return writeInventory(async () => {
    if (request.mode === "attack") throw new Error("Атакующий расходник применяется через бросок.");
    const operations = planUse(item, request);
    if (!operations.length) return null;
    const result = await foundry.documents.modifyBatch(operations);
    if (result?.[0]?.length !== 1) throw new Error("Foundry отклонил применение расходника.");
    return result;
  });
}

export function saveConsumable(item, config) {
  return writeInventory(() => item.update({ [flag]: planConsumable(item, config) }));
}

export function planConsumable(item, config, replacing = []) {
    const data = physical(item);
    if (!canAuthorItem(item, game.user) || !["gear", "weapon"].includes(item.type)
      || (data.container && !replacing.includes("container")) || data.backpack) {
      throw new Error("Настройка расходника доступна ведущему.");
    }
    const normalized = config?.mode && consumableModes.includes(config.mode) ? config : null;
    if (normalized && (!Number.isSafeInteger(config.units) || config.units <= 0
      || typeof config.key !== "string" || !/^[a-z0-9-]*$/.test(config.key)
      || (config.mode === "effect" && !["refresh", "stack", "deny"].includes(config.stacking))
      || (config.duration && !["none", "rounds", "minutes", "hours"].includes(config.duration.unit))
      || (config.duration?.unit && config.duration.unit !== "none"
        && (!Number.isSafeInteger(config.duration.value) || config.duration.value < 1)))) {
      throw new Error("Проверь количество, длительность и режим повторного эффекта.");
    }
    return normalized;
}
