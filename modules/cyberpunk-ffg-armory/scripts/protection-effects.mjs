import { equipmentReady } from "./equipment.mjs";
import { writeInventory } from "./inventory.mjs";
import { moduleId, platformState } from "./profiles.mjs";

const protectionFlag = "protectionProjection";
const stats = {
  soak: "system.stats.soak.value",
  melee: "system.stats.defence.melee",
  ranged: "system.stats.defence.ranged",
};

function intrinsicAmount(item, key) {
  return Array.from(item.effects ?? []).filter(effect => effect.name === "(inherent)" && effect.transfer && !effect.disabled)
    .flatMap(effect => Array.from(effect.changes ?? []))
    .filter(change => change.key === key)
    .reduce((sum, change) => sum + (Number(change.value) || 0), 0);
}

export function protectionChanges(item, ready = equipmentReady(item)) {
  if (!ready || !platformState(item)) return [];
  const projection = (item.system.itemmodifier ?? []).find(entry => entry.flags?.[moduleId]?.qualityMirror === "stats");
  const attrs = projection?.system?.attributes ?? {};
  const value = (name, base = 0) => Math.max(0, (Number(base) || 0) + (Number(attrs[name]?.value) || 0));
  const entries = item.type === "armour" ? [
    [stats.soak, value("soak", item.system.soak?.value)],
    [stats.melee, value("defence", item.system.defence?.value)],
    [stats.ranged, value("defence", item.system.defence?.value)],
  ].map(([key, amount]) => [key, Math.max(0, amount - intrinsicAmount(item, key))])
    : [[stats.melee, value("melee")], [stats.ranged, value("ranged")]];
  return entries.filter(([, amount]) => amount > 0);
}

function signature(changes) {
  return JSON.stringify([...changes].map(({ key, value }) => [key, Number(value)]));
}

async function syncProtection(item) {
  if (!item.actor?.isOwner || !item.isOwner || !item.actor.items.has(item.id)) return;
  const existing = Array.from(item.effects).find(effect => effect.getFlag(moduleId, protectionFlag));
  const changes = protectionChanges(item);
  if (!changes.length) {
    if (existing && !existing.disabled) await existing.update({ disabled: true });
    return;
  }
  const data = { disabled: false, changes: changes.map(([key, value]) => ({
    key, value, mode: CONST.ACTIVE_EFFECT_CHANGE_TYPES?.ADD ?? CONST.ACTIVE_EFFECT_MODES.ADD,
  })) };
  if (existing) {
    if (existing.disabled || signature(existing.changes) !== signature(data.changes)) await existing.update(data);
    return;
  }
  await item.createEmbeddedDocuments("ActiveEffect", [{ ...data, name: "Cyberpunk FFG · Защита",
    transfer: true, showIcon: 0, flags: { [moduleId]: { [protectionFlag]: true } } }]);
}

export function registerProtectionEffects() {
  function project(item, userId) {
    if (userId !== game.user.id || !item.actor || !["armour", "weapon", "gear", "itemattachment"].includes(item.type)) return;
    void writeInventory(() => syncProtection(item)).catch(error => {
      console.error("Cyberpunk FFG Armory | Protection projection failed", error);
    });
  }
  Hooks.on("createItem", (item, _options, userId) => project(item, userId));
  Hooks.on("updateItem", (item, _changes, _options, userId) => project(item, userId));
}
