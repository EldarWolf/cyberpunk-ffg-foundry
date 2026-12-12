import { weaponSprite, weaponVisual } from "./attachments.mjs";
import { gridSpritePath } from "./grid.mjs";
import { activeProfile, platformState } from "./profiles.mjs";
import { alphaBounds, applyAlphaFit, mountSprite } from "./sprite-renderer.mjs";
import { hasSpriteLayout, readSpriteLayout } from "./sprite-layout.mjs";

export function inventorySprite(item) {
  const state = platformState(item);
  if (!state && !hasSpriteLayout(readSpriteLayout(item))) return null;
  const sprite = weaponSprite(weaponVisual(item, state), undefined, item);
  return sprite.composition || sprite.layers.length || state?.workbench?.baseImage || state && activeProfile(state) ? sprite : null;
}

export function gridArt(item, size, sprite = inventorySprite(item)) {
  const src = gridSpritePath(size);
  if (sprite && (sprite.composition || sprite.layers.length || !src)) return { sprite };
  return { src: src ?? item.img, sized: Boolean(src) };
}

export function appendGridGhost(ghost, art) {
  const makeImage = src => {
    const image = ghost.ownerDocument.createElement("img");
    image.src = src;
    image.alt = "";
    image.draggable = false;
    return image;
  };
  if (!art.sprite) {
    const image = makeImage(art.src);
    if (art.sized) image.className = "cp-grid-sprite";
    ghost.append(image);
    return;
  }
  const plane = ghost.ownerDocument.createElement("span");
  plane.className = "cp-sprite cp-grid-sprite";
  const { baseImage, layers } = art.sprite;
  for (const { src, slot } of [{ src: art.sprite.fallbackImage || baseImage, slot: "base" }, ...layers]) {
    if (art.sprite.composition && slot !== "base") continue;
    const image = makeImage(src);
    image.dataset.layer = slot;
    plane.append(image);
  }
  ghost.append(plane);
  if (art.sprite.composition) {
    plane.dataset.cpComposition = art.sprite.composition;
    plane.append(ghost.ownerDocument.createElement("canvas"));
    mountSprite(plane);
  }
}

const alphaCache = new Map();

async function measureAlpha(images) {
  await Promise.all(images.map(image => image.decode()));
  const { naturalWidth: width, naturalHeight: height, ownerDocument } = images[0];
  // The workshop layers share the transparent canvas of the base image.
  if (!width || !height || width * height > 4_000_000
    || images.some(image => image.naturalWidth !== width || image.naturalHeight !== height)) return null;
  const canvas = ownerDocument.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  for (const image of images) context.drawImage(image, 0, 0);
  return alphaBounds(canvas);
}

export function fitEquipmentSprites(root) {
  for (const art of root.querySelectorAll("[data-cp-fit-sprite]")) {
    if (art.querySelector("[data-cp-composition]")) continue;
    const images = [...art.querySelectorAll("img")];
    const key = JSON.stringify(images.map(image => image.src));
    if (!alphaCache.has(key)) {
      if (alphaCache.size >= 64) alphaCache.delete(alphaCache.keys().next().value);
      // When pixels cannot be read, use the same proportional contain layout as the workshop.
      alphaCache.set(key, measureAlpha(images).catch(() => null));
    }
    void alphaCache.get(key).then(bounds => applyAlphaFit(art, bounds));
  }
}
