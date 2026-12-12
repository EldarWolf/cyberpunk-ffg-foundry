import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { equipItemLocal, equipmentRows, loadout, planEquip, primaryLoadout, primarySlotCards, suitableSlots } from "../modules/cyberpunk-ffg-armory/scripts/equipment.mjs";
import { gridDrop, previewMove } from "../modules/cyberpunk-ffg-armory/scripts/inventory-move.mjs";
import { itemActionChoices } from "../modules/cyberpunk-ffg-armory/scripts/inventory-controls.mjs";
import { placeInventoryPopover } from "../modules/cyberpunk-ffg-armory/scripts/inventory-popovers.mjs";
import { rotateInventoryDrag } from "../modules/cyberpunk-ffg-armory/scripts/inventory-dnd.mjs";
import { gridArt, inventorySprite } from "../modules/cyberpunk-ffg-armory/scripts/inventory-art.mjs";
import { inventoryBoardView, surfaceView } from "../modules/cyberpunk-ffg-armory/scripts/inventory-board.mjs";
import { footprint, gridSpritePath, pockets } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { placeAsUser } from "../modules/cyberpunk-ffg-armory/scripts/grid-placement.mjs";
import { importItem, planIntake } from "../modules/cyberpunk-ffg-armory/scripts/intake.mjs";
import { moveItemNow, placementFor, snapshot } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { validInventory } from "../modules/cyberpunk-ffg-armory/scripts/schema.mjs";
import { weaponSheetCards } from "../modules/cyberpunk-ffg-armory/scripts/weapon-sheet-tab.mjs";

const inventoryPath = `flags.${moduleId}.inventory`;
const cell = (surface, x = 0, y = 0) => ({ surface, x, y, rotated: false });

test("Kontur maps only modelled slots and preserves carried item artwork and accessible labels", t => {
  globalThis.game = { user: { isGM: false } };
  t.after(() => delete globalThis.game);
  const owner = actor();
  item(owner, "helmet", { equippedSlot: "head", worn: true });
  const view = inventoryBoardView(owner);
  const slotAsset = slot => slot.glyphArt.split("/").at(-1);
  assert.deepEqual(view.bodySlots.map(slot => [slot.id, slotAsset(slot)]), [
    ["head", "head.svg"], ["face", "face.svg"], ["underlay", "underlay.svg"],
    ["armour", "armor.svg"], ["rig", "rig.svg"], ["backpack", "backpack.svg"],
  ]);
  assert.equal(view.bodySlots[0].item?.img, "item.png");
  assert.equal(view.bodySlots[0].label, "Голова");
  assert.deepEqual(view.weaponSlots.map(slot => [slot.id, slotAsset(slot)]), [
    ["primary", "primary.svg"], ["offhand", "primary.svg"], ["holster", "secondary.svg"], ["melee", "sword.svg"],
  ]);
  assert.equal(view.weaponSlots.at(-1).glyphArt, "icons/svg/sword.svg");
  for (const slot of [...view.bodySlots, ...view.weaponSlots].filter(slot => slot.glyphArt.startsWith("modules/"))) {
    const asset = readFileSync(new URL(`../${slot.glyphArt}`, import.meta.url), "utf8");
    assert.match(asset, /viewBox="0 0 32 32"/);
  }
  const png = readFileSync(new URL(`../${view.silhouette}`, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1122, 1402]);
});

test("eight real pockets preserve the old addresses and the eighth accepts a one-cell item", () => {
  const owner = actor();
  const resident = item(owner, "resident", { placement: cell("pocket-4") });
  const spare = item(owner, "spare", {});
  const state = snapshot(owner);
  assert.deepEqual(pockets.map(pocket => pocket.id), Array.from({ length: 8 }, (_, i) => `pocket-${i + 1}`));
  assert.equal(state.bySurface.get("pocket-4").occupants[0].item, resident);
  assert.deepEqual(placementFor(spare, state, { kind: "grid", ...cell("pocket-8") }).placement, cell("pocket-8"));
  assert.throws(() => placementFor(spare, state, { kind: "grid", ...cell("pocket-9") }), /границы/);
});

test("retired equipment appears once outside the grid and preserves the belt contents", t => {
  globalThis.game = { user: { isGM: false } };
  t.after(() => delete globalThis.game);
  const owner = actor();
  const belt = item(owner, "belt", { equippedSlot: "belt", worn: true, container: { id: "belt-1",
    kind: "bandolier", accessTier: "quick", sections: [{ id: "pouch", w: 1, h: 1 }] } });
  const child = item(owner, "child", { placement: cell("belt-1/pouch") });
  const accessory = item(owner, "accessory", { equippedSlot: "accessory1", placement: cell("pocket-4") });
  const spare = item(owner, "spare", { allowedSlots: ["belt", "accessory1"] });
  const state = snapshot(owner);
  const view = inventoryBoardView(owner, { state });
  assert.deepEqual(view.loose.map(entry => entry.id).sort(), [accessory.id, belt.id, spare.id].sort());
  assert.equal(state.bySurface.get("pocket-4").occupants.length, 0);
  assert.equal(state.bySurface.get("belt-1/pouch").occupants[0].item, child);
  assert.equal(belt.getFlag(moduleId, "inventory").equippedSlot, "belt");
  assert.equal(accessory.getFlag(moduleId, "inventory").placement.surface, "pocket-4");
  assert.throws(() => planEquip(owner, spare, "accessory1"), /не подходит/);
  assert.throws(() => planEquip(owner, spare, "belt"), /не подходит/);
  assert.deepEqual(planEquip(owner, belt, null).map(row => row._id), [belt.id]);
});

test("cutouts leave active tracks in place and still reject occupied cells in a rotated footprint", () => {
  const owner = actor();
  item(owner, "rig", { equippedSlot: "rig", worn: true, container: { id: "rig", kind: "rig", accessTier: "quick",
    sections: [{ id: "tray", w: 3, h: 3, mask: ["111", "101", "111"] }] } });
  const short = item(owner, "short", { w: 2, h: 1 });
  const state = snapshot(owner);
  const surface = state.bySurface.get("rig/tray");
  const view = surfaceView(surface, state, { compact: true });
  assert.equal(view.activeCells.length, 8);
  assert.ok(!view.activeCells.includes("--row:2; --column:2"));
  assert.ok(view.activeCells.includes("--row:3; --column:3"));
  assert.deepEqual(view.capacity, { used: 0, total: 8 });
  const drop = { kind: "grid", ...cell(surface.id, 1, 0), rotated: true };
  assert.throws(() => placementFor(short, state, drop), /закрытые клетки/);
  assert.deepEqual(placementFor(short, state, { ...drop, x: 0 }).placement,
    { ...cell(surface.id), rotated: true });
});

test("item overlays stay within the viewport and choose a free side", () => {
  const box = { width: 240, height: 170 };
  assert.deepEqual(placeInventoryPopover({ left: 60, right: 100, top: 50, bottom: 85 }, box,
    { width: 900, height: 600 }), { x: 108, y: 50 });
  assert.deepEqual(placeInventoryPopover({ left: 650, right: 700, top: 550, bottom: 587 }, box,
    { width: 720, height: 600 }), { x: 402, y: 422 });
  assert.deepEqual(placeInventoryPopover({ left: 110, right: 170, top: 450, bottom: 484 }, box,
    { width: 320, height: 500 }), { x: 72, y: 272 });
});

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

test("grid art stays separate from Item.img across a rotated placement", () => {
  const target = actor();
  const sprite = "fixtures/grid/item-2x1.png";
  const data = { w: 2, h: 1, gridSprite: sprite };
  const knife = item(target, "Knife", data);
  const state = snapshot(target);
  const placed = placementFor(knife, state, { kind: "grid", surface: "personal", x: 4, y: 1, rotated: true });
  assert.equal(placed.gridSprite, sprite);
  assert.deepEqual(footprint(placed, placed.placement.rotated), { w: 1, h: 2 });
  assert.equal(knife.img, "item.png");
  assert.equal(validInventory(data), true);
  assert.equal(validInventory({ w: 1, h: 1 }), true);
  assert.equal(validInventory({ ...data, gridSprite: [] }), false);
  assert.equal(gridSpritePath({}), null);
  assert.equal(gridSpritePath({ gridSprite: "  " }), null);
  assert.equal(gridSpritePath(placed), sprite);
  const square = { ghost: {}, size: { w: 2, h: 2, gridSprite: sprite }, rotated: false };
  assert.equal(rotateInventoryDrag(square, { code: "KeyR" }), false);
  assert.equal(square.rotated, false);
});

test("saved workbench layers override a flat grid sprite without changing the icon or layer order", () => {
  const data = { w: 4, h: 2, gridSprite: "flat-grid.png", placement: { ...cell("personal"), rotated: true } };
  const carbine = item(actor(), "Carbine", data, "weapon");
  const installed = [
    { name: "Compensator", definition: { slot: "muzzle", layerImage: "muzzle.png" } },
    { name: "Sight", definition: { slot: "sight", layerImage: "sight.png" } },
  ];
  carbine.flags[moduleId].weapon = {
    activeId: "main", profiles: [{ id: "main" }], workbench: { baseImage: "base.png", installed },
  };
  const sprite = inventorySprite(carbine);
  assert.deepEqual(gridArt(carbine, data), { sprite });
  assert.deepEqual(sprite, { baseImage: "base.png", layers: [
    { src: "muzzle.png", name: "Compensator", slot: "muzzle" },
    { src: "sight.png", name: "Sight", slot: "sight" },
  ] });
  assert.equal(carbine.img, "item.png");
  installed.splice(0, installed.length);
  assert.deepEqual(gridArt(carbine, data), { src: "flat-grid.png", sized: true });
  assert.deepEqual(inventorySprite(carbine), { baseImage: "base.png", layers: [] });
  const armour = item(actor(), "Armour", {}, "armour");
  armour.flags[moduleId].weapon = { profiles: [], workbench: { baseImage: "armour.png", installed: [
    { name: "Plate", definition: { slot: "plate", layerImage: "plate.png" } },
  ] } };
  assert.equal(gridArt(armour, data).sprite.layers[0].src, "plate.png");
});

test("either Primary drop target prepares a two-handed item with the same replacement confirmation", async () => {
  const target = actor();
  const first = item(target, "First", { equippedSlot: "primary" }, "weapon");
  const second = item(target, "Second", { equippedSlot: "offhand" }, "weapon");
  const heavy = item(target, "Compact", { w: 1, h: 1 }, "weapon");
  heavy.flags[moduleId].weapon = { activeId: "p", profiles: [{ id: "p", hands: { required: 2 } }] };
  target.updateEmbeddedDocuments = async (_type, updates) => updates.map(update => {
    const stored = target.items.get(update._id);
    stored.flags[moduleId].inventory = update[inventoryPath];
    return stored;
  });
  const left = previewMove(heavy, target, { kind: "slot", slot: "primary" });
  const right = previewMove(heavy, target, { kind: "slot", slot: "offhand" });
  assert.deepEqual(right, left);
  assert.deepEqual(right.returns, [first, second].map(({ name }) => ({ name, destination: "Вне сетки" })));
  assert.deepEqual(primaryLoadout(target).items, [first, second]);

  await equipItemLocal(heavy, "offhand", { replace: true, expected: right.expected });
  const cards = primarySlotCards(equipmentRows(target));
  assert.deepEqual(cards.filter(row => row.joined).map(({ id, item }) => [id, item]), [["primary", heavy]]);
  assert.equal(cards.some(row => row.id === "offhand"), false);
  assert.throws(() => previewMove(first, target, { kind: "slot", slot: "offhand" }), /Обе руки заняты/);
  assert.deepEqual(primaryLoadout(target).items, [heavy]);

  await equipItemLocal(heavy, null);
  assert.deepEqual(primarySlotCards(equipmentRows(target)).slice(0, 2).map(({ id, item }) => [id, item]),
    [["primary", null], ["offhand", null]]);
});

test("extra Primary capacity retains a displaced offhand as a visible reserve without a second drop target", () => {
  const target = actor();
  target.flags = { [moduleId]: { equipment: { primaryCapacity: [1] } } };
  const first = item(target, "First", { equippedSlot: "primary" }, "weapon");
  const second = item(target, "Second", { equippedSlot: "offhand" }, "weapon");
  const heavy = item(target, "Long", { twoHanded: true }, "weapon");
  const plan = previewMove(heavy, target, { kind: "slot", slot: "offhand" });
  assert.deepEqual(plan.returns, [
    { name: first.name, destination: "Вне сетки" }, { name: second.name, destination: "Резерв Primary" },
  ]);
  for (const update of planEquip(target, heavy, "offhand", { replace: true })) {
    target.items.get(update._id).flags[moduleId].inventory = update[inventoryPath];
  }
  const reserve = primarySlotCards(equipmentRows(target)).find(row => row.id === "primary-reserve");
  assert.equal(reserve.item, second);
  assert.equal(reserve.noDrop, true);
  assert.throws(() => previewMove(first, target, { kind: "slot", slot: "primary", append: true }), /Лимит Primary 4\/3/);
  assert.deepEqual(primaryLoadout(target).items, [heavy, second]);
});

test("the inventory action menu starts with Move, checks ownership and omits impossible rotation", () => {
  const previous = globalThis.game;
  globalThis.game = { user: { isGM: false }, actors: [] };
  try {
    const target = actor();
    const part = item(target, "Part", { w: 2, h: 1, placement: cell("personal", 0, 3) });
    const options = { inventory: true };
    assert.deepEqual(itemActionChoices(part, options).map(([label]) => label), ["Переместить", "Сетка и маски клеток"]);
    part.isOwner = false;
    assert.deepEqual(itemActionChoices(part, options), []);
  } finally {
    globalThis.game = previous;
  }
});

test("the weapon sheet reads the equipped actor's profile and ammunition, and omits inaccessible items", () => {
  const target = actor();
  item(target, "Closed case", { container: { id: "case", kind: "case", accessTier: "closed", open: false,
    sections: [{ id: "main", w: 2, h: 2 }] } });
  const ready = item(target, "Z Carbine", { equippedSlot: "primary" }, "weapon");
  const loose = item(target, "A Sidearm", {}, "weapon");
  const hidden = item(target, "Hidden", { placement: cell("case/main") }, "weapon");
  item(target, "Native weapon", {}, "weapon");
  const first = { id: "p", label: "Ranged", magazine: { family: "pistol", capacity: 8 },
    loaded: { label: "Standard", rounds: 5 } };
  const second = { id: "s", label: "Melee" };
  for (const weapon of [ready, loose, hidden]) {
    weapon.flags[moduleId].weapon = { activeId: "p", profiles: [first, second] };
  }
  loose.isOwner = false;
  const options = { editable: true, isGM: false, worldTime: 0 };
  const cards = weaponSheetCards(target, options);
  assert.deepEqual(cards.map(({ id, editable }) => [id, editable]), [[ready.id, true], [loose.id, false]]);
  assert.deepEqual(cards[0].ammo, { type: "Standard", rounds: 5, capacity: 8, cooldown: 0, status: undefined });
  assert.deepEqual(cards[0].profiles.map(({ active }) => active), [true, false]);
  assert.equal(cards[0].canEditMagazine, false);
  ready.flags[moduleId].weapon.activeId = "s";
  const [observerCard] = weaponSheetCards(target, { ...options, editable: false });
  assert.equal(observerCard.editable, false);
  assert.equal(observerCard.profile.label, "Melee");
  assert.equal(observerCard.ammo, null);
});

test("face and underlay are independent, explicitly compatible storage slots", async () => {
  const target = actor();
  const helmet = item(target, "Old helmet", { equippedSlot: "head" });
  const armour = item(target, "Old armour", { equippedSlot: "armour" }, "armour");
  armour.system.equippable.equipped = true;
  const mask = item(target, "Mask", { allowedSlots: ["face"], placement: cell("pocket-1") });
  const padded = item(target, "Padded armour", { allowedSlots: ["underlay"], placement: cell("pocket-2") }, "armour");
  const clothing = item(target, "Clothing", { allowedSlots: ["underlay"] });
  assert.deepEqual(suitableSlots(mask), ["face"]);
  assert.deepEqual(suitableSlots(clothing), ["underlay"]);
  assert.throws(() => planEquip(target, helmet, "face"), /не подходит/);
  const batch = [];
  target.updateEmbeddedDocuments = async (_type, updates) => updates.map(update => {
    batch.push(update);
    const stored = target.items.get(update._id);
    stored.flags[moduleId].inventory = update[inventoryPath];
    stored.system.equippable.equipped = update["system.equippable.equipped"];
    return stored;
  });
  await equipItemLocal(mask, "face");
  await equipItemLocal(padded, "underlay");
  assert.deepEqual(batch.map(row => row._id), [mask.id, padded.id]);
  assert.deepEqual([...loadout(target)].map(([slot, entry]) => [slot, entry.id]), [
    ["head", helmet.id], ["armour", armour.id], ["face", mask.id], ["underlay", padded.id],
  ]);
  assert.equal(armour.system.equippable.equipped, true);
  assert.equal(padded.system.equippable.equipped, false);
});

test("new slots leave legacy slot aliases and grid placement intact", () => {
  const target = actor();
  const old = item(target, "Ordinary cloth", { placement: cell("personal", 2, 1) });
  old.flags["cm-core"] = { inventory: { equipment: { allowedSlots: ["face", "underlay"] } } };
  const armour = item(target, "Legacy body", { equippedSlot: "body" }, "armour");
  assert.equal(loadout(target).get("armour"), armour);
  assert.deepEqual(suitableSlots(old), []);
  assert.equal(suitableSlots(armour).includes("underlay"), false);
  assert.throws(() => planEquip(target, old, "underlay"), /не подходит/);
  assert.deepEqual(old.getFlag(moduleId, "inventory").placement, cell("personal", 2, 1));
  assert.equal(armour.getFlag(moduleId, "inventory").equippedSlot, "body");
});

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
