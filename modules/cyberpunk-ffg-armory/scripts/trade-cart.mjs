import { destinationForPickup, firstFit, itemTransferOperations, preflightInventoryBatch, snapshot } from "./inventory.mjs";
import { creditsOf, tradeEntries, walletUpdate } from "./merchant.mjs";
import { moduleId } from "./profiles.mjs";

export const tradeSides = ["buy", "sell"];
export const lineKey = (side, id) => `${side}:${id}`;

export function reconcileCart(cart, data) {
  const current = new Map(tradeSides.flatMap(side => (side === "buy" ? data.stock : data.inventory)
    .map(offer => [lineKey(side, offer.id), offer])));
  const removed = [];
  let changed = false;
  for (const [key, line] of cart) {
    const offer = current.get(key);
    if (!offer || offer.contentsCount) {
      cart.delete(key);
      removed.push(line.name);
      changed = true;
      continue;
    }
    const needsReview = line.expected !== offer.quantity || line.price !== offer.price || Boolean(line.equipped) !== Boolean(offer.equipped);
    if (!needsReview && !line.review) continue;
    const review = needsReview ? { available: offer.quantity, price: offer.price, amount: Math.min(line.amount, offer.quantity),
      equipped: Boolean(offer.equipped) } : null;
    if (JSON.stringify(review) === JSON.stringify(line.review)) continue;
    cart.set(key, { ...line, review });
    changed = true;
  }
  return { removed, changed };
}

export function acceptCartChanges(cart) {
  for (const [key, line] of cart) {
    if (!line.review) continue;
    const { available, price, amount, equipped } = line.review;
    cart.set(key, { ...line, expected: available, price, amount, equipped, review: null });
  }
}

export function validCart(lines) {
  return Array.isArray(lines) && lines.length > 0 && lines.length <= 80 && lines.every(line => line
    && tradeSides.includes(line.side) && typeof line.item === "string" && /^[a-zA-Z0-9]{1,32}$/.test(line.item)
    && Number.isSafeInteger(line.price) && line.price >= 0
    && Number.isSafeInteger(line.expected) && line.expected > 0
    && Number.isSafeInteger(line.amount) && line.amount > 0 && line.amount <= line.expected)
    && new Set(lines.map(({ side, item }) => `${side}:${item}`)).size === lines.length;
}

export function cartTotals(lines) {
  const amounts = { buy: 0, sell: 0 };
  for (const line of lines) {
    const { side } = line;
    amounts[side] += tradeLineTotal(line);
    if (!Number.isSafeInteger(amounts[side])) throw new Error("Сумма сделки превышает допустимое значение.");
  }
  return { ...amounts, net: amounts.buy - amounts.sell };
}

export function tradeLineTotal({ price, amount }) {
  const total = price * amount;
  if (!Number.isSafeInteger(total)) throw new Error("Сумма сделки превышает допустимое значение.");
  return total;
}

export function planCart(merchant, buyer, request, config) {
  const receipts = buyer.getFlag(moduleId, "tradeReceipts") ?? [];
  if (receipts.includes(request.id)) return null;
  if (!validCart(request.lines)) throw new Error("Проверь состав сделки.");
  const priorBalance = creditsOf(buyer);
  if (priorBalance === null) throw new Error("Баланс кредитов FFG недоступен.");

  const { net } = cartTotals(request.lines);
  const balance = priorBalance - net;
  if (!Number.isSafeInteger(balance)) throw new Error("Новый баланс превышает допустимое значение.");
  if (balance < 0) throw new Error(`Недостаточно кредитов. Нужно ${net}, на балансе ${priorBalance}.`);

  const quotes = new Map(tradeSides.map(side => [side, new Map(tradeEntries(merchant, buyer, side, config)
    .map(quote => [quote.entry.id, quote]))]));
  const lines = request.lines.map(line => {
    const quote = quotes.get(line.side).get(line.item);
    if (!quote || quote.entry.quantity !== line.expected) throw new Error("Остаток изменился. Проверь корзину и собери предложение заново.");
    const { entry, item } = quote;
    if (entry.price !== line.price) throw new Error("Цена изменилась. Проверь корзину и собери предложение заново.");
    if (entry.contentsCount) throw new Error("Сначала освободи контейнер.");
    if (line.side === "sell" && entry.equipped && line.confirmedEquipped !== true) {
      throw new Error("Подтверди продажу экипированной вещи.");
    }
    return { ...line, item, entry };
  });
  const plans = new Map([merchant, buyer].map(actor => [actor, { actor, omitted: [], incoming: [], originals: [] }]));
  for (const { item, amount, entry } of lines) {
    const plan = plans.get(item.actor);
    if (amount === entry.quantity) plan.omitted.push(item.id);
    plan.originals.push(item.toObject());
  }

  const operations = [];
  for (const { side, item, amount, entry } of lines) {
    const buying = side === "buy";
    const target = buying ? buyer : merchant;
    const plan = plans.get(target);
    const targetState = snapshot(target, plan);
    const destination = buying
      ? (entry.backpack ? { kind: "equip" } : destinationForPickup(item, targetState))
      : firstFit(item, targetState, { storage: true }) ?? { kind: "loose" };
    const [create, debit] = itemTransferOperations(item, target, destination, { amount, targetState });
    for (const record of create.data) {
      record._id = foundry.utils.randomID();
      plan.incoming.push({ ...record, id: record._id, actor: target,
        getFlag: (scope, key) => record.flags?.[scope]?.[key] });
    }
    operations.push({ ...create, keepId: true }, debit);
  }
  operations.push(walletUpdate(buyer, balance, [...receipts.slice(-63), request.id]));
  return { operations, plans, priorBalance, receipts };
}

// Request validation, planning and execution all run inside the authority's inventory write queue.
export async function executeCart(merchant, buyer, request, config) {
  const plan = planCart(merchant, buyer, request, config);
  if (!plan) return;
  const { operations, plans, priorBalance, receipts } = plan;
  const expected = await preflightInventoryBatch(operations, "Foundry отклонил сделку до записи.");
  try {
    const result = await foundry.documents.modifyBatch(operations);
    if (expected.every((count, i) => result?.[i]?.length === count)) return;
  } catch (error) {
    console.warn("Cyberpunk FFG Armory | Native trade batch failed", error);
  }

  try {
    for (const { actor, originals } of plans.values()) {
      const missing = originals.filter(record => !actor.items.has(record._id));
      if (missing.length) await actor.createEmbeddedDocuments("Item", missing, { keepId: true });
      if (missing.some(record => !actor.items.has(record._id))) throw new Error("Предмет источника не восстановлен.");
      const quantities = originals.filter(record => actor.items.get(record._id)?.system.quantity?.value !== record.system.quantity?.value);
      if (quantities.length) await actor.updateEmbeddedDocuments("Item", quantities.map(record => ({
        _id: record._id, "system.quantity.value": record.system.quantity.value,
      })));
    }
    await foundry.documents.modifyBatch([walletUpdate(buyer, priorBalance, receipts)]);
    for (const { actor, incoming } of plans.values()) {
      const delivered = incoming.filter(record => actor.items.has(record.id)).map(record => record.id);
      if (delivered.length) await actor.deleteEmbeddedDocuments("Item", delivered, { cpInventoryTransfer: true });
    }
    if (creditsOf(buyer) !== priorBalance || (buyer.getFlag(moduleId, "tradeReceipts") ?? []).includes(request.id)
      || [...plans.values()].some(({ actor, incoming, originals }) => incoming.some(item => actor.items.has(item.id))
        || originals.some(record => actor.items.get(record._id)?.system.quantity?.value !== record.system.quantity?.value
          || !actor.items.has(record._id)))) throw new Error("Не все документы восстановлены.");
  } catch (error) {
    console.error("Cyberpunk FFG Armory | Could not restore trade batch", error);
    throw new Error("Сделка прервалась. Ведущему нужно проверить предметы и баланс участников.");
  }
  throw new Error("Foundry отклонил сделку. Исходные предметы и баланс восстановлены.");
}
