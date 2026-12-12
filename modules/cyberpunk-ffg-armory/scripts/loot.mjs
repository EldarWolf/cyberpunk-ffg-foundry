import { accessToSurface, containerData } from "./containers.mjs";
import { gridSpritePath } from "./grid.mjs";
import { gridArt } from "./inventory-art.mjs";
import { destinationForPickup, firstFit, moveItemNow, physical, physicalItem, preflightInventoryBatch,
  snapshot, topLevelItems, writeInventory } from "./inventory.mjs";
import { executeTrade, merchantSnapshot } from "./merchant.mjs";
import { executeCart, validCart } from "./trade-cart.mjs";
import { moduleId } from "./profiles.mjs";
import { ensureGround, groundForScene, setStorage, storageConfiguration, storageSurfaceId } from "./storage.mjs";
import { relayStorageChanges, storageItemsChanged, storageNotice } from "./storage-updates.mjs";
import { planMerge, planSplit, stackOf } from "./stacks.mjs";

const directoryKey = "lootDirectory";
const requestKey = "lootRequest";
const responseKey = "lootResponse";
const kinds = ["stash", "npc", "merchant"];
const lootActions = ["inspect", "take", "put", "arrange", "pack", "split", "merge"];
const tradeActions = ["shop", "buy", "sell", "cart"];
const tradeWrites = ["buy", "sell", "cart"];
const individualTrades = ["buy", "sell"];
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

function canUseGround(user, target) {
  const assigned = user.character;
  return user.isGM || Boolean(assigned && (!target || target.uuid === assigned.uuid
    || target.isToken && target.token.actorId === assigned.id));
}

export function visibleLootSources(target) {
  const user = game.user;
  const sources = availableSources().flatMap(entry => {
    if (!entry.tokenUuid) return [entry];
    if (user.viewedScene !== entry.sceneId) return [];
    const token = foundry.utils.fromUuidSync(entry.tokenUuid);
    if (!token || (!user.isGM && (token.hidden || token.object?.isVisible === false))) return [];
    return [{ ...entry, name: token.name }];
  });
  if (user.viewedScene && canUseGround(user, target)) {
    sources.push({ id: `ground:${user.viewedScene}`, kind: "ground", name: "На земле", w: 32, h: 32 });
  }
  return sources;
}

function authority(preferred) {
  const previous = game.users.get(directory().authorityId);
  if (previous?.active && previous.isGM) return previous;
  return preferred?.isGM && preferred.active ? preferred : game.users.activeGM;
}

export function lootAuthorityAvailable() {
  return Boolean(authority());
}

class StorageScenePendingError extends Error {
  constructor() {
    super("ГМ ещё не получил данные о твоей сцене.");
  }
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

function distanceBetween(a, b, size) {
  const gap = (axis, dimension) =>
    Math.max(0, b[axis] - a[axis] - a[dimension] * size, a[axis] - b[axis] - b[dimension] * size);
  return Math.max(gap("x", "width"), gap("y", "height")) / size;
}

export function authorizeStorageAccess(user, target, entry, token, config) {
  if (user.isGM) return;
  if (config.locked) throw new Error("Источник заперт ведущим.");
  if (!entry.tokenUuid) return;
  const scene = token?.parent;
  if (!scene || token.uuid !== entry.tokenUuid || token.hidden) {
    throw new Error("Этот источник недоступен на текущей сцене.");
  }
  if (user.viewedScene == null) throw new StorageScenePendingError();
  if (scene.id !== user.viewedScene) throw new Error("Этот источник недоступен на текущей сцене.");
  if (config.rangeMode === "unlimited") return;
  const range = config.rangeMode === "adjacent" ? 0 : config.range;
  const gridSize = scene.grid.size;
  const closeEnough = gridSize > 0 && scene.tokens.some(candidate => candidate.actor?.uuid === target.uuid
    && !candidate.hidden && candidate.actor.testUserPermission(user, "OWNER")
    && distanceBetween(candidate, token, gridSize) <= range);
  if (!closeEnough) throw new Error("Подойди к источнику жетоном выбранного персонажа.");
}

function describeLoot(item, data) {
  const { w, h, mask, backpack } = data;
  const gridSprite = gridSpritePath(data);
  return { id: item.id, name: item.name, img: item.img, w, h, ...(mask ? { mask } : {}), ...(gridSprite ? { gridSprite } : {}),
    type: item.type, quantity: item.system.quantity?.value ?? null, backpack: Boolean(backpack), art: gridArt(item, data),
    container: Boolean(containerData(data)), stack: stackOf(item), placement: data.placement ? { surface: data.placement.surface,
      x: data.placement.x, y: data.placement.y, rotated: Boolean(data.placement.rotated) } : null,
  };
}

function storageItems(actor) {
  if (!actor) return [];
  const state = snapshot(actor);
  return Array.from(state.items.values()).filter(item => {
    const surface = state.bySurface.get(state.physical.get(item.id).placement?.surface);
    return !surface || accessToSurface(state, surface).allowed;
  }).map(item => describeLoot(item, state.physical.get(item.id)));
}

function storageDestination(item, actor, destination) {
  if (destination) {
    if (destination.surface !== storageSurfaceId) throw new Error("Выбери клетку хранилища.");
    const { surface, x, y, rotated } = destination;
    return { kind: "grid", surface, x, y, rotated };
  }
  const spot = firstFit(item, snapshot(actor), { storage: true });
  if (!spot) throw new Error("В хранилище нет места для этой вещи.");
  return spot;
}

async function setSource(user, uuid, kind, options) {
  if (!user.isGM || (kind !== null && !kinds.includes(kind))) throw new Error("Доступом к добыче управляет ведущий.");
  const document = await foundry.utils.fromUuid(uuid);
  const token = document?.documentName === "Token" ? document : document?.isToken ? document.token : null;
  const source = token?.actor ?? document;
  if (!canBeLootSource(source) || source.pack || !source.isOwner) throw new Error("Выбери NPC в этом мире.");
  const sameEntry = entry => token ? entry.tokenUuid === token.uuid || entry.uuid === source.uuid && !entry.tokenUuid
    : entry.uuid === source.uuid && !entry.tokenUuid;
  const previous = availableSources().find(sameEntry);
  const sources = availableSources().filter(entry => !sameEntry(entry));
  if (kind) {
    const storage = source.getFlag(moduleId, "storage");
    const config = storageConfiguration({ ...storage, ...options });
    if (!token && config.rangeMode !== "unlimited") throw new Error("Для проверки дистанции нужен жетон источника.");
    if (storage && (config.w < storage.w || config.h < storage.h)
      && snapshot(source).bySurface.get(storageSurfaceId)?.occupants.some(box => box.x + box.w > config.w || box.y + box.h > config.h)) {
      throw new Error("Сначала освободи клетки за новыми границами.");
    }
    await setStorage(source, config);
    const location = token ? { tokenUuid: token.uuid, sceneId: token.parent.id } : { name: source.name };
    sources.push({ id: previous?.kind === kind ? previous.id : foundry.utils.randomID(), uuid: source.uuid, kind,
      w: config.w, h: config.h, ...location });
  }
  await game.settings.set(moduleId, directoryKey, { authorityId: game.user.id, sources });
}

async function executeStorage(source, target, entry, request) {
  if (request.action === "put") {
    if (!["stash", "ground"].includes(entry.kind)) throw new Error("Этот источник выдаёт добычу и не принимает вещи.");
    const item = target.items.get(request.item);
    if (!physicalItem(item) || !item.testUserPermission(request.user, "OWNER")) throw new Error("Предмет недоступен.");
    if (!source.getFlag(moduleId, "storage")) await setStorage(source);
    await moveItemNow(item, source, storageDestination(item, source, request.destination));
  } else if (["take", "arrange", "split", "merge"].includes(request.action)) {
    const item = source?.items.get(request.item);
    if (!physicalItem(item)) throw new Error("Эту вещь уже забрали.");
    if (request.action === "take") {
      const state = snapshot(target);
      await moveItemNow(item, target, lootDestination(request.destination, () => destinationForPickup(item, state)));
    }
    else {
      if (!["stash", "ground"].includes(entry.kind)) throw new Error("Этот источник нельзя перекладывать.");
      if (request.action === "arrange") await moveItemNow(item, source, storageDestination(item, source, request.destination));
      else {
        const operations = request.action === "split" ? planSplit(item, request.amount, request.expected,
          storageDestination(item, source, request.destination)) : planMerge(item, source.items.get(request.other),
          request.expected, request.expectedOther);
        await preflightInventoryBatch(operations, "Foundry отклонил изменение стопки.");
        await foundry.documents.modifyBatch(operations);
      }
    }
  } else if (request.action === "pack") {
    if (!request.user.isGM || !source) throw new Error("Размещать все вещи может ведущий.");
    if (!source.getFlag(moduleId, "storage")) await setStorage(source);
    const state = snapshot(source);
    const unplaced = topLevelItems(source).filter(item => {
      const data = state.physical.get(item.id);
      return !data.worn && !data.equippedSlot && (data.placement?.surface !== storageSurfaceId || state.displaced.includes(item));
    });
    for (const item of unplaced) {
      const destination = firstFit(item, snapshot(source), { storage: true });
      if (destination) await moveItemNow(item, source, destination);
    }
  }
  return storageItems(source);
}

async function executeLootRequest(user, request) {
  return writeInventory(async () => {
    if (request.action === "manage") {
      await setSource(user, request.source, request.kind, request.config);
      return null;
    }
    const trade = tradeActions.includes(request.action);
    if (!trade && !lootActions.includes(request.action)) throw new Error("Неизвестное действие Armory.");
    const target = await foundry.utils.fromUuid(request.target);
    if (request.source.startsWith("ground:")) {
      const sceneId = request.source.slice("ground:".length);
      const scene = game.scenes.get(sceneId);
      if (trade || !scene || user.viewedScene !== sceneId || !canUseGround(user, target)) {
        throw new Error("Общее хранилище доступно назначенному персонажу на текущей сцене.");
      }
      if (!target || target.type !== "character" || target.pack || !target.testUserPermission(user, "OWNER")) {
        throw new Error("У тебя нет прав на выбранного персонажа.");
      }
      // Check ownership before creating the private Scene store.
      if (request.action === "put" && !physicalItem(target.items.get(request.item))) throw new Error("Предмет недоступен.");
      const ground = request.action === "put" ? await ensureGround(scene) : groundForScene(scene);
      return executeStorage(ground, target, { kind: "ground" }, { ...request, user });
    }
    const entry = availableSources().find(candidate => candidate.id === request.source);
    const token = entry?.tokenUuid ? await foundry.utils.fromUuid(entry.tokenUuid) : null;
    const source = entry && (entry.tokenUuid ? token?.actor : await foundry.utils.fromUuid(entry.uuid));
    const currentEntry = availableSources().find(candidate => candidate.id === request.source);
    authorizeLoot(user, target, currentEntry, source, trade);
    const config = storageConfiguration(source.getFlag(moduleId, "storage"));
    authorizeStorageAccess(user, target, currentEntry, token, config);
    if (trade) {
      if (request.action === "cart") await executeCart(source, target, request, config);
      else if (individualTrades.includes(request.action)) await executeTrade(source, target, request, config);
      return merchantSnapshot(source, target, config);
    }
    return executeStorage(source, target, currentEntry, { ...request, user });
  });
}

export function lootDestination(spot, auto) {
  if (spot === undefined) return auto();
  if (typeof spot?.slot === "string" && spot.slot.length > 0 && spot.slot.length <= 32 && !Object.hasOwn(spot, "surface")) {
    return { kind: "slot", slot: spot.slot };
  }
  if (validGridDestination(spot, spot?.surface)) {
    const { surface, x, y, rotated } = spot;
    return { kind: "grid", surface, x, y, rotated };
  }
  throw new Error("Недопустимое место для добычи.");
}

function validGridDestination(spot, surface) {
  return Boolean(spot) && typeof surface === "string" && surface.length > 0 && surface.length <= 160 && spot.surface === surface
    && !Object.hasOwn(spot, "slot") && Number.isInteger(spot.x) && Number.isInteger(spot.y) && typeof spot.rotated === "boolean";
}

function validRequest(request) {
  const spot = request?.destination;
  return request && ["manage", ...lootActions, ...tradeActions].includes(request.action)
    && [request.id, request.source, request.authority].every(value => typeof value === "string" && value.length > 0 && value.length <= 160)
    && (request.action === "manage" || (typeof request.target === "string" && request.target.length <= 160))
    && (!["take", "put", "arrange", "split", "merge", ...individualTrades].includes(request.action)
      || (typeof request.item === "string" && request.item.length <= 32))
    && (request.action !== "split" || (Boolean(spot) && Number.isSafeInteger(request.amount) && Number.isSafeInteger(request.expected)))
    && (request.action !== "merge" || (typeof request.other === "string" && request.other.length <= 32
      && Number.isSafeInteger(request.expected) && Number.isSafeInteger(request.expectedOther)))
    && (spot === undefined || (request.action === "take" ? validTakeDestination(spot) : validGridDestination(spot, storageSurfaceId)))
    && (!individualTrades.includes(request.action) || (Number.isSafeInteger(request.price) && request.price >= 0))
    && (request.action !== "cart" || validCart(request.lines));
}

function validTakeDestination(spot) {
  try { return Boolean(lootDestination(spot)); }
  catch { return false; }
}

export function registerLootRequests() {
  relayStorageChanges({ authority, sources: () => [...availableSources(), ...[...game.scenes].flatMap(scene => {
    const ground = groundForScene(scene);
    return ground ? [{ id: `ground:${scene.id}`, uuid: ground.uuid }] : [];
  })], actorForSource: source => source.tokenUuid ? foundry.utils.fromUuidSync(source.tokenUuid)?.actor
    : foundry.utils.fromUuidSync(source.uuid) });
  function retireSources(document) {
    if (authority()?.id !== game.user.id) return;
    void writeInventory(async () => {
      const current = availableSources();
      const sources = current.filter(entry => entry.uuid !== document.uuid && entry.tokenUuid !== document.uuid);
      if (sources.length !== current.length) await game.settings.set(moduleId, directoryKey, { authorityId: game.user.id, sources });
    }).catch(error => console.error("Cyberpunk FFG Armory | Source cleanup failed", error));
  }
  Hooks.on("deleteActor", retireSources);
  Hooks.on("deleteToken", retireSources);
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (message.getFlag(moduleId, requestKey) || message.getFlag(moduleId, storageNotice)) html.classList.add("cp-loot-envelope");
  });
  Hooks.on("createChatMessage", (message, _options, userId) => {
    const changes = message.getFlag(moduleId, storageNotice);
    if (Array.isArray(changes) && !game.user.isGM && authority()?.id === userId) {
      const { author, whisper } = message.toObject();
      if (author === userId && whisper.includes(game.user.id)) {
        for (const id of changes) if (typeof id === "string") Hooks.callAll(storageItemsChanged, id);
      }
    }
    const request = message.getFlag(moduleId, requestKey);
    if (!game.user.isGM || !validRequest(request) || request.authority !== game.user.id) return;
    const user = game.users.get(userId);
    const { author, whisper } = message.toObject();
    if (!user?.active || author !== userId || whisper.length !== 1
      || whisper[0] !== game.user.id || authority(request.action === "manage" ? user : null)?.id !== game.user.id) return;
    // The creation hook supplies Foundry's requesting user, independently of the flag payload.
    void executeLootRequest(user, request).then(
      value => message.setFlag(moduleId, responseKey, { ok: true, value }),
      error => message.setFlag(moduleId, responseKey, { ok: false, error: error.message,
        ...(error instanceof StorageScenePendingError ? { scenePending: true } : {}) }),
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

export async function requestLoot(action, fields, requestId) {
  const gm = authority(action === "manage" ? game.user : null);
  if (!gm) throw new Error("Нужен подключённый ведущий.");
  const request = { ...fields, action, id: requestId ?? foundry.utils.randomID(), authority: gm.id };
  if (!validRequest(request)) throw new Error("Запрос добычи или торговли недействителен.");
  if (gm.id === game.user.id) return executeLootRequest(game.user, request);
  let response = await relayLootRequest(gm, request);
  if (action === "shop") {
    // Foundry repopulates other users' scene presence after the GM joins.
    // Retry only the read, with the same access checks on each attempt.
    for (const delay of [350, 750, 1500]) {
      if (!response.scenePending) break;
      await new Promise(resolve => setTimeout(resolve, delay));
      const current = authority();
      if (!current) throw new Error("Нужен подключённый ведущий.");
      if (current.id !== gm.id) break;
      response = await relayLootRequest(gm, { ...request, id: foundry.utils.randomID() });
    }
  }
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
