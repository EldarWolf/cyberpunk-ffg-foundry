import assert from "node:assert/strict";
import test from "node:test";
import { pockets } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { destinationForPickup, topLevelItems } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { authorizeLoot } from "../modules/cyberpunk-ffg-armory/scripts/loot.mjs";

test("looting requires a currently published source and ownership of the receiving PC", () => {
  const player = { id: "player" };
  const source = { uuid: "Actor.guard", type: "rival" };
  const target = { type: "character", testUserPermission: (user, level) => user.id === player.id && level === "OWNER" };
  const entry = { id: "grant", uuid: source.uuid, kind: "npc" };
  assert.throws(() => authorizeLoot(player, target, undefined, source), /ещё не открыл/);
  assert.throws(() => authorizeLoot({ id: "someone-else" }, target, entry, source), /нет прав/);
  assert.throws(() => authorizeLoot(player, target, { ...entry, uuid: "Actor.other" }, source), /ещё не открыл/);
  assert.doesNotThrow(() => authorizeLoot(player, target, entry, source));
  assert.doesNotThrow(() => authorizeLoot(player, target, { ...entry, kind: "stash" }, source));
  assert.throws(() => authorizeLoot(player, target, { ...entry, kind: "merchant" }, source), /ещё не открыл/);
  assert.throws(() => authorizeLoot(player, target, entry, source, true), /торговца/);
  assert.doesNotThrow(() => authorizeLoot(player, target, { ...entry, kind: "merchant" }, source, true));
});

test("loot finds free pockets and can rotate into the worn bag with no space bypass", () => {
  const item = { type: "gear", getFlag: () => ({ w: 1, h: 1 }) };
  const occupied = { id: "battery", x: 0, y: 0, w: 1, h: 1 };
  const bySurface = new Map(pockets.map(pocket => [pocket.id, { ...pocket, occupants: [occupied] }]));
  bySurface.get("pocket-3").occupants = [];
  assert.deepEqual(destinationForPickup(item, { bySurface }), { kind: "grid", surface: "pocket-3", x: 0, y: 0, rotated: false });
  item.getFlag = () => ({ w: 2, h: 1 });
  assert.throws(() => destinationForPickup(item, { bySurface }), /нет места/);
  const equipped = { id: "bag", w: 1, h: 2, occupants: [] };
  assert.deepEqual(destinationForPickup(item, { bySurface, equipped }), { kind: "grid", surface: "bag", x: 0, y: 0, rotated: true });
});

test("loot lists carried bags as a unit and excludes non-physical actor data", () => {
  const actor = { items: [] };
  const add = (id, type, data = {}) => actor.items.push({ id, type, getFlag: () => data });
  add("talent", "talent");
  add("bag", "gear", { backpack: { id: "pack", w: 2, h: 2 } });
  add("inside", "gear", { placement: { surface: "pack", x: 0, y: 0 } });
  add("loose", "weapon");
  assert.deepEqual(topLevelItems(actor).map(item => item.id), ["bag", "loose"]);
});
