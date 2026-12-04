import assert from "node:assert/strict";
import test from "node:test";
import { creditsPath, executeTrade, merchantSnapshot, planTrade } from "../modules/cyberpunk-ffg-armory/scripts/merchant.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const receiptPath = `flags.${moduleId}.tradeReceipts`;
const buy = { action: "buy", id: "purchase-1", item: "cable", price: 40 };

function actor(id, credits, receipts = []) {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  return { id, uuid: `Actor.${id}`, isOwner: true, items,
    system: { stats: { credits: { value: credits } } }, getFlag: () => receipts };
}

function gear(owner, id, price, quantity, inventory = {}) {
  const item = { id, actor: owner, type: "gear", name: id, isOwner: true,
    system: { price: { value: price }, quantity: { value: quantity } },
    getFlag: (_module, key) => key === "inventory" ? inventory : undefined,
    toObject() { return { _id: id, name: id, type: "gear", system: structuredClone(this.system), flags: { [moduleId]: {} } }; },
  };
  owner.items.set(id, item);
  return item;
}

function stubFoundry(t) {
  const batches = [];
  globalThis.foundry = { utils: { setProperty(object, path, value) {
    assert.equal(path, `flags.${moduleId}.inventory`);
    object.flags[moduleId].inventory = value;
  } }, documents: { async modifyBatch(operations) {
    batches.push(operations);
    return [[{ id: "created-item" }]];
  } } };
  t.after(() => delete globalThis.foundry);
  return batches;
}

test("one purchase stocks a pocket, decrements merchant stock and debits FFG in one batch", async t => {
  const batches = stubFoundry(t);
  const merchant = actor("shop", 0);
  const buyer = actor("buyer", 200);
  gear(merchant, "cable", 40, 3);
  await executeTrade(merchant, buyer, buy);
  assert.equal(batches.length, 1);
  const [delivery, stock, credits] = batches[0];
  assert.equal(delivery.parent, buyer);
  assert.equal(delivery.data[0].system.quantity.value, 1);
  assert.equal(delivery.data[0].flags[moduleId].inventory.placement.surface, "pocket-1");
  assert.equal(stock.parent, merchant);
  assert.deepEqual(stock.updates, [{ _id: "cable", "system.quantity.value": 2 }]);
  assert.deepEqual(credits.updates, [{ _id: buyer.id, [creditsPath]: 160, [receiptPath]: [buy.id] }]);
});

test("a full inventory, changed price, insufficient funds and a replay cause no writes", async t => {
  const batches = stubFoundry(t);
  const merchant = actor("shop", 0);
  const buyer = actor("buyer", 120);
  const cable = gear(merchant, "cable", 40, 1);
  for (const n of [1, 2, 3, 4]) gear(buyer, `item-${n}`, 0, 1, { placement: { surface: `pocket-${n}`, x: 0, y: 0 } });
  await assert.rejects(executeTrade(merchant, buyer, buy), /нет места/);
  await assert.rejects(executeTrade(merchant, buyer, { ...buy, price: 35 }), /Цена изменилась/);
  await assert.rejects(executeTrade(merchant, actor("poor", 39), buy), /Недостаточно кредитов/);
  // The committed receipt is checked even when the item or balance has since changed.
  await executeTrade(merchant, actor("buyer", 0, [buy.id]), buy);
  assert.equal(batches.length, 0);
  assert.equal(merchantSnapshot(merchant, buyer).credits, 120);
  assert.equal(cable.system.quantity.value, 1);
});

test("a sale moves the item to the merchant and credits half the native price", t => {
  stubFoundry(t);
  const merchant = actor("shop", 0);
  const buyer = actor("buyer", 120);
  gear(buyer, "cable", 41, 1, { placement: { surface: "pocket-1", x: 0, y: 0 } });
  const [delivery, removed, credits] = planTrade(merchant, buyer, { action: "sell", id: "sale-1", item: "cable", price: 20 });
  assert.equal(delivery.parent, merchant);
  assert.equal(delivery.data[0].flags[moduleId].inventory.placement, null);
  assert.deepEqual(removed.ids, ["cable"]);
  assert.equal(credits.updates[0][creditsPath], 140);
});

test("an unlinked buyer's wallet update addresses the token delta rather than the base actor", t => {
  stubFoundry(t);
  const merchant = actor("shop", 0);
  gear(merchant, "cable", 40, 1);
  const buyer = actor("buyer", 200);
  buyer.isToken = true;
  buyer.token = { id: "token", parent: { id: "scene" } };
  const wallet = planTrade(merchant, buyer, buy).at(-1);
  assert.equal(wallet.documentName, "Token");
  assert.equal(wallet.parent, buyer.token.parent);
  assert.equal(wallet.updates[0][`delta.${creditsPath}`], 160);
});
