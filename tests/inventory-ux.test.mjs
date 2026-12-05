import assert from "node:assert/strict";
import test from "node:test";
import { equipItemLocal, primaryLoadout } from "../modules/cyberpunk-ffg-armory/scripts/equipment.mjs";
import { gridDrop, previewMove } from "../modules/cyberpunk-ffg-armory/scripts/inventory-move.mjs";
import { rotateInventoryDrag } from "../modules/cyberpunk-ffg-armory/scripts/inventory-dnd.mjs";
import { placeAsUser } from "../modules/cyberpunk-ffg-armory/scripts/grid-placement.mjs";
import { importItem, planIntake } from "../modules/cyberpunk-ffg-armory/scripts/intake.mjs";
import { moveItemNow, snapshot } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const inventoryPath = `flags.${moduleId}.inventory`;
const cell = (surface, x = 0, y = 0) => ({ surface, x, y, rotated: false });

test("physical R rotates the held footprint about its grip and consumes repeats", () => {
  const drag = { ghost: {}, size: { w: 2, h: 1 }, grab: { x: 0.8, y: 0.25 }, rotated: false };
  let handled = 0;
  const event = { code: "KeyR", key: "к", preventDefault: () => { handled++; }, stopImmediatePropagation: () => { handled++; } };
  assert.equal(rotateInventoryDrag(drag, { ...event, ctrlKey: true }), false);
  assert.equal(rotateInventoryDrag(drag, event), true);
  assert.deepEqual(drag.grab, { x: 0.75, y: 0.8 });
  assert.equal(rotateInventoryDrag(drag, { ...event, repeat: true }), false);
  assert.equal(drag.rotated, true);
  const grid = { getBoundingClientRect: () => ({ left: 100, top: 100, width: 120, height: 90 }) };
  assert.deepEqual(gridDrop(grid, { id: "personal", w: 4, h: 3 }, { x: 133, y: 160 },
    drag.size, drag.rotated, drag.grab), { kind: "grid", surface: "personal", x: 1, y: 1, rotated: true });
  assert.equal(rotateInventoryDrag(drag, event), true);
  assert.deepEqual(drag.grab, { x: 0.8, y: 0.25 });
  assert.equal(handled, 6);
});

function actor(id = "Actor.ux") {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  for (const method of ["some", "find"]) items[method] = callback => [...items.values()][method](callback);
  return { uuid: id, type: "character", isOwner: true, items };
}

function item(owner, id, inventory, type = "gear") {
  const contents = { _id: id, name: id, type, img: "item.png", system: { equippable: { equipped: false } },
    flags: { [moduleId]: { inventory } } };
  const document = { ...contents, id, uuid: `Item.${id}`, actor: owner, documentName: "Item", isOwner: true,
    testUserPermission: () => true, getFlag: (scope, key) => contents.flags[scope]?.[key], toObject: () => structuredClone(contents) };
  owner?.items.set(id, document);
  return document;
}

test("the swap preview preserves the rule for a crowded source grid with room in a different backpack", async () => {
  const target = actor();
  const bag = item(target, "First bag", { worn: true, equippedSlot: "backpack", backpack: { id: "full", w: 2, h: 2 } });
  item(target, "Other bag", { backpack: { id: "other", w: 4, h: 4 } });
  const incoming = item(target, "New helmet", { placement: cell("full"), allowedSlots: ["head"] });
  const earlier = item(target, "Old helmet", { w: 2, h: 2, equippedSlot: "head", allowedSlots: ["head"] });
  item(target, "Filler", { w: 1, h: 2, placement: cell("full", 1) });
  const state = snapshot(target);
  assert.equal(state.bySurface.get("full").occupants.length, 2);
  assert.equal(state.bySurface.get("other").occupants.length, 0);
  let batch;
  target.updateEmbeddedDocuments = async (_type, updates) => (batch = updates);
  const preview = previewMove(incoming, target, { kind: "slot", slot: "head" });
  assert.deepEqual(preview.returns, [{ name: earlier.name, destination: "Вне сетки" }]);
  assert.deepEqual(incoming.getFlag(moduleId, "inventory").placement, cell("full"));
  assert.equal(batch, undefined);
  await equipItemLocal(incoming, "head", { replace: true, expected: preview.expected });
  assert.deepEqual(batch.map(row => [row._id, row[inventoryPath].equippedSlot, row[inventoryPath].placement]),
    [[incoming.id, "head", null], [earlier.id, null, null]]);
  assert.equal(bag.getFlag(moduleId, "inventory").backpack.id, "full");
});

test("stale confirmation and an occupied footprint never write", async () => {
  const target = actor("Scene.qa.Token.rival.Actor.qa");
  const first = item(target, "First", { placement: cell("pocket-1"), allowedSlots: ["head"] });
  const second = item(target, "Second", { equippedSlot: "head" });
  item(target, "Blocker", { placement: cell("pocket-2") });
  let writes = 0;
  target.updateEmbeddedDocuments = async () => { writes++; };
  const preview = previewMove(first, target, { kind: "slot", slot: "head" });
  second.getFlag(moduleId, "inventory").equippedSlot = "belt";
  await assert.rejects(equipItemLocal(first, "head", { replace: true, expected: preview.expected }), /Экипировка изменилась/);
  assert.throws(() => previewMove(first, target, { kind: "grid", ...cell("pocket-2") }), /клетки заняты/);
  assert.equal(writes, 0);
});

test("a rotated drop uses the exact footprint and moving from Primary makes the next two items ready", async () => {
  const grid = { getBoundingClientRect: () => ({ left: 100, top: 100, width: 120, height: 90 }) };
  const spot = gridDrop(grid, { id: "personal", w: 4, h: 3 }, { x: 133, y: 112 }, { w: 2, h: 1 }, true);
  assert.deepEqual(spot, { kind: "grid", surface: "personal", x: 1, y: 0, rotated: true });

  const target = actor();
  target.flags = { [moduleId]: { equipment: { primaryCapacity: [2] } } };
  const heavy = item(target, "Two hands", { equippedSlot: "primary", primaryCost: 2, w: 2, h: 1 }, "weapon");
  const sidearm = item(target, "One hand", { equippedSlot: "offhand", primaryCost: 1 }, "weapon");
  const other = item(target, "Other hand", { equippedSlot: "primary-3", primaryCost: 1 }, "weapon");
  assert.equal(primaryLoadout(target).offhand, null);
  target.updateEmbeddedDocuments = async (_type, records) => records.map(record => {
    const stored = target.items.get(record._id);
    stored.flags[moduleId].inventory = record[inventoryPath];
    return stored;
  });
  await moveItemNow(heavy, target, spot);
  assert.equal(primaryLoadout(target).main, sidearm);
  assert.equal(primaryLoadout(target).offhand, other);
  assert.equal(heavy.getFlag(moduleId, "inventory").placement.rotated, true);
});

test("direct catalogue intake preflights a replacement and preserves the catalogue document", async t => {
  const target = actor();
  const prior = item(target, "Replaced", { equippedSlot: "head" });
  const source = item(null, "Catalogue helmet", { allowedSlots: ["head"] });
  const before = source.toObject();
  let probes = 0;
  t.mock.method(console, "warn", () => {});
  const oldGame = globalThis.game;
  const oldFoundry = globalThis.foundry;
  t.after(() => { globalThis.game = oldGame; globalThis.foundry = oldFoundry; });
  globalThis.game = { user: {} };
  globalThis.foundry = { utils: {
    getProperty: (object, path) => path.split(".").reduce((result, key) => result?.[key], object),
    setProperty(object, path, value) {
      const keys = path.split(".");
      const tail = keys.pop();
      const parent = keys.reduce((result, key) => result[key] ??= {}, object);
      parent[tail] = value;
    },
    deepClone: structuredClone,
  }, documents: {
    async modifyBatch(operations) {
      probes++;
      assert.equal(operations.every(operation => operation.dryRun), true);
      operations[1].updates.length = 0;
    },
  } };
  const options = { id: "receipt", destination: { kind: "slot", slot: "head" } };
  const plan = planIntake(source, target, options);
  assert.equal(plan.data.flags[moduleId].inventory.equippedSlot, "head");
  assert.deepEqual(plan.returns, [{ name: prior.name, destination: "Вне сетки" }]);
  await assert.rejects(importItem(source, target, { ...options, expected: plan.expected }), /до записи/);
  assert.equal(probes, 1);
  assert.equal(target.items.size, 1);
  assert.equal(prior.getFlag(moduleId, "inventory").equippedSlot, "head");
  assert.deepEqual(source.toObject(), before);
});

test("the active GM checks the caller's Compendium permission before equipping an import", async t => {
  const target = actor();
  target.documentName = "Actor";
  target.testUserPermission = (user, permission) => user.id === "player" && permission === "OWNER";
  const source = item(null, "Catalogue helmet", {});
  source.pack = "world.private-items";
  const player = { id: "player" };
  const oldGame = globalThis.game;
  const oldFoundry = globalThis.foundry;
  t.after(() => { globalThis.game = oldGame; globalThis.foundry = oldFoundry; });
  let checked;
  globalThis.game = { user: { isGM: true }, packs: new Map([[source.pack, {
    visible: true,
    testUserPermission(user, permission) {
      checked = [user, permission];
      return false;
    },
  }]]) };
  globalThis.foundry = { utils: { fromUuid: async () => source } };
  const request = { kind: "intake", actorUuid: target.uuid, itemId: "abcdefghijklmnop",
    sourceUuid: "Compendium.world.private-items.Item.abcdefghijklmnop", slot: "head" };
  await assert.rejects(placeAsUser(player, target, request), /Источник или персонаж недоступны/);
  assert.deepEqual(checked, [player, "OBSERVER"]);
  assert.equal(target.items.size, 0);
});
