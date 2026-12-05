export const armorySchemaVersion = 1;

export const isGridSize = value => Number.isInteger(value) && value >= 1 && value <= 16;

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function position(value) {
  return record(value) && nonempty(value.surface)
    && Number.isInteger(value.x) && value.x >= 0 && Number.isInteger(value.y) && value.y >= 0
    && (value.rotated === undefined || typeof value.rotated === "boolean");
}

export function validAmmoDefinition(value) {
  return record(value) && nonempty(value.family) && Number.isSafeInteger(value.damageBonus)
    && (value.reloadUnits == null || (Number.isSafeInteger(value.reloadUnits) && value.reloadUnits > 0
      && value.reloadUnits <= Math.floor(Number.MAX_SAFE_INTEGER / 3)));
}

function profile(value) {
  return record(value) && nonempty(value.id) && nonempty(value.label) && nonempty(value.skill)
    && Number.isSafeInteger(value.damage) && Number.isSafeInteger(value.critical) && value.critical >= 0
    && (value.magazine == null || (nonempty(value.magazine.family)
      && Number.isSafeInteger(value.magazine.capacity) && value.magazine.capacity >= 1))
    && (value.loaded == null || (Number.isSafeInteger(value.loaded.rounds) && value.loaded.rounds >= 0
      && (value.loaded.damageBonus === undefined || Number.isSafeInteger(value.loaded.damageBonus))
      && (value.magazine == null || value.loaded.rounds <= value.magazine.capacity)));
}

export function validWeaponState(value) {
  if (!Array.isArray(value?.profiles) || !value.profiles.every(profile)) return false;
  const ids = new Set(value.profiles.map(entry => entry.id));
  return ids.size === value.profiles.length && (ids.size ? ids.has(value.activeId) : value.activeId == null);
}

export function validInventory(value) {
  return record(value) && isGridSize(value.w) && isGridSize(value.h)
    && (value.placement == null || position(value.placement))
    && (value.backpack == null || (nonempty(value.backpack.id) && isGridSize(value.backpack.w)
      && isGridSize(value.backpack.h) && value.placement == null))
    && (value.worn === undefined || (typeof value.worn === "boolean" && (Boolean(value.backpack || value.container) || !value.worn)));
}

export const schemaApi = Object.freeze({
  version: armorySchemaVersion,
  validWeaponState,
  validAmmoDefinition,
  validInventory,
});
