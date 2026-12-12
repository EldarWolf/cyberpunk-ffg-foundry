import assert from "node:assert/strict";
import test from "node:test";
import { authorizeStorageAccess, lootAuthorityAvailable, requestLoot } from "../modules/cyberpunk-ffg-armory/scripts/loot.mjs";
import { merchantApplication } from "../modules/cyberpunk-ffg-armory/scripts/merchant-window.mjs";

function mockWorld(t) {
  const gm = { id: "gm", isGM: true, active: false };
  const users = new Map([[gm.id, gm]]);
  Object.defineProperty(users, "activeGM", { get: () => gm.active ? gm : null });
  globalThis.game = { users, settings: { get: () => ({ authorityId: gm.id }) } };
  t.after(() => { delete globalThis.game; });
  return gm;
}

test("offline checkout leaves the draft intact and sends nothing until a GM returns", async t => {
  const gm = mockWorld(t);
  const Merchant = merchantApplication(class {
    actor = { isOwner: true };
    source = "store";
    snapshotSource = this.source;
    items = [{ id: "cable", name: "Cable", price: 50, quantity: 3 }];
    async render() {}
    request = t.mock.fn();
  });
  const window = new Merchant();
  await window.stage("buy", "cable", true);
  const revision = window.cartRevision;
  const draft = [...window.cart.entries()];
  assert.equal(lootAuthorityAvailable(), false);
  await window.commitCart(revision);
  await assert.rejects(requestLoot("cart", {}), /подключённый ведущий/);
  assert.equal(window.request.mock.callCount(), 0);
  assert.equal(window.cartRevision, revision);
  assert.deepEqual([...window.cart.entries()], draft);

  gm.active = true;
  assert.equal(lootAuthorityAvailable(), true);
  await window.commitCart(revision);
  assert.deepEqual(window.request.mock.calls.map(call => call.arguments), [["cart", undefined, {
    lines: [{ side: "buy", item: "cable", amount: 3, price: 50, expected: 3, confirmedEquipped: false }],
  }]]);
});

test("missing scene presence is a denial until the GM knows the buyer's actual scene", () => {
  const entry = { tokenUuid: "Scene.scene.Token.shop" };
  const token = { uuid: entry.tokenUuid, parent: { id: "scene" } };
  const config = { locked: false, rangeMode: "unlimited" };
  const user = { viewedScene: null };
  assert.throws(() => authorizeStorageAccess(user, {}, entry, token, config), /не получил данные/);
  assert.throws(() => authorizeStorageAccess(user, {}, entry, { ...token, hidden: true }, config), /недоступен/);
  assert.throws(() => authorizeStorageAccess(user, {}, entry, token, { ...config, locked: true }), /заперт/);
  user.viewedScene = "another";
  assert.throws(() => authorizeStorageAccess(user, {}, entry, token, config), /недоступен/);
  user.viewedScene = "scene";
  assert.doesNotThrow(() => authorizeStorageAccess(user, {}, entry, token, config));
});
