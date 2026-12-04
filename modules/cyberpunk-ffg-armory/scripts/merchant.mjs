import { destinationForPickup, itemTransferOperations, physical, physicalItem, snapshot, topLevelItems, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";

export const creditsPath = "system.stats.credits.value";
const receiptFlag = "tradeReceipts";
const receiptPath = `flags.${moduleId}.${receiptFlag}`;

function nonnegativeInteger(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value.trim()))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function creditsOf(actor) {
  return nonnegativeInteger(actor.system?.stats?.credits?.value);
}

function tradeItem(item, side) {
  if (!physicalItem(item)) return null;
  const { w, h, backpack } = physical(item);
  const quantity = nonnegativeInteger(item.system?.quantity?.value ?? 1);
  const basePrice = nonnegativeInteger(item.system?.price?.value);
  if (!quantity || basePrice === null || (backpack && quantity !== 1)) return null;
  return { id: item.id, name: item.name, img: item.img, w, h, backpack: Boolean(backpack), quantity,
    price: side === "buy" ? basePrice : Math.floor(basePrice / 2) };
}

function tradeEntries(merchant, buyer, side) {
  const items = side === "buy" ? topLevelItems(merchant) : Array.from(buyer.items);
  return items.flatMap(item => {
    const entry = tradeItem(item, side);
    return entry ? [{ item, entry }] : [];
  });
}

export function merchantSnapshot(merchant, buyer) {
  return {
    credits: creditsOf(buyer),
    stock: tradeEntries(merchant, buyer, "buy").map(({ entry }) => entry),
    inventory: tradeEntries(merchant, buyer, "sell").map(({ entry }) => entry),
  };
}

function walletUpdate(buyer, balance, receipts) {
  if (buyer.isToken) {
    const token = buyer.token;
    return { action: "update", documentName: "Token", parent: token.parent, updates: [{
      _id: token.id, [`delta.${creditsPath}`]: balance, [`delta.${receiptPath}`]: receipts,
    }] };
  }
  return { action: "update", documentName: "Actor", updates: [{
    _id: buyer.id, [creditsPath]: balance, [receiptPath]: receipts,
  }] };
}

export function planTrade(merchant, buyer, request) {
  const side = request.action;
  const receipts = buyer.getFlag(moduleId, receiptFlag) ?? [];
  if (receipts.includes(request.id)) return [];
  const trade = tradeEntries(merchant, buyer, side).find(({ entry }) => entry.id === request.item);
  if (!trade) throw new Error("Этот товар больше недоступен.");
  const { item, entry } = trade;
  if (entry.price !== request.price) throw new Error("Цена изменилась. Проверь торговое предложение и подтверди его заново.");
  const credits = creditsOf(buyer);
  if (credits === null) throw new Error("Баланс кредитов FFG недоступен.");
  const buying = side === "buy";
  const balance = buying ? credits - entry.price : credits + entry.price;
  if (balance < 0) throw new Error(`Недостаточно кредитов. Нужно ${entry.price}, на балансе ${credits}.`);
  if (!Number.isSafeInteger(balance)) throw new Error("Новый баланс превышает допустимое значение.");
  const target = buying ? buyer : merchant;
  const destination = buying
    ? (entry.backpack ? { kind: "equip" } : destinationForPickup(item, snapshot(buyer)))
    : { kind: "loose" };
  return [
    ...itemTransferOperations(item, target, destination, { single: true }),
    walletUpdate(buyer, balance, [...receipts.slice(-63), request.id]),
  ];
}

// The authority calls this while holding the inventory write queue.
export async function executeTrade(merchant, buyer, request) {
  const operations = planTrade(merchant, buyer, request);
  if (!operations.length) return;
  const result = await foundry.documents.modifyBatch(operations);
  if (!result?.[0]?.[0]) throw new Error("Foundry отклонил сделку.");
}

export function makeMerchantFixture() {
  return writeInventory(async () => {
    if (!game.user.isGM || game.actors.some(actor => actor.name === "QA — Торговец")) return;
    await Actor.create({ name: "QA — Торговец", type: "rival", ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      img: "icons/svg/coins.svg", items: [{ name: "QA — Силовой кабель", type: "gear", img: "icons/svg/lightning.svg",
        system: { price: { value: 40 }, quantity: { value: 3 } } }],
    });
  });
}
