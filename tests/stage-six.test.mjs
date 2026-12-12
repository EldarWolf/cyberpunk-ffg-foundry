import assert from "node:assert/strict";
import test from "node:test";
import { pockets } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { creditsPath, executeTrade, merchantSnapshot, planTrade } from "../modules/cyberpunk-ffg-armory/scripts/merchant.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const receiptPath = `flags.${moduleId}.tradeReceipts`;
const buy = { action: "buy", id: "purchase-1", item: "cable", price: 40 };

function actor(id, credits, receipts = []) {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  return { id, uuid: `Actor.${id}`, isOwner: true, items,
    system: { stats: { credits: { value: credits } } },
    getFlag: (_module, key) => key === "tradeReceipts" ? receipts : undefined,
  };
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
    return operations.map(operation => (operation.data ?? operation.updates ?? operation.ids)
      .map(() => ({ id: "changed-document" })));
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
  assert.equal(batches.length, 2);
  assert.ok(batches[0].every(operation => operation.dryRun));
  const [delivery, stock, credits] = batches[1];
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
  for (const { id } of pockets) gear(buyer, id, 0, 1, { placement: { surface: id, x: 0, y: 0 } });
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

test("merchant rates round each side and a non-empty container stays outside the deal", t => {
  stubFoundry(t);
  const merchant = actor("shop", 0);
  const buyer = actor("buyer", 200);
  const storage = { w: 6, h: 4, buyPercent: 150, sellPercent: 25 };
  merchant.getFlag = (_module, key) => key === "storage" ? storage : undefined;
  gear(merchant, "cable", 41, 4);
  const legacyCredits = gear(merchant, "legacy-credits", 1, 10);
  legacyCredits._source = { flags: { "cm-core": { currency: { id: "credits", templateUuid: null } } } };
  gear(merchant, "case", 50, 1, { backpack: { id: "inside", w: 2, h: 2 } });
  gear(merchant, "content", 60, 1, { placement: { surface: "inside", x: 0, y: 0 } });
  const vest = gear(buyer, "vest", 91, 1, { equippedSlot: "armour" });
  assert.equal(merchantSnapshot(merchant, buyer).stock.find(item => item.id === "cable").price, 62);
  assert.ok(!merchantSnapshot(merchant, buyer).stock.some(item => item.id === legacyCredits.id));
  assert.equal(merchantSnapshot(merchant, buyer).inventory[0].price, 22);
  assert.throws(() => planTrade(merchant, buyer, { ...buy, item: "case", price: 75 }), /освободи контейнер/);
  const sale = { id: "sale", item: vest.id, action: "sell", price: 22 };
  assert.throws(() => planTrade(merchant, buyer, sale), /Подтверди продажу/);
  const [delivery] = planTrade(merchant, buyer, { ...sale, confirmedEquipped: true });
  assert.equal(delivery.data[0].flags[moduleId].inventory.placement.surface, "storage");
});

test("a native operation veto aborts before any purchase writes", async t => {
  const batches = stubFoundry(t);
  const merchant = actor("shop", 0);
  const buyer = actor("buyer", 200);
  gear(merchant, "cable", 40, 3);
  globalThis.foundry.documents.modifyBatch = async operations => {
    batches.push(operations);
    operations[1].updates.length = 0;
  };
  await assert.rejects(executeTrade(merchant, buyer, buy), /до записи/);
  assert.equal(batches.length, 1);
  assert.equal(buyer.system.stats.credits.value, 200);
  assert.equal(merchant.items.get("cable").system.quantity.value, 3);
  assert.equal(buyer.items.size, 0);
});

test("an incomplete native deal restores the debited wallet, receipt and delivered item", async t => {
  stubFoundry(t);
  const merchant = actor("shop", 0);
  const buyer = actor("buyer", 200);
  gear(merchant, "cable", 40, 3);
  let receipts = [];
  buyer.getFlag = (_module, key) => key === "tradeReceipts" ? receipts : undefined;
  buyer.deleteEmbeddedDocuments = async (_type, ids) => ids.forEach(id => buyer.items.delete(id));
  globalThis.foundry.documents.modifyBatch = async operations => {
    if (operations.every(operation => operation.dryRun)) return;
    const credits = operations.at(-1).updates[0];
    buyer.system.stats.credits.value = credits[creditsPath];
    receipts = credits[receiptPath];
    if (operations.length === 1) return [[buyer]];
    const delivered = gear(buyer, "duplicate", 40, 1);
    return [[delivered], [], [buyer]];
  };
  await assert.rejects(executeTrade(merchant, buyer, buy), /восстановлены/);
  assert.equal(merchant.items.get("cable").system.quantity.value, 3);
  assert.equal(buyer.items.size, 0);
  assert.equal(buyer.system.stats.credits.value, 200);
  assert.deepEqual(receipts, []);
});
