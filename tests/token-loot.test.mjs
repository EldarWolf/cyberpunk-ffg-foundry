import assert from "node:assert/strict";
import test from "node:test";
import { lootLayout } from "../modules/cyberpunk-ffg-armory/scripts/token-loot.mjs";
import { lootDestination } from "../modules/cyberpunk-ffg-armory/scripts/loot.mjs";
import { itemTransferOperations } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { canPlace } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";

test("the loot display preserves placed cells and appends every other item below storage at its real size", () => {
  const items = [
    { id: "real", w: 1, h: 2, mask: ["1", "1"], placement: { surface: "storage", x: 0, y: 1, rotated: true } },
    { id: "overlap", w: 2, h: 1, placement: { surface: "storage", x: 0, y: 1, rotated: false } },
    { id: "wide", w: 5, h: 2, mask: ["01111", "10111"] },
    { id: "next", w: 3, h: 2 },
    { id: "nested", w: 1, h: 1, placement: { surface: "bag/inside", x: 0, y: 0, rotated: false } },
  ];
  const before = structuredClone(items);
  const { w, h, tiles } = lootLayout(items, 3, 2);
  assert.equal(w, 5);
  assert.ok(h > 2);
  assert.equal(tiles.length, items.length);
  assert.deepEqual(tiles[0].box, { x: 0, y: 1, w: 2, h: 1, mask: ["11"], rotated: true });
  assert.equal(tiles[2].box.w, 5);
  assert.deepEqual(tiles[2].box.mask, items[2].mask);
  assert.ok(tiles.slice(1).every(tile => tile.box.y >= 2 && tile.overflow));
  assert.ok(tiles.every((tile, index) => canPlace({ w, h }, tiles.slice(0, index).map(other => other.box), tile.box)));
  assert.deepEqual(items, before);
});

test("only an absent destination invokes automatic pickup", () => {
  let autoCalls = 0;
  const fallback = () => { autoCalls++; return { kind: "grid", surface: "pocket-1" }; };
  assert.deepEqual(lootDestination({ slot: "head" }, fallback), { kind: "slot", slot: "head" });
  assert.deepEqual(lootDestination({ surface: "rig/main", x: 2, y: 1, rotated: false }, fallback),
    { kind: "grid", surface: "rig/main", x: 2, y: 1, rotated: false });
  for (const invalid of [null, {}, { slot: "head", surface: "personal" }, { surface: "personal", x: "2", y: 1 }]) {
    assert.throws(() => lootDestination(invalid, fallback), /Недопустимое место/);
  }
  assert.equal(autoCalls, 0);
  assert.equal(lootDestination(undefined, fallback).surface, "pocket-1");
  assert.equal(autoCalls, 1);
});

test("cross-actor equipment transfers only to the compatible free requested slot", t => {
  const moduleId = "cyberpunk-ffg-armory";
  const previous = globalThis.foundry;
  globalThis.foundry = { utils: {
    randomID: () => "pending",
    setProperty(object, path, value) {
      const keys = path.split(".");
      const last = keys.pop();
      const parent = keys.reduce((record, key) => record[key] ??= {}, object);
      parent[last] = value;
    },
  } };
  t.after(() => { if (previous) globalThis.foundry = previous; else delete globalThis.foundry; });
  const actor = (id, type) => ({
    uuid: `Actor.${id}`, type, isOwner: true,
    items: Object.assign([], { has(id) { return this.some(item => item.id === id); }, get(id) { return this.find(item => item.id === id); } }),
    getFlag: () => undefined,
  });
  function gear(owner, id, fields) {
    const data = { _id: id, type: "gear", name: id, flags: { [moduleId]: { inventory: { w: 1, h: 1, ...fields } } }, system: { equippable: { equipped: false } } };
    const item = { ...data, id, actor: owner, isOwner: true, getFlag: (scope, key) => data.flags[scope]?.[key], toObject: () => structuredClone(data) };
    owner.items.push(item);
    return item;
  }
  const source = actor("stash", "rival");
  const target = actor("player", "character");
  const helmet = gear(source, "helmet", { allowedSlots: ["head"] });
  assert.throws(() => itemTransferOperations(helmet, target, { kind: "slot", slot: "face" }), /не подходит/);
  const [create, remove] = itemTransferOperations(helmet, target, { kind: "slot", slot: "head" });
  assert.equal(create.data[0].flags[moduleId].inventory.equippedSlot, "head");
  assert.equal(create.data[0].flags[moduleId].inventory.placement, null);
  assert.deepEqual(remove.ids, ["helmet"]);
  gear(target, "other-helmet", { equippedSlot: "head" });
  assert.throws(() => itemTransferOperations(helmet, target, { kind: "slot", slot: "head" }), /Слот занят/);
  gear(target, "block", { placement: { surface: "pocket-1", x: 0, y: 0, rotated: false } });
  assert.throws(() => itemTransferOperations(helmet, target,
    { kind: "grid", surface: "pocket-1", x: 0, y: 0, rotated: false }), /Выбранные клетки заняты/);
  assert.deepEqual(source.items.map(item => item.id), ["helmet"]);
  assert.deepEqual(target.items.map(item => item.id), ["other-helmet", "block"]);
});
