import assert from "node:assert/strict";
import test from "node:test";
import { merchantSnapshot } from "../modules/cyberpunk-ffg-armory/scripts/merchant.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { lootLayout } from "../modules/cyberpunk-ffg-armory/scripts/token-loot.mjs";
import { acceptCartChanges, cartTotals, reconcileCart } from "../modules/cyberpunk-ffg-armory/scripts/trade-cart.mjs";
import { cartUnits, compactTradeNumber, creditsLabel, tradeTileView, unitPriceLabel } from "../modules/cyberpunk-ffg-armory/scripts/trade-display.mjs";

function offerActor(type, itemId, price) {
  const actor = { type, uuid: `Actor.${itemId}`, system: { stats: { credits: { value: 250 } } }, getFlag() {} };
  actor.items = [{ id: itemId, actor, name: itemId, img: "icon.svg", type: "gear",
    system: { quantity: { value: 3 }, price: { value: price } }, getFlag() {} }];
  return actor;
}

test("the tile, sale hint and mixed receipt use the authoritative current rate and per-unit rounding", () => {
  const merchant = offerActor("rival", "Cable", 40), buyer = offerActor("character", "Filter", 40);
  const first = merchantSnapshot(merchant, buyer, { buyPercent: 125, sellPercent: 50 });
  const { stock: [buy], inventory: [sell] } = first;
  const stockTile = tradeTileView(lootLayout([buy], 8, 3).tiles[0], "buy");
  assert.equal(stockTile.priceBadge, "50");
  assert.equal(stockTile.countBadge, "3");
  assert.match(stockTile.tooltip, /Цена 50 кр\.\/шт\./);
  assert.equal(unitPriceLabel(sell.price, "sell"), "Выкуп 20 кр./шт.");
  const draft = new Map([["buy:Cable", { ...buy, side: "buy", item: "Cable", expected: 3, amount: 2 }],
    ["sell:Filter", { ...sell, side: "sell", item: "Filter", expected: 3, amount: 1 }]]);
  const sold = tradeTileView(lootLayout([{ ...draft.get("sell:Filter"), quantity: 1 }], 10, 3).tiles[0], "sell");
  assert.equal(sold.priceBadge, "20");
  assert.match(sold.tooltip, /Выкуп 20 кр\.\/шт\. · Позиция 20 кр\./);
  assert.deepEqual(cartTotals(draft.values()), { buy: 100, sell: 20, net: 80 });
  const updated = merchantSnapshot(merchant, buyer, { buyPercent: 150, sellPercent: 75 });
  assert.deepEqual(reconcileCart(draft, updated), { changed: true, removed: [] });
  assert.deepEqual(cartTotals(draft.values()), { buy: 100, sell: 20, net: 80 });
  acceptCartChanges(draft);
  assert.deepEqual(cartTotals(draft.values()), { buy: 120, sell: 30, net: 90 });
});

test("large badges stay short, exact totals and real unit count remain available, and masks keep badge anchors on active cells", () => {
  const price = 9_567_902;
  const tile = tradeTileView({ id: "long", name: "Long", price, amount: 2, quantity: 2,
    box: { w: 2, h: 2, mask: ["01", "10"] }, style: "--row:1;--column:1" }, "buy");
  assert.equal(tile.priceBadge, "19М");
  assert.equal(tile.countBadge, "2");
  assert.ok(tile.tooltip.includes(creditsLabel(price)));
  assert.ok(tile.tooltip.includes(creditsLabel(19_135_804)));
  assert.match(tile.style, /--cp-count-x:1;--cp-count-y:0;--cp-price-x:0;--cp-price-y:1/);
  assert.equal(compactTradeNumber(9999), "9999");
  assert.equal(cartUnits([{ amount: 3 }, { amount: 2 }]), "5");
});

test("ten-column cart trays append rows without truncating staged tiles", () => {
  const items = Array.from({ length: 31 }, (_, i) => ({ id: String(i), w: 1, h: 1, amount: 1 }));
  const { w, h, tiles } = lootLayout(items, 10, 3, { compact: true });
  assert.equal(w, 10);
  assert.equal(h, 4);
  assert.equal(tiles.length, 31);
  assert.deepEqual(tiles[30].box, { x: 0, y: 3, w: 1, h: 1, rotated: false });
});
