import { moduleId } from "./profiles.mjs";

export const spriteLibraryChanged = `${moduleId}.spriteLibraryChanged`;
const setting = "spriteAnchors";

const number = (value, fallback, min, max) => {
  const parsed = Number(value ?? fallback);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const source = value => String(value ?? "").trim();
const coordinate = value => number(value, 0, -8192, 8192);
const point = data => ({ x: coordinate(data?.x), y: coordinate(data?.y) });
const placement = data => ({ ...point(data), scale: number(data?.scale, 1, 0.05, 8),
  rotation: number(data?.rotation, 0, -360, 360) });

export const pictureLayerKey = id => `picture:${id}`;
export const upgradeLayerKey = src => `upgrade:${src}`;
export const upgradeMaskKey = (name, definition) => JSON.stringify([
  source(name), source(definition.slot), source(definition.family), source(definition.layerImage),
]);

export function spriteMask(data) {
  const { shape } = data ?? {};
  const points = (Array.isArray(data?.points) ? data.points : []).slice(0, 128)
    .map(point => ({ x: number(point?.x, 0, 0, 8192), y: number(point?.y, 0, 0, 8192) }));
  if (shape === "rectangle" && (points.length !== 2 || points[0].x === points[1].x || points[0].y === points[1].y)) return null;
  if (shape === "polygon" && (points.length < 3 || !points.some((p, index) => {
    const a = points[0], b = points[index - 1] ?? a;
    return (p.x - a.x) * (b.y - a.y) !== (p.y - a.y) * (b.x - a.x);
  }))) return null;
  if (shape !== "rectangle" && shape !== "polygon") return null;
  return { shape, points, enabled: data.enabled !== false, upgrade: source(data.upgrade) };
}

export function maskPolygon(mask) {
  if (!mask) return [];
  if (mask.shape !== "rectangle" || mask.points.length !== 2) return mask.points;
  const [a, b] = mask.points;
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}

function layerData(data) {
  return { src: source(data.src), ...placement(data), mask: spriteMask(data.mask) };
}

export function spriteLayout(data) {
  const seen = new Set();
  const layers = (Array.isArray(data?.layers) ? data.layers : []).flatMap(layer => {
    const src = source(layer?.src);
    if (!src || seen.has(src)) return [];
    seen.add(src);
    return [{ ...layerData(layer), ...(source(layer.underlay?.src) ? { underlay: layerData(layer.underlay) } : {}) }];
  });
  const pictureIds = new Set();
  const images = (Array.isArray(data?.images) ? data.images : []).flatMap(layer => {
    const id = source(layer?.id);
    if (!id || !source(layer?.src) || pictureIds.has(id)) return [];
    pictureIds.add(id);
    return [{ id, name: source(layer.name).slice(0, 120), visible: layer.visible !== false, ...layerData(layer) }];
  });
  const keys = [...layers.map(layer => upgradeLayerKey(layer.src)), ...images.map(layer => pictureLayerKey(layer.id))];
  const saved = Array.isArray(data?.order) ? data.order.filter(key => keys.includes(key)) : [];
  return { baseImage: source(data?.baseImage), layers, images, order: [...new Set([...saved, ...keys])],
    baseMask: spriteMask(data?.baseMask) };
}

export const hasSpriteLayout = layout => Boolean(layout.baseImage || layout.layers.length || layout.images.length || layout.baseMask);

export function pngAnchors() {
  const list = globalThis.game?.settings?.get(moduleId, setting);
  return new Map((Array.isArray(list) ? list : []).map(entry => [entry.src, point(entry)]));
}

export function registerSpriteLibrary() {
  game.settings.register(moduleId, setting, {
    scope: "world", config: false, type: Array, default: [],
    onChange: () => Hooks.callAll(spriteLibraryChanged),
  });
}

export function canEditSprite(item, user) {
  return Boolean(user?.isGM && item?.isOwner && !item.compendium?.locked
    && ["weapon", "armour", "gear", "itemattachment"].includes(item.type));
}

export function readSpriteLayout(item) {
  return spriteLayout(item?.getFlag?.(moduleId, "spriteLayout"));
}

export function composeSprite({ baseImage, layers }, layout, anchors, fallbackImage, conditions = new Set()) {
  if (!layout || !hasSpriteLayout(layout)) return { baseImage, layers };
  const bySource = new Map(layout.layers.map(entry => [entry.src, entry]));
  const order = new Map(layout.order.map((key, index) => [key, index]));
  const transform = (entry, anchor = anchors.get(entry.src)) => ({ ...placement(entry), anchor: point(anchor) });
  const active = mask => mask?.enabled && (!mask.upgrade || conditions.has(mask.upgrade)) ? mask : null;
  const installed = layers.map((layer, index) => {
    const entry = bySource.get(layer.src);
    if (!entry) return { group: [layer] };
    const key = upgradeLayerKey(layer.src);
    const id = `overlay-${index}`;
    const group = [
      ...(entry.underlay ? [{ src: entry.underlay.src, slot: "underlay", before: id, key: `${key}:underlay`,
        transform: transform(entry.underlay, { x: 0, y: 0 }), mask: active(entry.underlay.mask) }] : []),
      { ...layer, id, key, transform: transform(entry), mask: active(entry.mask) },
    ];
    return { key, group };
  });
  const pictures = layout.images.filter(entry => entry.visible).map(entry => {
    const key = pictureLayerKey(entry.id);
    return { key, group: [{ src: entry.src, name: entry.name, slot: "image", key,
      transform: transform(entry, { x: 0, y: 0 }), mask: active(entry.mask) }] };
  });
  const composed = [...installed, ...pictures].sort((a, b) => (order.get(a.key) ?? -1) - (order.get(b.key) ?? -1))
    .flatMap(row => row.group);
  const sprite = { baseImage: layout.baseImage || baseImage, baseMask: active(layout.baseMask), layers: composed };
  return { ...sprite, fallbackImage, composition: JSON.stringify({ ...sprite, fallbackImage }) };
}

let saveQueue = Promise.resolve();

export function saveSpriteLayout(item, draft, initial, changedAnchors, initialAnchors) {
  const save = async () => {
    if (!canEditSprite(item, game.user)) throw new Error("Нет права редактировать спрайт этого предмета.");
    if (JSON.stringify(readSpriteLayout(item)) !== JSON.stringify(initial)) {
      throw new Error("Привязки предмета уже изменились. Переоткрой редактор.");
    }
    const previous = pngAnchors();
    const next = new Map(previous);
    for (const [src, anchor] of changedAnchors) {
      if (JSON.stringify(point(previous.get(src))) !== JSON.stringify(point(initialAnchors.get(src)))) {
        throw new Error("Точка PNG уже изменилась в библиотеке. Переоткрой редактор.");
      }
      next.set(src, point(anchor));
    }
    const list = anchors => [...anchors].map(([src, anchor]) => ({ src, ...anchor }));
    if (changedAnchors.size) await game.settings.set(moduleId, setting, list(next));
    try {
      const layout = spriteLayout(draft);
      if (JSON.stringify(layout) !== JSON.stringify(initial)) await item.setFlag(moduleId, "spriteLayout", layout);
    } catch (error) {
      if (changedAnchors.size) {
        const latest = pngAnchors();
        for (const src of changedAnchors.keys()) {
          if (JSON.stringify(latest.get(src)) !== JSON.stringify(next.get(src))) continue;
          if (previous.has(src)) latest.set(src, previous.get(src));
          else latest.delete(src);
        }
        await game.settings.set(moduleId, setting, list(latest));
      }
      throw error;
    }
  };
  const result = saveQueue.then(save);
  saveQueue = result.catch(() => {});
  return result;
}
