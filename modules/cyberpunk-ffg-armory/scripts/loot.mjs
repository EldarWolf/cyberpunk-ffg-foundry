import { destinationForPickup, moveItemNow, physical, snapshot, topLevelItems, writeInventory } from "./inventory.mjs";
import { executeTrade, merchantSnapshot } from "./merchant.mjs";
import { moduleId } from "./profiles.mjs";

const directoryKey = "lootDirectory";
const requestKey = "lootRequest";
const responseKey = "lootResponse";
const kinds = ["stash", "npc", "merchant"];
const tradeActions = ["shop", "buy", "sell"];
const tradeWrites = ["buy", "sell"];
const npcTypes = new Set(["rival", "nemesis", "minion"]);
const pending = new Map();

export function canBeLootSource(actor) {
  return npcTypes.has(actor?.type);
}

export function registerLootDirectory(onChange) {
  game.settings.register(moduleId, directoryKey, {
    name: "Источники добычи и торговцы", scope: "world", config: false, type: Object,
    default: { authorityId: null, sources: [] }, onChange,
  });
}

function directory() {
  return game.settings.get(moduleId, directoryKey);
}

export function availableSources() {
  return directory().sources;
}

function authority(preferred) {
  const previous = game.users.get(directory().authorityId);
  if (previous?.active && previous.isGM) return previous;
  return preferred?.isGM && preferred.active ? preferred : game.users.activeGM;
}

export function authorizeLoot(user, target, entry, source, trade = false) {
  if (!user || target?.type !== "character" || target.pack || !target.testUserPermission(user, "OWNER")) {
    throw new Error("У тебя нет прав на выбранного персонажа.");
  }
  const allowed = trade ? ["merchant"] : ["stash", "npc"];
  if (!entry || !allowed.includes(entry.kind) || entry.uuid !== source?.uuid || !canBeLootSource(source)) {
    throw new Error(trade ? "Ведущий ещё не открыл этого торговца или уже закрыл его."
      : "Ведущий ещё не открыл этот источник добычи или уже закрыл его.");
  }
}

function describeLoot(item) {
  const { w, h, backpack } = physical(item);
  return { id: item.id, name: item.name, img: item.img, w, h,
    quantity: item.system.quantity?.value ?? null, backpack: Boolean(backpack) };
}

async function setSource(user, uuid, kind) {
  if (!user.isGM || (kind !== null && !kinds.includes(kind))) throw new Error("Доступом к добыче управляет ведущий.");
  const source = await foundry.utils.fromUuid(uuid);
  if (!canBeLootSource(source) || source.pack || !source.isOwner) throw new Error("Выбери NPC в этом мире.");
  const sources = availableSources().filter(entry => entry.uuid !== uuid);
  if (kind) sources.push({ id: foundry.utils.randomID(), uuid, name: source.name, kind });
  await game.settings.set(moduleId, directoryKey, { authorityId: game.user.id, sources });
}

async function executeLootRequest(user, request) {
  return writeInventory(async () => {
    if (request.action === "manage") {
      await setSource(user, request.source, request.kind);
      return null;
    }
    const trade = tradeActions.includes(request.action);
    if (!trade && !["inspect", "take"].includes(request.action)) throw new Error("Неизвестное действие Armory.");
    const entry = availableSources().find(candidate => candidate.id === request.source);
    const target = await foundry.utils.fromUuid(request.target);
    const source = entry && await foundry.utils.fromUuid(entry.uuid);
    const currentEntry = availableSources().find(candidate => candidate.id === request.source);
    authorizeLoot(user, target, currentEntry, source, trade);
    if (trade) {
      if (tradeWrites.includes(request.action)) await executeTrade(source, target, request);
      return merchantSnapshot(source, target);
    }
    if (request.action === "take") {
      const item = topLevelItems(source).find(candidate => candidate.id === request.item);
      if (!item) throw new Error("Эту вещь уже забрали.");
      await moveItemNow(item, target, destinationForPickup(item, snapshot(target)));
    }
    return topLevelItems(source).map(describeLoot);
  });
}

function validRequest(request) {
  return request && ["manage", "inspect", "take", ...tradeActions].includes(request.action)
    && [request.id, request.source, request.authority].every(value => typeof value === "string" && value.length > 0 && value.length <= 160)
    && (request.action === "manage" || (typeof request.target === "string" && request.target.length <= 160))
    && (!["take", ...tradeWrites].includes(request.action) || (typeof request.item === "string" && request.item.length <= 32))
    && (!tradeWrites.includes(request.action) || (Number.isSafeInteger(request.price) && request.price >= 0));
}

export function registerLootRequests() {
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (message.getFlag(moduleId, requestKey)) html.classList.add("cp-loot-envelope");
  });
  Hooks.on("createChatMessage", (message, _options, userId) => {
    const request = message.getFlag(moduleId, requestKey);
    if (!game.user.isGM || !validRequest(request) || request.authority !== game.user.id) return;
    const user = game.users.get(userId);
    const { author, whisper } = message.toObject();
    if (!user?.active || author !== userId || whisper.length !== 1
      || whisper[0] !== game.user.id || authority(request.action === "manage" ? user : null)?.id !== game.user.id) return;
    // The creation hook supplies Foundry's requesting user, independently of the flag payload.
    void executeLootRequest(user, request).then(
      value => message.setFlag(moduleId, responseKey, { ok: true, value }),
      error => message.setFlag(moduleId, responseKey, { ok: false, error: error.message }),
    ).catch(error => console.error("Cyberpunk FFG Armory | Loot response failed", error));
  });
  Hooks.on("updateChatMessage", (message, _changes, _options, userId) => {
    const request = message.getFlag(moduleId, requestKey);
    const response = message.getFlag(moduleId, responseKey);
    const waiter = pending.get(request?.id);
    if (!response || !waiter || userId !== waiter.authority || !message.isAuthor) return;
    waiter.resolve(response);
  });
}

export async function requestLoot(action, fields) {
  const gm = authority(action === "manage" ? game.user : null);
  if (!gm) throw new Error("Нужен подключённый ведущий.");
  const request = { ...fields, action, id: foundry.utils.randomID(), authority: gm.id };
  if (gm.id === game.user.id) return executeLootRequest(game.user, request);
  let response = await relayLootRequest(gm, request);
  if (response.timedOut && tradeWrites.includes(action)) response = await relayLootRequest(gm, request);
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

async function relayLootRequest(gm, request) {
  let timer;
  let envelope;
  const reply = new Promise(resolve => {
    pending.set(request.id, { authority: gm.id, resolve });
    timer = setTimeout(() => resolve({ ok: false, timedOut: true,
      error: "Ведущий не ответил. Обнови окно и проверь инвентарь и баланс." }), 8000);
  });
  try {
    envelope = await ChatMessage.create({
      content: "Запрос Armory", whisper: [gm.id], flags: { [moduleId]: { [requestKey]: request } },
    });
    if (!envelope) throw new Error("Foundry отклонил запрос добычи.");
    return await reply;
  } finally {
    clearTimeout(timer);
    pending.delete(request.id);
    if (envelope?.isAuthor) void envelope.delete().catch(error => console.warn("Cyberpunk FFG Armory | Loot cleanup failed", error));
  }
}

export async function makeLootFixtures() {
  if (!game.user.isGM) return;
  const samples = [
    { name: "QA — Схрон", item: "QA — Полевой фильтр", image: "chest" },
    { name: "QA — Караульный", item: "QA — Пропуск караульного", image: "shield" },
  ];
  for (const { name, item, image } of samples) {
    if (game.actors.some(actor => actor.name === name)) continue;
    await Actor.create({ name, type: "rival", ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      img: `icons/svg/${image}.svg`, items: [{ name: item, type: "gear", img: `icons/svg/${image}.svg`, system: { quantity: { value: 1 } } }],
    });
  }
}
