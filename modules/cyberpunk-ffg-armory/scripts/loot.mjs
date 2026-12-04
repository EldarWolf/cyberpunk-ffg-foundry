import { canPlace, footprint, pockets } from "./grid.mjs";
import { moveItemNow, physical, physicalItem, snapshot, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";

const directoryKey = "lootDirectory";
const requestKey = "lootRequest";
const responseKey = "lootResponse";
const kinds = ["stash", "npc"];
const npcTypes = new Set(["rival", "nemesis", "minion"]);
const pending = new Map();

export function canBeLootSource(actor) {
  return npcTypes.has(actor?.type);
}

export function registerLootDirectory(onChange) {
  game.settings.register(moduleId, directoryKey, {
    name: "Источники добычи", scope: "world", config: false, type: Object,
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

export function destinationForLoot(item, state) {
  const data = physical(item);
  if (data.backpack) return { kind: "loose" };
  const surfaces = pockets.map(({ id }) => state.bySurface.get(id));
  if (state.equipped) surfaces.push(state.equipped);
  for (const surface of surfaces) {
    for (const rotated of data.w === data.h ? [false] : [false, true]) {
      const size = footprint(data, rotated);
      for (let y = 0; y + size.h <= surface.h; y++) {
        for (let x = 0; x + size.w <= surface.w; x++) {
          if (canPlace(surface, surface.occupants, { x, y, ...size })) {
            return { kind: "grid", surface: surface.id, x, y, rotated };
          }
        }
      }
    }
  }
  throw new Error("В карманах и надетом рюкзаке нет места для этой вещи.");
}

export function lootItems(source) {
  const inventory = snapshot(source);
  const carried = inventory.backpacks.flatMap(bag => bag.occupants.map(entry => entry.id));
  return Array.from(source.items).filter(item => physicalItem(item) && !carried.includes(item.id));
}

export function authorizeLoot(user, target, entry, source) {
  if (!user || target?.type !== "character" || target.pack || !target.testUserPermission(user, "OWNER")) {
    throw new Error("У тебя нет прав на персонажа, который забирает добычу.");
  }
  if (!entry || !kinds.includes(entry.kind) || entry.uuid !== source?.uuid || !canBeLootSource(source)) {
    throw new Error("Ведущий ещё не открыл этот источник добычи или уже закрыл его.");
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
  if (!canBeLootSource(source) || source.pack || !source.isOwner) throw new Error("Выбери NPC или схрон в этом мире.");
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
    if (!["inspect", "take"].includes(request.action)) throw new Error("Неизвестное действие с добычей.");
    const entry = availableSources().find(candidate => candidate.id === request.source);
    const target = await foundry.utils.fromUuid(request.target);
    const source = entry && await foundry.utils.fromUuid(entry.uuid);
    const currentEntry = availableSources().find(candidate => candidate.id === request.source);
    authorizeLoot(user, target, currentEntry, source);
    if (request.action === "take") {
      const item = lootItems(source).find(candidate => candidate.id === request.item);
      if (!item) throw new Error("Эту вещь уже забрали.");
      await moveItemNow(item, target, destinationForLoot(item, snapshot(target)));
    }
    return lootItems(source).map(describeLoot);
  });
}

function validRequest(request) {
  return request && [request.id, request.source, request.authority].every(value => typeof value === "string" && value.length > 0 && value.length <= 160)
    && (request.action === "manage" || (typeof request.target === "string" && request.target.length <= 160))
    && (request.action !== "take" || (typeof request.item === "string" && request.item.length <= 32));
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
  if (!gm) throw new Error("Для добычи нужен подключённый ведущий.");
  const request = { ...fields, action, id: foundry.utils.randomID(), authority: gm.id };
  if (gm.id === game.user.id) return executeLootRequest(game.user, request);

  let timer;
  let envelope;
  const reply = new Promise(resolve => {
    pending.set(request.id, { authority: gm.id, resolve });
    timer = setTimeout(() => resolve({ ok: false, error: "Ведущий не ответил. Обнови список добычи и проверь инвентарь." }), 8000);
  });
  try {
    envelope = await ChatMessage.create({
      content: "Запрос Armory", whisper: [gm.id], flags: { [moduleId]: { [requestKey]: request } },
    });
    if (!envelope) throw new Error("Foundry отклонил запрос добычи.");
    const response = await reply;
    if (!response.ok) throw new Error(response.error);
    return response.value;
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
