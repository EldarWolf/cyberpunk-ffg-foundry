import assert from "node:assert/strict";
import test from "node:test";
import { canPlace, cellAt, footprint, gridGeometry } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { editPhysical, firstFit, geometryKey, moveItem, placementFor, snapshot } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { validInventory } from "../modules/cyberpunk-ffg-armory/scripts/schema.mjs";

const moduleId = "cyberpunk-ffg-armory";

function makeActor(id, inventory) {
  const items = [];
  items.has = id => items.some(item => item.id === id);
  const actor = { uuid: `Actor.${id}`, name: id, isOwner: true, items };
  for (const [id, data] of Object.entries(inventory)) {
    let flags = structuredClone(data);
    items.push({
      id, name: id, type: "gear", actor, isOwner: true,
      getFlag: (_module = moduleId, key = "inventory") => key === "inventory" ? flags : undefined,
      async setFlag(_module, _key, value) { flags = value; },
      toObject: () => ({ _id: id, type: "gear", flags: { [moduleId]: { inventory: structuredClone(flags) } } }),
    });
  }
  return actor;
}

const pack = { w: 2, h: 2, backpack: { id: "bag-01", w: 5, h: 4 }, worn: true };
const med = { w: 2, h: 1, placement: { surface: "bag-01", x: 2, y: 1, rotated: true } };

test("placement uses rotated dimensions, rejects overlap and ignores the moved item", () => {
  const grid = { w: 5, h: 4 };
  const item = { id: "med", x: 4, y: 2, ...footprint({ w: 2, h: 1 }, true) };
  assert.equal(canPlace(grid, [{ ...item }], item), true);
  assert.equal(canPlace(grid, [{ ...item, id: "other" }], item), false);
  assert.equal(canPlace(grid, [], { ...item, ...footprint({ w: 2, h: 1 }) }), false);
  assert.deepEqual(cellAt({ left: 10, top: 20, width: 100, height: 80 }, grid,
    { x: 70, y: 70 }, { x: 0.75, y: 0.25 }, { w: 2, h: 1 }), { x: 2, y: 2 });
});

test("removing and equipping a pack keeps the placed items on the same cells", async () => {
  const actor = makeActor("source", { pack, med });
  const [bag] = actor.items;
  await moveItem(bag, actor, { kind: "loose" });
  let state = snapshot(actor);
  assert.equal(state.equipped, undefined);
  assert.deepEqual(state.bySurface.get("bag-01").occupants[0].item.getFlag().placement, med.placement);
  await moveItem(bag, actor, { kind: "equip" });
  state = snapshot(actor);
  assert.equal(state.equipped.item, bag);
  assert.deepEqual(state.equipped.occupants[0].item.getFlag().placement, med.placement);
});

test("placement into a different actor checks occupants with matching embedded IDs", () => {
  const placement = { surface: "pocket-1", x: 0, y: 0, rotated: false };
  const source = makeActor("source", { battery: { w: 1, h: 1 } });
  const target = makeActor("target", { battery: { w: 1, h: 1, placement } });
  const destination = { ...placement, kind: "grid" };
  assert.throws(() => placementFor(source.items[0], snapshot(target), destination), /не помещается/);
  assert.deepEqual(placementFor(target.items[0], snapshot(target), destination).placement, placement);
});

test("incompatible changes leave both item and pack dimensions as before", async () => {
  const actor = makeActor("source", { pack, med });
  const [bag, item] = actor.items;
  await assert.rejects(editPhysical(bag, { w: 2, h: 2 }, { w: 2, h: 2 }), /текущих клетках/);
  await assert.rejects(editPhysical(item, { w: 4, h: 1 }, null), /соседние клетки/);
  assert.equal(snapshot(actor).equipped.w, 5);
  assert.equal(item.getFlag().w, 2);
  assert.throws(() => placementFor(bag, snapshot(actor), { kind: "grid", surface: "bag-01", x: 0, y: 0 }), /слоту/);
});

test("pack and contents are transferred together while exact coordinates stay intact", async () => {
  const source = makeActor("source", { pack, med });
  const target = makeActor("target", {});
  let operations;
  globalThis.foundry = {
    utils: { setProperty(object, path, value) {
      assert.equal(path, `flags.${moduleId}.inventory`);
      object.flags[moduleId].inventory = value;
    } },
    documents: { async modifyBatch(batch) {
      operations = batch;
      return [[{ id: "created-pack" }, { id: "created-med" }], ["pack", "med"]];
    } },
  };
  try {
    await moveItem(source.items[0], target, { kind: "loose" });
    assert.equal(operations[0].parent, target);
    assert.equal(operations[1].parent, source);
    assert.deepEqual(operations[1].ids, ["pack", "med"]);
    const [bag, item] = operations[0].data.map(record => record.flags[moduleId].inventory);
    assert.equal(bag.backpack.id, "bag-01");
    assert.equal(bag.worn, false);
    assert.deepEqual(item.placement, med.placement);
  } finally {
    delete globalThis.foundry;
  }
});

test("the schema accepts old rectangles and rejects malformed or empty cell masks", () => {
  assert.deepEqual(gridGeometry({ w: 2, h: 2, mask: ["11", "11"] }), { w: 2, h: 2 });
  assert.equal(validInventory(pack), true);
  assert.equal(validInventory({ ...pack, mask: ["10", "11"] }), true);
  assert.equal(validInventory({ ...pack, mask: ["00", "00"] }), false);
  assert.equal(validInventory({ ...pack, backpack: { ...pack.backpack, mask: ["11"] } }), false);
  assert.equal(validInventory({ w: 1, h: 1, container: { sections: [{ w: 2, h: 1, mask: ["10"] }] } }), true);
});

test("irregular footprints share a bounding box without sharing cells and rotate to fit a masked bag", () => {
  const shape = { w: 2, h: 2, mask: ["10", "11"] };
  const turned = footprint(shape, true);
  assert.deepEqual(turned, { w: 2, h: 2, mask: ["11", "10"] });
  const wide = footprint({ w: 3, h: 2, mask: ["100", "111"] }, true);
  assert.deepEqual(wide, { w: 2, h: 3, mask: ["11", "10", "10"] });
  const actor = makeActor("fit", { pack: { ...pack, backpack: { id: "bag-01", ...turned } } });
  const item = makeActor("import", { shaped: shape }).items[0];
  const state = snapshot(actor);
  assert.deepEqual(firstFit(item, state), { kind: "grid", surface: "bag-01", x: 0, y: 0, rotated: true });
  assert.throws(() => placementFor(item, state, { kind: "grid", surface: "bag-01", x: 0, y: 0, rotated: false }), /закрытые клетки/);
  const placed = { id: "part", x: 0, y: 0, ...shape };
  assert.equal(canPlace({ w: 2, h: 2 }, [placed], { x: 1, y: 0, w: 1, h: 1 }), true);
  assert.equal(canPlace({ w: 2, h: 2 }, [placed], { x: 1, y: 1, w: 1, h: 1 }), false);
});

test("converting a worn legacy backpack to a masked surface keeps its ID, rotated item and claim", async () => {
  const occupied = { ...med, placement: { ...med.placement, claim: { id: "claim", at: 1 } } };
  const actor = makeActor("legacy", { pack, med: occupied });
  const [bag, legacy] = actor.items;
  const old = bag.getFlag();
  const geometry = { w: 5, h: 4, mask: ["01111", "11111", "11111", "11111"] };
  await editPhysical(bag, pack, geometry, { expected: geometryKey(old) });
  assert.equal(snapshot(actor).equipped.id, "bag-01");
  assert.deepEqual(snapshot(actor).equipped.occupants.map(row => [row.id, row.x, row.y, row.rotated]), [["med", 2, 1, true]]);
  assert.deepEqual(legacy.getFlag(), occupied);
  const saved = structuredClone(bag.getFlag());
  await assert.rejects(editPhysical(bag, pack, { ...geometry, mask: ["01111", "11011", "11111", "11111"] }), /текущих клетках/);
  await assert.rejects(editPhysical(bag, pack, old.backpack, { expected: geometryKey(old) }), /уже изменилась/);
  assert.deepEqual(bag.getFlag(), saved);
  await editPhysical(bag, pack, old.backpack);
  assert.equal(bag.getFlag().backpack.mask, null);
});

test("a GM edits section shapes without changing section keys, access or filters; a locked catalogue is denied", async () => {
  globalThis.game = { user: { isGM: true } };
  try {
    const filter = ["tag"];
    const section = { id: "main", label: "Основная", w: 3, h: 2, acceptsAny: filter };
    const actor = makeActor("rig", { rig: { w: 2, h: 2, worn: true, container: { id: "rig", kind: "rig", accessTier: "quick", sections: [section] } },
      old: { w: 2, h: 1, placement: { surface: "rig/main", x: 1, y: 0, rotated: false } } });
    const [rig] = actor.items;
    await editPhysical(rig, { w: 2, h: 2 }, null, { sections: [{ w: 3, h: 2, mask: ["011", "111"] }] });
    const stored = rig.getFlag().container;
    assert.deepEqual(stored.sections, [{ ...section, mask: ["011", "111"] }]);
    assert.equal(stored.accessTier, "quick");
    assert.equal(snapshot(actor).bySurface.get("rig/main").occupants[0].id, "old");
    const world = { ...rig, actor: null, compendium: { locked: true } };
    await assert.rejects(editPhysical(world, { w: 1, h: 1 }, null), /Нет доступа/);
  } finally {
    delete globalThis.game;
  }
});
