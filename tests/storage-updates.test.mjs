import assert from "node:assert/strict";
import test from "node:test";
import { scopeMatches, storageDocumentScope } from "../modules/cyberpunk-ffg-armory/scripts/storage-updates.mjs";
import { saveStorageView } from "../modules/cyberpunk-ffg-armory/scripts/storage-view.mjs";
import { lootLayout } from "../modules/cyberpunk-ffg-armory/scripts/token-loot.mjs";
import { acceptCartChanges, cartTotals, reconcileCart } from "../modules/cyberpunk-ffg-armory/scripts/trade-cart.mjs";

test("an embedded synthetic update only matches its token while a base change refreshes its inheritors", () => {
  const base = { documentName: "Actor", id: "shared", uuid: "Actor.shared" };
  const token = name => ({ documentName: "Token", uuid: `Scene.test.Token.${name}`, actorId: "shared", actorLink: false });
  const first = token("first"), second = token("second");
  const synthetic = parent => ({ documentName: "Actor", id: base.id, uuid: `${parent.uuid}.Actor.shared`, isToken: true, token: parent });
  const actorA = synthetic(first), actorB = synthetic(second);
  const item = { documentName: "Item", actor: actorA };
  const delta = { documentName: "ActorDelta", parent: first };
  for (const change of [item, delta, first]) {
    const scope = storageDocumentScope(change);
    assert.equal(scopeMatches(scope, actorA), true);
    assert.equal(scopeMatches(scope, actorB), false);
    assert.equal(scopeMatches(scope, base), false);
  }
  for (const actor of [base, actorA, actorB]) assert.equal(scopeMatches(storageDocumentScope(base), actor), true);
  const linked = { ...token("linked"), actor: base, actorLink: true };
  assert.equal(scopeMatches(storageDocumentScope(linked), base), true);
  assert.equal(scopeMatches(storageDocumentScope(linked), actorB), false);
});

test("an unavailable buy or sale is removed without replacing an independent draft; changes require acceptance", () => {
  const line = (side, name, amount, expected, price) => ({ side, item: name, name, amount, expected, price });
  const steady = line("buy", "Steady", 1, 1, 20);
  const stack = line("buy", "Stack", 4, 5, 10);
  const cart = new Map([["buy:Last", line("buy", "Last", 1, 1, 30)], ["buy:Steady", steady],
    ["buy:Stack", stack], ["sell:Sold", line("sell", "Sold", 1, 1, 15)]]);
  const state = { stock: [{ id: "Steady", quantity: 1, price: 20 }, { id: "Stack", quantity: 3, price: 12 }], inventory: [] };
  assert.deepEqual(reconcileCart(cart, state), { changed: true, removed: ["Last", "Sold"] });
  assert.equal(cart.get("buy:Steady"), steady);
  assert.deepEqual(cart.get("buy:Stack").review, { available: 3, amount: 3, price: 12, equipped: false });
  assert.deepEqual(cartTotals(cart.values()), { buy: 60, sell: 0, net: 60 });
  assert.deepEqual(reconcileCart(cart, state), { changed: false, removed: [] });
  acceptCartChanges(cart);
  assert.equal(cart.get("buy:Stack").expected, 3);
  assert.equal(cart.get("buy:Stack").review, null);
  assert.deepEqual(cartTotals(cart.values()), { buy: 56, sell: 0, net: 56 });
});

test("removing stock leaves other display coordinates including column eight unchanged", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), w: 1, h: 1 }));
  const initial = lootLayout(items, 4, 3, { compact: true, minWidth: 8 });
  const prior = new Map(initial.tiles.map(row => [row.id, row.box]));
  const layout = lootLayout(items.slice(1), 4, 3, { compact: true, minWidth: 8, prior });
  assert.equal(layout.w, 8);
  assert.equal(layout.tiles.find(row => row.id === "8").box.x, 7);
  assert.deepEqual(layout.tiles.map(row => row.box), initial.tiles.slice(1).map(row => row.box));
});

test("view replacement restores named scroll regions and matching focus without moving scroll", () => {
  const document = { body: {}, activeElement: null };
  const pane = (x, y) => ({ dataset: { storageScroll: "catalogue" }, scrollLeft: x, scrollTop: y,
    closest: () => null, scrollTo(left, top) { this.scrollLeft = left; this.scrollTop = top; } });
  const before = pane(18, 243), after = pane(0, 0);
  const focus = region => ({ dataset: { cpInspect: "the-item" }, closest: () => region,
    focus(options) { document.activeElement = this; assert.deepEqual(options, { preventScroll: true }); } });
  const old = focus(before), replacement = focus(after);
  document.activeElement = old;
  const restore = saveStorageView({ ownerDocument: document, contains: node => node === old, querySelectorAll: () => [before] });
  document.activeElement = document.body;
  restore({ isConnected: true, querySelector: () => null,
    querySelectorAll: selector => selector.startsWith("button") ? [replacement] : [after] });
  assert.equal(document.activeElement, replacement);
  assert.deepEqual([after.scrollLeft, after.scrollTop], [18, 243]);
});
