import { moduleId } from "./profiles.mjs";

export const storageSurfaceId = "storage";
const storageFlag = "storage";
const groundFlag = "groundScene";

function integer(value, fallback, min, max) {
  const number = typeof value === "number" ? value : Number.NaN;
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

export function storageConfiguration(data = {}) {
  const { w, h, locked, rangeMode, range, buyPercent, sellPercent } = data ?? {};
  return {
    w: integer(w, 10, 1, 32), h: integer(h, 10, 1, 32), locked: locked === true,
    rangeMode: ["unlimited", "adjacent", "custom"].includes(rangeMode) ? rangeMode : "unlimited",
    range: integer(range, 1, 1, 32),
    buyPercent: integer(buyPercent, 100, 0, 300), sellPercent: integer(sellPercent, 50, 0, 300),
  };
}

export function storageSurface(actor) {
  const data = actor.getFlag?.(moduleId, storageFlag);
  if (!data) return null;
  const { w, h } = storageConfiguration(data);
  return { id: storageSurfaceId, label: "Хранилище", w, h };
}

export function legacyVaultFootprint(item) {
  const raw = (item._source?.flags ?? item.flags)?.["item-piles"]?.item;
  if (!raw) return null;
  const numeric = value => typeof value === "string" && value.trim() ? Number(value) : value;
  const w = integer(numeric(raw.w ?? raw.width), 1, 1, 16);
  const h = integer(numeric(raw.h ?? raw.height), 1, 1, 16);
  const x = integer(numeric(raw.x), null, 0, 31);
  const y = integer(numeric(raw.y), null, 0, 31);
  const rotated = raw.flipped === true;
  const root = item.actor && storageSurface(item.actor);
  const fits = root && x !== null && y !== null
    && x + (rotated ? h : w) <= root.w && y + (rotated ? w : h) <= root.h;
  return { w, h, ...(fits ? { placement: { surface: storageSurfaceId, x, y, rotated } } : {}) };
}

export function setStorage(actor, data) {
  return actor.setFlag(moduleId, storageFlag, storageConfiguration(data));
}

export function groundForScene(scene) {
  return game.actors.find(actor => actor.getFlag(moduleId, groundFlag) === scene.id);
}

// Only the active authority can create or transfer through the scene's private Actor.
export async function ensureGround(scene) {
  return groundForScene(scene) ?? Actor.create({
    name: `На земле · ${scene.name}`, type: "rival", img: "icons/svg/bag.svg",
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    flags: { [moduleId]: { [groundFlag]: scene.id, [storageFlag]: { w: 32, h: 32 } } },
  });
}
