import assert from "node:assert/strict";
import test from "node:test";
import { pockets } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { destinationForPickup, topLevelItems } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { authorizeLoot, authorizeStorageAccess, requestLoot } from "../modules/cyberpunk-ffg-armory/scripts/loot.mjs";
import { legacyVaultFootprint, storageConfiguration } from "../modules/cyberpunk-ffg-armory/scripts/storage.mjs";
import { registerStorageTokens } from "../modules/cyberpunk-ffg-armory/scripts/storage-tokens.mjs";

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

test("token loot denies locks, hidden tokens, other scenes and a different character's nearby token", () => {
  const user = { viewedScene: "qa-scene" };
  const target = { uuid: "Actor.player", testUserPermission: () => true };
  const token = { uuid: "Scene.qa-scene.Token.loot", x: 500, y: 400, width: 1, height: 1 };
  const playerToken = { x: 400, y: 400, width: 1, height: 1, actor: target };
  token.parent = { id: user.viewedScene, grid: { size: 100 }, tokens: [playerToken] };
  const entry = { tokenUuid: token.uuid };
  const config = storageConfiguration({ rangeMode: "adjacent" });
  assert.doesNotThrow(() => authorizeStorageAccess(user, target, entry, token, config));
  assert.throws(() => authorizeStorageAccess(user, target, entry, token, { ...config, locked: true }), /заперт/);
  assert.throws(() => authorizeStorageAccess(user, target, entry, { ...token, hidden: true }, config), /текущей сцене/);
  assert.throws(() => authorizeStorageAccess({ viewedScene: "different" }, target, entry, token, config), /текущей сцене/);
  assert.throws(() => authorizeStorageAccess(user, { ...target, uuid: "Actor.other" }, entry, token, config), /Подойди/);
  playerToken.y = 700;
  assert.throws(() => authorizeStorageAccess(user, target, entry, token, config), /Подойди/);
});

test("a player cannot write a loot request without an active GM", async t => {
  globalThis.game = {
    user: { id: "player", isGM: false }, users: { get: () => ({ active: false, isGM: true }) },
    settings: { get: () => ({ authorityId: "absent", sources: [] }) },
  };
  t.after(() => delete globalThis.game);
  await assert.rejects(requestLoot("take", { source: "stash", target: "Actor.player", item: "loot" }), /подключённый ведущий/);
});

test("the current canvas and redrawn tokens route only visible published sources", async t => {
  const assigned = { type: "character", isOwner: true, uuid: "Actor.assigned" };
  const receiver = { type: "character", isOwner: true, uuid: "Scene.scene.Token.receiver.Actor.pc" };
  const opens = [];
  let native = 0;
  const makeToken = (uuid, visible = true) => ({
    layer: { active: true }, isVisible: visible, document: { uuid, name: uuid },
    mouseInteractionManager: { callbacks: { clickLeft2: () => { native++; } }, permissions: { clickLeft2: false } },
  });
  const stash = makeToken("Scene.scene.Token.stash");
  const merchant = makeToken("Scene.scene.Token.merchant");
  const npc = makeToken("Scene.scene.Token.npc");
  const tokens = [stash, merchant, npc];
  for (const token of tokens) token.document.object = token;
  const sources = [
    { tokenUuid: stash.document.uuid, sceneId: "scene", id: "loot", kind: "stash" },
    { tokenUuid: merchant.document.uuid, sceneId: "scene", id: "shop", kind: "merchant" },
  ];
  const hooks = new Map();
  globalThis.Hooks = { on: (hook, call) => hooks.set(hook, call) };
  globalThis.game = { activeTool: "select", user: { viewedScene: "scene", character: assigned },
    settings: { get: () => ({ sources }) } };
  globalThis.canvas = { tokens: { placeables: tokens, controlled: [{ actor: receiver, document: {} }] },
    controls: { ruler: { active: false } } };
  globalThis.foundry = { utils: { fromUuidSync: uuid => tokens.find(token => token.document.uuid === uuid)?.document } };
  t.after(() => { for (const name of ["Hooks", "game", "canvas", "foundry"]) delete globalThis[name]; });
  registerStorageTokens(async (...args) => opens.push(args));
  let stopped = 0;
  const event = { stopPropagation: () => { stopped++; } };
  function click(token) {
    const manager = token.mouseInteractionManager;
    if (typeof manager.permissions.clickLeft2 === "function" && manager.permissions.clickLeft2(game.user, event)) {
      manager.callbacks.clickLeft2(event);
    }
  }
  click(stash);
  assert.deepEqual(opens, [[receiver, false, "loot", { verifyAccess: true }]]);
  stash.document.hidden = true;
  click(stash);
  click(npc);
  assert.equal(opens.length, 1);
  canvas.tokens.controlled = [];
  merchant.mouseInteractionManager = makeToken("replacement").mouseInteractionManager;
  hooks.get("drawToken")(merchant);
  hooks.get("drawToken")(merchant);
  await Promise.resolve();
  game.activeTool = "target";
  click(merchant);
  game.activeTool = "select";
  merchant.isVisible = false;
  click(merchant);
  merchant.isVisible = true;
  click(merchant);
  assert.equal(native, 0);
  assert.equal(stopped, 2);
  assert.deepEqual(opens[1], [assigned, true, "shop", { verifyAccess: true }]);
  // An unrelated token still runs the original sheet callback when its native permission allows it.
  const normal = makeToken("Scene.scene.Token.normal");
  normal.mouseInteractionManager.permissions.clickLeft2 = true;
  hooks.get("drawToken")(normal);
  await Promise.resolve();
  click(normal);
  assert.equal(native, 1);
});

test("legacy Item Piles vault data provides footprint and only inherits coordinates in a storage grid", () => {
  const flags = { "item-piles": { item: { width: 2, height: "1", x: 31, y: "30", flipped: true } } };
  const item = { _source: { flags }, actor: { getFlag: () => ({ w: 32, h: 32 }) } };
  assert.deepEqual(legacyVaultFootprint(item), { w: 2, h: 1,
    placement: { surface: "storage", x: 31, y: 30, rotated: true } });
  assert.deepEqual(legacyVaultFootprint({ ...item, actor: null }), { w: 2, h: 1 });
  assert.equal(flags["item-piles"].item.x, 31);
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
