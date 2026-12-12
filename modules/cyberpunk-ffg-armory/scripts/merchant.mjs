import { accessToSurface, containerData, descendants } from "./containers.mjs";
import { destinationForPickup, firstFit, itemTransferOperations, physical, physicalItem, preflightInventoryBatch,
  snapshot, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { gridArt } from "./inventory-art.mjs";
import { storageSurfaceId } from "./storage.mjs";
import { storageConfiguration } from "./storage.mjs";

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

function tradeItem(item, state, side, rates) {
  if (!physicalItem(item)) return null;
  if ((item._source?.flags ?? item.flags)?.["cm-core"]?.currency?.id === "credits") return null;
  const data = physical(item);
  const { w, h, mask, backpack, equippedSlot, worn } = data;
  const surface = state.bySurface.get(data.placement?.surface);
  if (surface && !accessToSurface(state, surface).allowed) return null;
  const quantity = nonnegativeInteger(item.system?.quantity?.value ?? 1);
  const basePrice = nonnegativeInteger(item.system?.price?.value);
  if (!quantity || basePrice === null || (containerData(data) && quantity !== 1)) return null;
  const buy = side === "buy";
  const price = (buy ? Math.ceil : Math.floor)(basePrice * (buy ? rates.buyPercent : rates.sellPercent) / 100);
  if (!Number.isSafeInteger(price)) return null;
  const contentsCount = containerData(data) ? descendants(state, item).length : 0;
  const stored = buy && data.placement?.surface === storageSurfaceId;
  const category = item.getFlag(moduleId, "ammo") ? "ammo" : item.getFlag(moduleId, "attachment") ? "attachment"
    : containerData(data) ? "container" : item.type;
  return { id: item.id, name: item.name, img: item.img, w, h, mask, backpack: Boolean(backpack), quantity,
    art: gridArt(item, data), placement: stored ? data.placement : null, category,
    type: item.type, price, contentsCount, equipped: Boolean(equippedSlot || worn || item.system?.equippable?.equipped) };
}

export function tradeEntries(merchant, buyer, side, config) {
  const actor = side === "buy" ? merchant : buyer;
  const state = snapshot(actor);
  const rates = storageConfiguration(config ?? merchant.getFlag?.(moduleId, "storage"));
  return Array.from(state.items.values()).flatMap(item => {
    const entry = tradeItem(item, state, side, rates);
    return entry ? [{ item, entry }] : [];
  });
}

export function merchantSnapshot(merchant, buyer, config) {
  return {
    credits: creditsOf(buyer),
    portrait: merchant.img,
    stock: tradeEntries(merchant, buyer, "buy", config).map(({ entry }) => entry),
    inventory: tradeEntries(merchant, buyer, "sell", config).map(({ entry }) => entry),
  };
}

export function walletUpdate(buyer, balance, receipts) {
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

export function planTrade(merchant, buyer, request, config) {
  const side = request.action;
  if (side !== "buy" && side !== "sell") throw new Error("Неизвестный тип сделки.");
  const receipts = buyer.getFlag(moduleId, receiptFlag) ?? [];
  if (receipts.includes(request.id)) return [];
  const trade = tradeEntries(merchant, buyer, side, config).find(({ entry }) => entry.id === request.item);
  if (!trade) throw new Error("Этот товар больше недоступен.");
  const { item, entry } = trade;
  if (entry.price !== request.price) throw new Error("Цена изменилась. Проверь торговое предложение и подтверди его заново.");
  if (entry.contentsCount) throw new Error("Сначала освободи контейнер.");
  if (side === "sell" && entry.equipped && request.confirmedEquipped !== true) {
    throw new Error("Подтверди продажу экипированной вещи.");
  }
  const credits = creditsOf(buyer);
  if (credits === null) throw new Error("Баланс кредитов FFG недоступен.");
  const buying = side === "buy";
  const balance = buying ? credits - entry.price : credits + entry.price;
  if (balance < 0) throw new Error(`Недостаточно кредитов. Нужно ${entry.price}, на балансе ${credits}.`);
  if (!Number.isSafeInteger(balance)) throw new Error("Новый баланс превышает допустимое значение.");
  const target = buying ? buyer : merchant;
  const destination = buying
    ? (entry.backpack ? { kind: "equip" } : destinationForPickup(item, snapshot(buyer)))
    : firstFit(item, snapshot(merchant), { storage: true }) ?? { kind: "loose" };
  return [
    ...itemTransferOperations(item, target, destination, { single: true }),
    walletUpdate(buyer, balance, [...receipts.slice(-63), request.id]),
  ];
}

// The authority calls this while holding the inventory write queue.
export async function executeTrade(merchant, buyer, request, config) {
  const operations = planTrade(merchant, buyer, request, config);
  if (!operations.length) return;
  const [delivery, debit] = operations;
  const source = debit.parent;
  const originals = (debit.ids ?? debit.updates.map(update => update._id)).map(id => source.items.get(id).toObject());
  const priorBalance = creditsOf(buyer);
  const priorReceipts = buyer.getFlag(moduleId, receiptFlag) ?? [];
  const expected = await preflightInventoryBatch(operations, "Foundry отклонил сделку до записи.");
  const result = await foundry.documents.modifyBatch(operations);
  if (expected.every((count, i) => result?.[i]?.length === count)) return;

  const missing = originals.filter(record => !source.items.has(record._id));
  if (missing.length) {
    await source.createEmbeddedDocuments("Item", missing, { keepId: true });
    if (missing.some(record => !source.items.has(record._id))) {
      throw new Error("Сделка прервалась. Копии предметов сохранены для восстановления ведущим.");
    }
  }
  const oldQuantities = originals.filter(record => source.items.get(record._id)?.system.quantity?.value !== record.system.quantity?.value);
  if (oldQuantities.length) {
    await source.updateEmbeddedDocuments("Item", oldQuantities.map(record =>
      ({ _id: record._id, "system.quantity.value": record.system.quantity.value })));
  }
  if (result?.[2]?.length) await foundry.documents.modifyBatch([walletUpdate(buyer, priorBalance, priorReceipts)]);
  const delivered = (result?.[0] ?? []).filter(item => item.actor?.uuid === delivery.parent.uuid && delivery.parent.items.has(item.id));
  if (delivered.length) await delivery.parent.deleteEmbeddedDocuments("Item", delivered.map(item => item.id), { cpInventoryTransfer: true });
  if (creditsOf(buyer) !== priorBalance || (buyer.getFlag(moduleId, receiptFlag) ?? []).includes(request.id)
    || delivered.some(item => delivery.parent.items.has(item.id))
    || originals.some(record => source.items.get(record._id)?.system.quantity?.value !== record.system.quantity?.value)) {
    throw new Error("Сделка прервалась. Ведущему нужно проверить баланс и предметы участников.");
  }
  throw new Error("Foundry отклонил сделку. Исходные предметы и баланс восстановлены.");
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
