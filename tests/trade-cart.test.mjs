import assert from "node:assert/strict";
import test from "node:test";
import { pockets } from "../modules/cyberpunk-ffg-armory/scripts/grid.mjs";
import { creditsPath } from "../modules/cyberpunk-ffg-armory/scripts/merchant.mjs";
import { dropAmount } from "../modules/cyberpunk-ffg-armory/scripts/merchant-window.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { lootLayout } from "../modules/cyberpunk-ffg-armory/scripts/token-loot.mjs";
import { cartTotals, executeCart, planCart, validCart } from "../modules/cyberpunk-ffg-armory/scripts/trade-cart.mjs";

const receiptPath = `flags.${moduleId}.tradeReceipts`;
const rates = { buyPercent: 125, sellPercent: 50, w: 4, h: 3 };
const place = surface => ({ surface, x: 0, y: 0, rotated: false });
const request = lines => ({ id: "Deal", lines });
const buy = (item, expected, amount, price = 50) => ({ side: "buy", item, amount, expected, price });
const sell = (item, expected, amount, price = 20) => ({ side: "sell", item, amount, expected, price });

function saveItem(owner, record) {
  const item = { ...structuredClone(record), id: record._id, actor: owner, isOwner: true,
    getFlag(scope, key) { return this.flags?.[scope]?.[key]; },
    toObject() {
      const { id, name, img, system, flags, type } = this;
      return structuredClone({ _id: id, name, img, system, flags, type });
    },
  };
  owner.items.set(item.id, item);
  return item;
}

function owner(id, credits, type = "character") {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  return { id, uuid: `Actor.${id}`, type, isOwner: true, items, receipts: [], system: { stats: { credits: { value: credits } } },
    getFlag(_scope, key) { return key === "tradeReceipts" ? this.receipts : type === "rival" ? rates : undefined; },
    async createEmbeddedDocuments(_type, records) { return records.map(record => saveItem(this, record)); },
    async updateEmbeddedDocuments(_type, updates) {
      for (const update of updates) this.items.get(update._id).system.quantity.value = update["system.quantity.value"];
      return updates;
    },
    async deleteEmbeddedDocuments(_type, ids) { return ids.map(id => this.items.delete(id)); },
  };
}

function gear(actor, id, quantity, price, inventory = {}) {
  return saveItem(actor, { _id: id, name: id, img: "icon.svg", type: "gear",
    system: { price: { value: price }, quantity: { value: quantity } },
    flags: { [moduleId]: { inventory } },
  });
}

function foundryBatch(t, buyer, allow = () => true) {
  let next = 0;
  const writes = [];
  globalThis.foundry = { utils: { randomID: () => `Created${++next}`, setProperty(object, path, value) {
    assert.equal(path, `flags.${moduleId}.inventory`);
    object.flags[moduleId].inventory = value;
  } }, documents: { async modifyBatch(operations) {
    if (operations.every(operation => operation.dryRun)) return [];
    writes.push(operations);
    return Promise.all(operations.map((operation, i) => {
      if (!allow(operation, i, writes.length)) return [];
      const { action, parent, data, updates, ids } = operation;
      if (action === "create") return parent.createEmbeddedDocuments("Item", data);
      if (action === "delete") return parent.deleteEmbeddedDocuments("Item", ids);
      if (parent) return parent.updateEmbeddedDocuments("Item", updates);
      buyer.system.stats.credits.value = updates[0][creditsPath];
      buyer.receipts = updates[0][receiptPath];
      return [buyer];
    }));
  } } };
  t.after(() => delete globalThis.foundry);
  return writes;
}

test("cart uses the final inventory, charges rounded net price once and replays without a second write", async t => {
  const buyer = owner("buyer", 150);
  const merchant = owner("shop", 0, "rival");
  gear(merchant, "Cable", 3, 40, { placement: place("storage") });
  gear(buyer, "Lens", 3, 41, { placement: place("pocket-1") });
  for (const n of [2, 3, 4]) gear(buyer, `Filled${n}`, 1, 0, { placement: place(`pocket-${n}`) });
  const writes = foundryBatch(t, buyer);
  const deal = request([buy("Cable", 3, 2), sell("Lens", 3, 3)]);
  await executeCart(merchant, buyer, deal, rates);
  await executeCart(merchant, buyer, deal, rates);
  assert.equal(writes.length, 1);
  assert.equal(buyer.system.stats.credits.value, 110);
  assert.deepEqual(buyer.receipts, ["Deal"]);
  assert.equal(merchant.items.get("Cable").system.quantity.value, 1);
  assert.equal(buyer.items.has("Lens"), false);
  const cable = [...buyer.items].find(item => item.name === "Cable");
  assert.equal(cable.system.quantity.value, 2);
  assert.equal(cable.getFlag(moduleId, "inventory").placement.surface, "pocket-1");
  assert.equal([...merchant.items].find(item => item.name === "Lens").system.quantity.value, 3);
});

test("an unsold remainder reserves its cell, and rejected cart plans never write", async t => {
  const buyer = owner("buyer", 100);
  const merchant = owner("shop", 0, "rival");
  gear(merchant, "Cable", 3, 40);
  gear(merchant, "Other", 1, 40);
  gear(buyer, "Lens", 3, 41, { placement: place("pocket-1") });
  for (const { id } of pockets.slice(1)) gear(buyer, id, 1, 0, { placement: place(id) });
  const writes = foundryBatch(t, buyer);
  await assert.rejects(executeCart(merchant, buyer, request([buy("Cable", 3, 1), sell("Lens", 3, 2)]), rates), /нет места/);
  await assert.rejects(executeCart(merchant, buyer, request([buy("Cable", 3, 1), buy("Other", 1, 1), sell("Lens", 3, 3)]), rates), /нет места/);
  await assert.rejects(executeCart(merchant, buyer, request([buy("Cable", 3, 3), sell("Lens", 3, 1)]), rates), /Недостаточно/);
  await assert.rejects(executeCart(merchant, buyer, request([buy("Cable", 2, 1)]), rates), /Остаток изменился/);
  await assert.rejects(executeCart(merchant, buyer, request([buy("Cable", 3, 1, 49)]), rates), /Цена изменилась/);
  assert.equal(writes.length, 0);
  assert.equal(buyer.items.get("Lens").system.quantity.value, 3);
});

test("an incomplete native cart restores both sides and the balance and removes created copies", async t => {
  const buyer = owner("buyer", 150);
  const merchant = owner("shop", 0, "rival");
  gear(merchant, "Cable", 3, 40);
  gear(buyer, "Lens", 3, 41, { placement: place("pocket-1") });
  const writes = foundryBatch(t, buyer, (operation, i, batch) => batch !== 1 || i !== 2);
  await assert.rejects(executeCart(merchant, buyer, request([buy("Cable", 3, 2), sell("Lens", 3, 3)]), rates), /восстановлены/);
  assert.equal(writes.length, 2);
  assert.equal(buyer.system.stats.credits.value, 150);
  assert.deepEqual(buyer.receipts, []);
  assert.deepEqual([...buyer.items.keys()], ["Lens"]);
  assert.deepEqual([...merchant.items.keys()], ["Cable"]);
  assert.equal(merchant.items.get("Cable").system.quantity.value, 3);
});

test("cart transport rejects duplicate or malformed lines and supports a net payout", t => {
  const buyer = owner("buyer", 0);
  const merchant = owner("shop", 0, "rival");
  gear(buyer, "Lens", 3, 41);
  foundryBatch(t, buyer);
  const payout = sell("Lens", 3, 2);
  assert.deepEqual(cartTotals([payout]), { buy: 0, sell: 40, net: -40 });
  assert.equal(planCart(merchant, buyer, request([payout]), rates).operations.at(-1).updates[0][creditsPath], 40);
  assert.equal(validCart([payout, payout]), false);
  assert.equal(validCart([{ ...payout, amount: 4 }]), false);
  assert.equal(validCart([{ ...payout, price: -1 }]), false);
  assert.equal(validCart([{ ...payout, side: "other" }]), false);
  assert.deepEqual([dropAmount(0), dropAmount(1), dropAmount(3), dropAmount(3, true)], [0, 1, null, 3]);
});

test("an eight-column visual stash preserves its actual four-column placement and moves display tiles only", () => {
  const incoming = [{ id: "valid", w: 2, h: 1, placement: { ...place("storage"), x: 2 } },
    { id: "invalid", w: 2, h: 1, placement: { ...place("storage"), x: 4 } },
    { id: "loose", w: 3, h: 1 }];
  const baseline = structuredClone(incoming);
  const { w, tiles } = lootLayout(incoming, 4, 3, { minWidth: 8 });
  assert.equal(w, 8);
  assert.deepEqual(tiles.map(tile => [tile.box.x, tile.box.y, tile.overflow]), [[2, 0, false], [0, 3, true], [2, 3, true]]);
  assert.deepEqual(incoming, baseline);
});
