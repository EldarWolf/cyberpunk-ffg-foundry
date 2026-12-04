import assert from "node:assert/strict";
import test from "node:test";
import { canPlace, cellAt, footprint } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { editPhysical, moveItem, placementFor, snapshot } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";

const moduleId = "cyberpunk-ffg-armory";

function makeActor(id, inventory) {
  const items = [];
  items.has = id => items.some(item => item.id === id);
  const actor = { uuid: `Actor.${id}`, name: id, isOwner: true, items };
  for (const [id, data] of Object.entries(inventory)) {
    let flags = structuredClone(data);
    items.push({
      id, name: id, type: "gear", actor, isOwner: true,
      getFlag: () => flags,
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
