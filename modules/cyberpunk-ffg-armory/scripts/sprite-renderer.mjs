import { maskPolygon } from "./sprite-layout.mjs";

export function spriteMatrix({ x, y, scale, rotation, anchor }) {
  const radians = rotation * Math.PI / 180;
  const a = scale * Math.cos(radians);
  const b = scale * Math.sin(radians);
  return [a, b, -b, a, x - a * anchor.x + b * anchor.y, y - b * anchor.x - a * anchor.y];
}

export function spritePoint([a, b, c, d, x, y], point) {
  return { x: a * point.x + c * point.y + x, y: b * point.x + d * point.y + y };
}

export function localSpritePoint([a, b, c, d, x, y], point) {
  const determinant = a * d - b * c;
  const px = point.x - x;
  const py = point.y - y;
  return { x: (d * px - c * py) / determinant, y: (a * py - b * px) / determinant };
}

function layerMatrix(layer, image, base) {
  if (layer.transform) return spriteMatrix(layer.transform);
  const scale = Math.min(base.width / image.width, base.height / image.height);
  return [scale, 0, 0, scale, (base.width - image.width * scale) / 2, (base.height - image.height * scale) / 2];
}

export function spriteFrame(base, layers) {
  let left = 0, top = 0, right = base.width, bottom = base.height;
  for (const { matrix: [a, b, c, d, x, y], image: { width, height } } of layers) {
    for (const [px, py] of [[0, 0], [width, 0], [0, height], [width, height]]) {
      const horizontal = a * px + c * py + x;
      const vertical = b * px + d * py + y;
      left = Math.min(left, horizontal);
      right = Math.max(right, horizontal);
      top = Math.min(top, vertical);
      bottom = Math.max(bottom, vertical);
    }
  }
  left = Math.floor(left + 1e-8);
  top = Math.floor(top + 1e-8);
  return { left, top, width: Math.ceil(right - 1e-8) - left, height: Math.ceil(bottom - 1e-8) - top };
}

const images = new Map();
const identity = [1, 0, 0, 1, 0, 0];

function drawLayer(context, image, matrix, mask) {
  context.save();
  context.transform(...matrix);
  const points = maskPolygon(mask);
  if (points.length) {
    // Clip only this draw. Previously composited layers stay visible through the hole.
    context.beginPath();
    context.rect(0, 0, image.width, image.height);
    context.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) context.lineTo(point.x, point.y);
    context.closePath();
    context.clip("evenodd");
  }
  context.drawImage(image.node, 0, 0);
  context.restore();
}

function loadImage(doc, src) {
  if (!src) return Promise.resolve(null);
  if (images.has(src)) return images.get(src);
  if (images.size >= 96) images.delete(images.keys().next().value);
  const image = doc.createElement("img");
  image.src = src;
  const ready = image.decode().then(() => ({
    node: image, width: image.naturalWidth, height: image.naturalHeight,
  }), () => {
    images.delete(src);
    return null;
  });
  images.set(src, ready);
  return ready;
}

export async function renderSpriteCanvas(canvas, sprite, { current = () => true } = {}) {
  const doc = canvas.ownerDocument;
  const [original, ...overlays] = await Promise.all([
    loadImage(doc, sprite.baseImage), ...sprite.layers.map(layer => loadImage(doc, layer.src)),
  ]);
  const base = original ?? await loadImage(doc, sprite.fallbackImage);
  if (!current()) return null;
  if (!base) return { frame: null, missingBase: true, missing: [] };
  const missing = sprite.layers.filter((_, index) => !overlays[index]).map(layer => layer.src);
  const loaded = new Set(sprite.layers.filter((layer, index) => layer.id && overlays[index]).map(layer => layer.id));
  const layers = original ? sprite.layers.flatMap((layer, index) => {
    const image = overlays[index];
    if (!image || layer.before && !loaded.has(layer.before)) return [];
    return [{ key: layer.key, image, matrix: layerMatrix(layer, image, base), mask: layer.mask }];
  }) : [];
  const frame = spriteFrame(base, layers);
  const resolution = Math.min(1, 1200 / Math.max(frame.width, frame.height));
  canvas.width = Math.ceil(frame.width * resolution);
  canvas.height = Math.ceil(frame.height * resolution);
  const context = canvas.getContext("2d", { willReadFrequently: Boolean(canvas.closest("[data-cp-fit-sprite]")) });
  if (!context) return null;
  context.setTransform(resolution, 0, 0, resolution, -frame.left * resolution, -frame.top * resolution);
  drawLayer(context, base, identity, original && sprite.baseMask);
  for (const { image, matrix, mask } of layers) drawLayer(context, image, matrix, mask);
  const targets = new Map([["base", { matrix: identity, width: base.width, height: base.height }]]);
  for (const { key, image, matrix } of layers) {
    if (key) targets.set(key, { matrix, width: image.width, height: image.height });
  }
  return { frame, missingBase: !original, missing, targets };
}

export function alphaBounds(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }
  return right < 0 ? null : {
    "source-w": width, "source-h": height, left, top,
    "visible-w": right - left + 1, "visible-h": bottom - top + 1,
  };
}

export function applyAlphaFit(art, bounds) {
  if (!art || !bounds || !art.isConnected) return;
  for (const [name, value] of Object.entries(bounds)) art.style.setProperty(`--cp-sprite-${name}`, value);
  art.dataset.alphaFit = "true";
}

export function mountSprite(plane) {
  const canvas = plane.querySelector("canvas");
  const sprite = JSON.parse(plane.dataset.cpComposition);
  void renderSpriteCanvas(canvas, sprite, { current: () => plane.isConnected }).then(result => {
    if (!result?.frame) return;
    plane.dataset.composed = "true";
    const fit = plane.closest("[data-cp-fit-sprite]");
    if (fit) {
      try { applyAlphaFit(fit, alphaBounds(canvas)); } catch { /* Cross-origin art still uses contain. */ }
    }
  });
}

export function mountSprites(root) {
  for (const plane of root.querySelectorAll("[data-cp-composition]")) mountSprite(plane);
}
