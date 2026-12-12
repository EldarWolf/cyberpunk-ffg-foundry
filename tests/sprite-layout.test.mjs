import assert from "node:assert/strict";
import test from "node:test";
import { weaponSprite, weaponVisual } from "../modules/cyberpunk-ffg-armory/scripts/attachments.mjs";
import { gridArt } from "../modules/cyberpunk-ffg-armory/scripts/inventory-art.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { canEditSprite, composeSprite, pictureLayerKey, readSpriteLayout, saveSpriteLayout, spriteLayout, spriteMask,
  upgradeLayerKey, upgradeMaskKey } from "../modules/cyberpunk-ffg-armory/scripts/sprite-layout.mjs";
import { localSpritePoint, renderSpriteCanvas, spriteFrame, spriteMatrix, spritePoint } from "../modules/cyberpunk-ffg-armory/scripts/sprite-renderer.mjs";

const muzzle = { src: "muzzle.png", slot: "muzzle", name: "Компенсатор" };
const sight = { src: "sight.png", slot: "sight", name: "Прицел" };
const anchors = new Map([[muzzle.src, { x: 25, y: 8 }]]);
const rectangle = { shape: "rectangle", points: [{ x: 40, y: 10 }, { x: 50, y: 22 }] };

test("the same source anchor follows independent base placements and decoration is conditional", () => {
  const first = spriteLayout({ layers: [
    { src: sight.src, x: 50 },
    { src: muzzle.src, x: 180, y: 60, scale: 0.6, rotation: 20, underlay: { src: "adapter.png", x: 170 } },
  ] });
  const second = spriteLayout({ baseImage: "other-base.png", layers: [{ src: muzzle.src, x: 95, y: 24 }] });
  const source = { baseImage: "base.png", layers: [muzzle, sight] };
  const a = composeSprite(source, first, anchors, "icon.png");
  const b = composeSprite(source, second, anchors, "icon.png");
  assert.deepEqual(a.layers.map(layer => layer.src), ["sight.png", "adapter.png", "muzzle.png"]);
  assert.equal(a.layers[1].before, a.layers[2].id);
  assert.deepEqual(a.layers[2].transform, { x: 180, y: 60, scale: 0.6, rotation: 20, anchor: { x: 25, y: 8 } });
  assert.deepEqual(b.layers[1].transform, { x: 95, y: 24, scale: 1, rotation: 0, anchor: { x: 25, y: 8 } });
  assert.equal(b.baseImage, "other-base.png");
  assert.deepEqual(composeSprite({ ...source, layers: [sight] }, first, anchors).layers.map(layer => layer.src), [sight.src]);
});

test("rotation and scale keep the chosen image point fixed to the base point and the frame includes overhang", () => {
  const matrix = spriteMatrix({ x: 105, y: 5, scale: 2, rotation: 90, anchor: { x: 5, y: 2 } });
  const [a, b, c, d, x, y] = matrix;
  assert.ok(Math.abs(a * 5 + c * 2 + x - 105) < 1e-10);
  assert.ok(Math.abs(b * 5 + d * 2 + y - 5) < 1e-10);
  assert.deepEqual(spriteFrame({ width: 100, height: 40 }, [{ matrix, image: { width: 20, height: 8 } }]),
    { left: 0, top: -5, width: 109, height: 45 });
});

test("standalone PNG layers keep identity, order, and masks while a base cutout follows its specific upgrade", () => {
  const definition = { slot: "muzzle", family: "lab", layerImage: muzzle.src };
  const condition = upgradeMaskKey(muzzle.name, definition);
  const other = upgradeMaskKey("Other upgrade", definition);
  const layout = spriteLayout({
    baseMask: { ...rectangle, upgrade: condition },
    images: [
      { id: "one", src: "detail.png", name: "One", mask: rectangle, x: 42, rotation: 90 },
      { id: "two", src: "detail.png", name: "Two" },
      { id: "hidden", src: "hidden.png", visible: false },
    ],
    layers: [{ src: muzzle.src, underlay: { src: "adapter.png" } }],
    order: [pictureLayerKey("two"), upgradeLayerKey(muzzle.src), pictureLayerKey("one")],
  });
  const source = { baseImage: "base.png", layers: [muzzle] };
  const fitted = composeSprite(source, layout, anchors, "icon.png", new Set([condition]));
  const replaced = composeSprite(source, layout, anchors, "icon.png", new Set([other]));
  const removed = composeSprite({ ...source, layers: [] }, layout, anchors, "icon.png");
  assert.deepEqual(fitted.layers.map(layer => layer.name ?? layer.slot), ["Two", "underlay", muzzle.name, "One"]);
  assert.deepEqual(fitted.baseMask.points, rectangle.points);
  assert.equal(replaced.baseMask, null);
  assert.equal(removed.baseMask, null);
  assert.deepEqual(removed.layers.map(layer => layer.name), ["Two", "One"]);
  assert.deepEqual(removed.layers[1].mask.points, rectangle.points);
  assert.deepEqual(removed.layers[1].transform, { x: 42, y: 0, scale: 1, rotation: 90, anchor: { x: 0, y: 0 } });
  const pictureMatrix = spriteMatrix(removed.layers[1].transform);
  const point = { x: 43, y: 16 };
  const roundtrip = localSpritePoint(pictureMatrix, spritePoint(pictureMatrix, point));
  assert.ok(Math.hypot(roundtrip.x - point.x, roundtrip.y - point.y) < 1e-10);
  assert.equal(spriteMask({ shape: "polygon", points: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] }), null);
});

test("a mask clips just its layer in local coordinates and restores the context before the next image", async () => {
  const calls = [];
  let clipped = false;
  const context = {
    setTransform() {}, save() { calls.push("save"); }, restore() { clipped = false; calls.push("restore"); },
    transform(...matrix) { calls.push(matrix); },
    beginPath() {}, rect() {}, moveTo(x, y) { calls.push([x, y]); }, lineTo() {}, closePath() {},
    clip(rule) { calls.push(rule); clipped = true; },
    drawImage(image) { calls.push(`${image.src}:${clipped}`); },
  };
  const ownerDocument = { createElement: () => ({ naturalWidth: 100, naturalHeight: 50, decode: async () => {} }) };
  const canvas = { ownerDocument, closest: () => null, getContext: () => context };
  await renderSpriteCanvas(canvas, {
    baseImage: "mask-base.png", layers: [
      { src: "cut-layer.png", transform: { x: 70, y: 25, scale: 1, rotation: 90, anchor: { x: 0, y: 0 } },
        mask: spriteMask(rectangle) },
      { src: "intact-layer.png" },
    ],
  });
  assert.deepEqual(calls.filter(call => typeof call === "string" && call.includes(".png:")),
    ["mask-base.png:false", "cut-layer.png:true", "intact-layer.png:false"]);
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 40 && call[1] === 10));
  assert.ok(calls.includes("evenodd"));
});

test("an ordinary Item with authored pictures uses its grid base without affecting legacy Items", () => {
  const flags = { inventory: { w: 1, h: 1, gridSprite: "plain-base.png" } };
  const item = { type: "gear", img: "square.png", isOwner: true, getFlag: (_id, name) => flags[name] };
  assert.deepEqual(gridArt(item, flags.inventory), { src: "plain-base.png", sized: true });
  flags.spriteLayout = { images: [{ id: "one", src: "overlay.png" }] };
  assert.equal(gridArt(item, flags.inventory).sprite.baseImage, "plain-base.png");
  assert.equal(gridArt(item, flags.inventory).sprite.layers[0].src, "overlay.png");
  assert.equal(item.img, "square.png");
  assert.equal(canEditSprite(item, { isGM: true }), true);
});

test("missing art uses the native icon and never draws a decoration for a missing overlay", async () => {
  const calls = [];
  const context = {
    setTransform() {}, save() {}, restore() {}, transform() {},
    drawImage(image) { calls.push(image.src); },
  };
  const ownerDocument = { createElement: () => ({ naturalWidth: 100, naturalHeight: 50,
    decode() { return this.src.startsWith("missing") ? Promise.reject(new Error("Missing")) : Promise.resolve(); },
  }) };
  const canvas = { ownerDocument, closest: () => null, getContext: () => context };
  const layers = [{ src: "adapter.png", before: "a" }, { src: "missing-overlay.png", id: "a" }];
  const composed = await renderSpriteCanvas(canvas, { baseImage: "base.png", layers });
  assert.deepEqual(calls, ["base.png"]);
  assert.deepEqual(composed.missing, ["missing-overlay.png"]);
  const fallback = await renderSpriteCanvas(canvas, { baseImage: "missing-base.png", fallbackImage: "icon.png", layers });
  assert.deepEqual(calls, ["base.png", "icon.png"]);
  assert.equal(fallback.missingBase, true);
});

test("saving author art preserves the native icon and mechanics, checks rights and rejects a stale layout", async t => {
  const weapon = { profiles: [{ id: "main" }], activeId: "main", workbench: {
    baseImage: "base.png", installed: [{ name: muzzle.name, definition: { slot: muzzle.slot, layerImage: muzzle.src } }],
  } };
  const inventory = { w: 4, h: 2, gridSprite: "flat.png", placement: { surface: "personal", x: 0, y: 1, rotated: true } };
  const flags = { weapon, inventory };
  const writes = [];
  const item = { type: "weapon", img: "icon.png", isOwner: true, getFlag: (_id, key) => flags[key],
    setFlag: async (_id, key, value) => { writes.push(key); flags[key] = value; } };
  let library = [];
  const prior = globalThis.game;
  t.after(() => { globalThis.game = prior; });
  globalThis.game = { user: { isGM: false }, settings: {
    get: (id, key) => { assert.equal(id, moduleId); assert.equal(key, "spriteAnchors"); return library; },
    set: async (_id, _key, list) => { library = list; },
  } };
  const initial = readSpriteLayout(item);
  const draft = { layers: [{ src: muzzle.src, x: 180, y: 24 }] };
  await assert.rejects(saveSpriteLayout(item, draft, initial, anchors, new Map()), /Нет права/);
  assert.equal(canEditSprite({ ...item, compendium: { locked: true } }, { isGM: true }), false);
  assert.deepEqual(writes, []);
  game.user.isGM = true;
  await saveSpriteLayout(item, draft, initial, anchors, new Map());
  assert.deepEqual(writes, ["spriteLayout"]);
  assert.deepEqual(library, [{ src: muzzle.src, x: 25, y: 8 }]);
  assert.deepEqual(gridArt(item, inventory).sprite, weaponSprite(weaponVisual(item), undefined, item));
  assert.equal(item.img, "icon.png");
  assert.equal(flags.inventory, inventory);
  assert.equal(flags.weapon, weapon);
  await assert.rejects(saveSpriteLayout(item, draft, initial, new Map(), anchors), /уже изменились/);
});
