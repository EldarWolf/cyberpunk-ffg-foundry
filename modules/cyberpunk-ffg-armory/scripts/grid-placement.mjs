import { moveItemNow, setGridPlacementRoute, writeInventory } from "./inventory.mjs";
import { applyBuildLocal, setAttachmentBuildRoute } from "./attachments.mjs";
import { equipItemLocal, selectEquipmentProfileLocal, setEquipmentRoute } from "./equipment.mjs";
import { importItemLocal, setIntakeEquipmentRoute } from "./intake.mjs";
import { moduleId } from "./profiles.mjs";

const requestKey = "gridPlacementRequest";
const responseKey = "gridPlacementResponse";

const validSlot = value => /^[\w-]{1,40}$/.test(value ?? "");
const validExpected = value => value === undefined || typeof value === "string" && value.length <= 16000;

function validRequest(request) {
  if (!request || typeof request.actorUuid !== "string" || request.actorUuid.length > 160
    || !/^[a-zA-Z0-9]{16}$/.test(request.itemId ?? "")) return false;
  if (request.kind === "equip") {
    return (request.slot === null || validSlot(request.slot)) && validExpected(request.expected)
      && [request.append, request.replace, request.ready].every(value => typeof value === "boolean");
  }
  if (request.kind === "intake") return validSlot(request.slot) && validExpected(request.expected)
    && typeof request.sourceUuid === "string" && /^(?:Item\.|Compendium\.)[\w.-]{1,150}$/.test(request.sourceUuid);
  if (request.kind === "profile") return /^[a-z0-9-]{1,160}$/i.test(request.profileId ?? "");
  if (request.kind === "build") {
    const { selections, original, returns, placement } = request;
    return typeof original === "string" && original.length > 0
      && selections && typeof selections === "object" && !Array.isArray(selections)
      && Object.entries(selections).every(([slot, id]) => validSlot(slot)
        && (id === "" || id === "installed" || /^[a-zA-Z0-9]{16}$/.test(id ?? "")))
      && (returns === undefined || Array.isArray(returns))
      && (placement === undefined || placement && typeof placement === "object");
  }
  return typeof request.surface === "string"
    && request.surface.length > 0 && request.surface.length <= 160
    && Number.isSafeInteger(request.x) && Number.isSafeInteger(request.y) && typeof request.rotated === "boolean";
}

export async function placeAsUser(user, actor, request) {
  if (!user || !validRequest(request) || actor?.documentName !== "Actor" || actor.pack || actor.uuid !== request.actorUuid
    || !actor.testUserPermission(user, "OWNER")) {
    throw new Error("У тебя нет прав переместить этот предмет.");
  }
  if (request.kind === "intake") {
    const source = await foundry.utils.fromUuid(request.sourceUuid);
    return importItemLocal(user, source, actor, { id: request.itemId, expected: request.expected,
      destination: { kind: "slot", slot: request.slot } });
  }
  const item = actor.items.get(request.itemId);
  if (!item?.testUserPermission(user, "OWNER")) throw new Error("У тебя нет прав переместить этот предмет.");
  if (request.kind === "equip") {
    return equipItemLocal(item, request.slot, { append: request.append, replace: request.replace, ready: request.ready,
      expected: request.expected });
  }
  if (request.kind === "profile") return selectEquipmentProfileLocal(item, request.profileId);
  if (request.kind === "build") {
    return applyBuildLocal(item, request.selections, request.original, request.returns, request.placement, user);
  }
  return writeInventory(() => {
    const { surface, x, y, rotated } = request;
    return moveItemNow(item, actor, { kind: "grid", surface, x, y, rotated });
  });
}

export function registerGridPlacement() {
  const pending = new Map();
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (message.getFlag(moduleId, requestKey)) html.classList.add("cp-grid-envelope");
  });
  Hooks.on("createChatMessage", (message, _options, userId) => {
    const request = message.getFlag(moduleId, requestKey);
    if (!validRequest(request) || game.users.activeGM?.id !== game.user.id) return;
    const user = game.users.get(userId);
    const { author, whisper } = message.toObject();
    if (!user?.active || user.id !== author || whisper.length !== 1 || whisper[0] !== game.user.id) return;
    void (async () => {
      try {
        const actor = await foundry.utils.fromUuid(request.actorUuid);
        const result = await placeAsUser(user, actor, request);
        const updated = request.kind === "equip" ? result.map(document => document.id)
          : request.kind === "intake" ? result?.id : null;
        await message.setFlag(moduleId, responseKey, { ok: true, updated });
      } catch (error) {
        await message.setFlag(moduleId, responseKey, { ok: false, error: error.message });
      }
    })().catch(error => console.error("Cyberpunk FFG Armory | Grid placement response failed", error));
  });
  Hooks.on("updateChatMessage", (message, _changes, _options, userId) => {
    const request = message.getFlag(moduleId, requestKey);
    const response = message.getFlag(moduleId, responseKey);
    const waiter = pending.get(request?.id);
    if (waiter && message.isAuthor && userId === waiter.gmId && response) waiter.resolve(response);
  });

  async function relay(actor, fields, local) {
    const gm = game.users.activeGM;
    if (!gm || gm.id === game.user.id) return local();
    if (!actor.isOwner) throw new Error("У тебя нет прав переместить этот предмет.");
    const request = { id: foundry.utils.randomID(), actorUuid: actor.uuid, ...fields };
    if (!validRequest(request)) throw new Error("Клетка недоступна.");
    let timer;
    let message;
    const reply = new Promise(resolve => {
      pending.set(request.id, { gmId: gm.id, resolve });
      timer = setTimeout(() => resolve({ ok: false, error: "Ведущий не ответил. Проверь текущее положение предмета." }), 8000);
    });
    try {
      message = await ChatMessage.create({
        content: fields.kind === "build" ? "Изменение сборки" : "Перемещение предмета",
        whisper: [gm.id], flags: { [moduleId]: { [requestKey]: request } },
      });
      if (!message) throw new Error("Foundry отклонил запрос перемещения.");
      const response = await reply;
      if (!response.ok) throw new Error(response.error);
      if (fields.kind === "equip") return (response.updated ?? []).map(id => actor.items.get(id)).filter(Boolean);
      return actor.items.get(fields.kind === "intake" ? response.updated : fields.itemId);
    } finally {
      clearTimeout(timer);
      pending.delete(request.id);
      if (message?.isAuthor) void message.delete().catch(error => console.warn("Cyberpunk FFG Armory | Grid cleanup failed", error));
    }
  }

  function relayExisting(item, actor, fields, local) {
    if (!item.isOwner) throw new Error("У тебя нет прав переместить этот предмет.");
    return relay(actor, { ...fields, itemId: item.id }, local);
  }
  setGridPlacementRoute((item, actor, destination) => {
    const { surface, x, y, rotated } = destination;
    return relayExisting(item, actor, { surface, x, y, rotated: Boolean(rotated) },
      () => writeInventory(() => moveItemNow(item, actor, destination)));
  });
  setEquipmentRoute(
    (item, slot, options) => relayExisting(item, item.actor, { kind: "equip", slot,
      append: options.append === true, replace: options.replace === true, ready: options.ready === true,
      expected: options.expected },
    () => equipItemLocal(item, slot, options)),
    (item, profileId) => relayExisting(item, item.actor, { kind: "profile", profileId }, () => selectEquipmentProfileLocal(item, profileId)),
  );
  setIntakeEquipmentRoute((item, actor, options) => relay(actor, {
    kind: "intake", sourceUuid: item?.uuid, itemId: options.id, slot: options.destination.slot, expected: options.expected,
  }, () => importItemLocal(game.user, item, actor, options)));
  setAttachmentBuildRoute((item, selections, original, returns, placement) => relayExisting(item, item.actor, {
    kind: "build", selections, original, returns, placement,
  }, () => applyBuildLocal(item, selections, original, returns, placement)));
}
