import { writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { readCraft, rosterFor } from "./rigger-roster.mjs";
import { riggerSetting } from "./rigger-state.mjs";

export const leasesKey = "riggerLeases";
export const riggerChanged = `${moduleId}.riggerAssignmentsChanged`;
const askKey = "riggerControlRequest";
const replyKey = "riggerControlResponse";
const grantKey = "riggerControl";
export const readAssignments = () => game.settings.get(moduleId, riggerSetting);
export const readLeases = () => game.settings.get(moduleId, leasesKey);
export const resolveToken = uuid => {
  const parts = /^Scene\.([\w]+)\.Token\.([\w]+)$/.exec(uuid ?? "");
  return parts ? game.scenes.get(parts[1])?.tokens.get(parts[2]) : null;
};
const ownershipOf = token => token.delta?.ownership ?? null;

export function canTakeCraft(craft, user, actor, sceneId) {
  return Boolean(actor?.testUserPermission(user, "OWNER") && craft?.code === "online"
    && craft.token?.parent.id === sceneId && !craft.token.hidden && craft.token.sight?.enabled);
}

export function restoredOwnership(ownership, grant, owner = 3) {
  if (ownership?.[grant.userId] !== owner) return undefined;
  const remaining = { ...ownership };
  delete remaining[grant.userId];
  return grant.priorLevel !== null ? { ...remaining, [grant.userId]: grant.priorLevel }
    : grant.priorNull && !Object.keys(remaining).length ? null : remaining;
}

function restorationPatch(token, grant) {
  const { ForcedDeletion, ForcedReplacement } = foundry.data.operators;
  const data = { [`flags.${moduleId}.${grantKey}`]: new ForcedDeletion() };
  const ownership = restoredOwnership(ownershipOf(token), grant, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER);
  if (ownership !== undefined) data["delta.ownership"] = ownership === null ? null : ForcedReplacement.create(ownership);
  return data;
}

function validRequest(request) {
  return request && ["take", "release", "reserve", "deploy"].includes(request.action)
    && /^Actor\.[\w]+$|^Scene\.[\w]+\.Token\.[\w]+\.Actor\.[\w]+$/.test(request.actorUuid)
    && /^[\w-]{1,80}$/.test(request.craftId ?? "") && /^[\w-]{1,80}$/.test(request.revision ?? "")
    && /^[\w-]{1,80}$/.test(request.id ?? "");
}

export function registerRiggerControl() {
  const epoch = foundry.utils.randomID();
  const waiters = new Map();
  const departed = new Set();
  let local = null;
  let reconciling = false;
  const activeGM = () => game.users.activeGM;
  const ownsAuthority = () => game.user.isGM && activeGM()?.id === game.user.id;

  function getCraft(user, actor, id) {
    const entry = rosterFor(readAssignments(), actor.uuid).find(row => row.id === id);
    return entry && readCraft({ actor, entry, user, actors: game.actors, resolveToken });
  }

  function restoreToken(token, grant) {
    // Foundry validates Delta ownership as one mapping of numeric permission levels.
    return token.update(restorationPatch(token, grant), { diff: false, isUndo: true });
  }

  async function revoke(lease) {
    const token = resolveToken(lease.tokenUuid);
    if (token) await restoreToken(token, lease);
    const leases = { ...readLeases() };
    if (leases[lease.userId]?.id === lease.id) {
      delete leases[lease.userId];
      await game.settings.set(moduleId, leasesKey, leases);
    }
  }

  function cleanRestoredToken(token) {
    const grant = token.getFlag(moduleId, grantKey);
    if (!grant || !ownsAuthority()) return;
    void writeInventory(async () => {
      if (!ownsAuthority() || !token.getFlag(moduleId, grantKey)
        || readLeases()[grant.userId]?.tokenUuid === token.uuid) return;
      await restoreToken(token, grant);
    }).catch(error => console.error("Armory | Restored rigger token cleanup failed", error));
  }

  function validLease(lease, user, actor, craft, sceneId) {
    return Boolean(lease && lease.authority === activeGM()?.id && canTakeCraft(craft, user, actor, sceneId)
      && craft.entry.revision === lease.revision && craft.token.uuid === lease.tokenUuid
      && craft.token.actor?.testUserPermission(user, "OWNER"));
  }

  function reconcile() {
    if (reconciling || !ownsAuthority() || !Object.keys(readLeases()).length) return;
    reconciling = true;
    void writeInventory(async () => {
      if (!ownsAuthority()) return;
      for (const lease of Object.values(readLeases())) {
        const user = game.users.get(lease.userId);
        const actor = foundry.utils.fromUuidSync(lease.actorUuid);
        if (lease.epoch !== epoch || departed.has(lease.userId) || !user?.active || !actor ||
          !validLease(lease, user, actor, getCraft(user, actor, lease.craftId), user.viewedScene)) {
          await revoke(lease);
          departed.delete(lease.userId);
        }
      }
    }).catch(error => console.error("Armory | Rigger control cleanup failed", error)).finally(() => { reconciling = false; });
  }

  function releaseView(view = local) {
    if (!view) return;
    local = null;
    const token = resolveToken(view.tokenUuid)?.object;
    if (token?.controlled) token.release();
    if (canvas.ready) {
      const body = canvas.tokens.placeables.find(placeable =>
        placeable.actor?.uuid === view.actorUuid && placeable.isOwner && !placeable.document.hidden);
      if (body && !body.controlled) body.control({ releaseOthers: false });
    }
  }

  function refreshView() {
    if (!local) return;
    const actor = foundry.utils.fromUuidSync(local.actorUuid);
    const lease = readLeases()[game.user.id];
    if (lease?.id !== local.id || !actor || !canvas.ready ||
      !validLease(lease, game.user, actor, getCraft(game.user, actor, local.craftId), canvas.scene.id)) releaseView();
  }

  async function handle(user, req) {
    return writeInventory(async () => {
      if (!ownsAuthority()) throw new Error("Ведущий недоступен.");
      const old = readLeases()[user.id];
      if (req.action === "release") {
        if (old?.actorUuid === req.actorUuid && old.craftId === req.craftId) await revoke(old);
        return null;
      }
      const actor = await foundry.utils.fromUuid(req.actorUuid);
      const craft = actor && getCraft(user, actor, req.craftId);
      if (!actor?.testUserPermission(user, "OWNER")) throw new Error("Нужны права владельца чарника.");
      if (!craft || craft.entry.revision !== req.revision) throw new Error("Назначение изменилось. Повтори действие.");
      if (req.action === "reserve" || req.action === "deploy") {
        if (old?.actorUuid === actor.uuid && old.craftId === craft.entry.id) await revoke(old);
        const assignments = readAssignments();
        const entries = rosterFor(assignments, actor.uuid).map(entry => entry.id === craft.entry.id
          ? { ...entry, reserve: req.action === "reserve", revision: foundry.utils.randomID() } : entry);
        await game.settings.set(moduleId, riggerSetting, { ...assignments, [actor.uuid]: { entries } });
        return null;
      }
      if (!canTakeCraft(craft, user, actor, user.viewedScene)) {
        throw new Error("Нужен подключённый дрон с включённым зрением на текущей сцене.");
      }
      if (old && validLease(old, user, actor, craft, user.viewedScene) && old.craftId === craft.entry.id) return old;
      if (Object.values(readLeases()).some(lease => lease.tokenUuid === craft.token.uuid && lease.userId !== user.id)) {
        throw new Error("Этот жетон уже под управлением другого игрока.");
      }
      if (craft.token.actor?.testUserPermission(user, "OWNER")) {
        throw new Error("Выбери жетон без постоянного владения игроком.");
      }
      if (old) await revoke(old);
      const raw = ownershipOf(craft.token);
      const lease = { id: foundry.utils.randomID(), userId: user.id, authority: game.user.id, epoch,
        actorUuid: actor.uuid, tokenUuid: craft.token.uuid, craftId: craft.entry.id, revision: craft.entry.revision,
        priorLevel: raw?.[user.id] ?? null, priorNull: raw == null };
      departed.delete(user.id);
      // Record the restoration data first so that a later GM can undo an interrupted grant.
      await game.settings.set(moduleId, leasesKey, { ...readLeases(), [user.id]: lease });
      try {
        if (!canTakeCraft(getCraft(user, actor, req.craftId), user, actor, user.viewedScene)) throw new Error("Аппарат недоступен.");
        const grant = { userId: user.id, priorLevel: lease.priorLevel, priorNull: lease.priorNull };
        await craft.token.update({
          [`delta.ownership.${user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER,
          [`flags.${moduleId}.${grantKey}`]: grant,
        }, { isUndo: true });
      } catch (error) {
        await revoke(lease);
        throw error;
      }
      return lease;
    });
  }

  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (message.getFlag(moduleId, askKey)) html.classList.add("cp-grid-envelope");
  });
  Hooks.on("createChatMessage", (message, _options, userId) => {
    const req = message.getFlag(moduleId, askKey);
    if (!validRequest(req) || !ownsAuthority()) return;
    const user = game.users.get(userId);
    const { author, whisper } = message.toObject();
    if (!user?.active || author !== userId || whisper.length !== 1 || whisper[0] !== game.user.id) return;
    void handle(user, req).then(
      lease => message.setFlag(moduleId, replyKey, { ok: true, lease }),
      error => message.setFlag(moduleId, replyKey, { ok: false, error: error.message }),
    ).catch(error => console.error("Armory | Rigger response failed", error));
  });
  Hooks.on("updateChatMessage", (message, _diff, _options, userId) => {
    const waiter = waiters.get(message.getFlag(moduleId, askKey)?.id);
    const reply = message.getFlag(moduleId, replyKey);
    if (waiter?.authority === userId && reply && message.isAuthor) waiter.resolve(reply);
  });

  async function request(action, actorUuid, entry) {
    const gm = activeGM();
    if (!gm) throw new Error("Для изменения состояния нужен подключённый ГМ.");
    const req = { action, actorUuid, craftId: entry.id, revision: entry.revision, id: foundry.utils.randomID() };
    if (!validRequest(req)) throw new Error("Некорректный запрос управления.");
    if (game.user.isGM) return handle(game.user, req);
    let envelope;
    let timeout;
    const waiting = new Promise(resolve => {
      waiters.set(req.id, { authority: gm.id, resolve });
      timeout = setTimeout(() => resolve({ ok: false, error: "ГМ не ответил. Проверь состояние аппарата." }), 8000);
    });
    try {
      envelope = await ChatMessage.create({ content: "Запрос управления дроном", whisper: [gm.id],
        flags: { [moduleId]: { [askKey]: req } } });
      if (!envelope) throw new Error("Foundry отклонил запрос.");
      const answer = await waiting;
      if (!answer.ok) throw new Error(answer.error);
      return answer.lease;
    } finally {
      clearTimeout(timeout);
      waiters.delete(req.id);
      if (envelope?.isAuthor) void envelope.delete().catch(console.warn);
    }
  }

  function releaseCurrent() {
    const lease = readLeases()[game.user.id];
    releaseView();
    if (!lease) return;
    void request("release", lease.actorUuid, { id: lease.craftId, revision: lease.revision }).catch(console.warn);
  }

  function blocksLocalControl(token) {
    const lease = readLeases()[game.user.id];
    const grant = token.getFlag(moduleId, grantKey);
    return (lease?.tokenUuid === token.uuid || grant?.userId === game.user.id)
      && (local?.tokenUuid !== token.uuid || local.id !== lease?.id);
  }

  Hooks.on(riggerChanged, () => { refreshView(); reconcile(); });
  Hooks.on("preCreateToken", token => {
    // Foundry's Undo and token copies can carry the old Token Delta, even after the lease was revoked.
    const grant = token.getFlag(moduleId, grantKey);
    if (grant) token.updateSource(restorationPatch(token, grant), { diff: false });
  });
  Hooks.on("createToken", cleanRestoredToken);
  for (const hook of ["updateToken", "deleteToken", "updateActor", "deleteActor"]) {
    Hooks.on(hook, () => { refreshView(); reconcile(); });
  }
  Hooks.on("userConnected", (user, connected) => {
    if (!connected && readLeases()[user.id]) departed.add(user.id);
    refreshView();
    reconcile();
  });
  Hooks.on("canvasTearDown", releaseCurrent);
  Hooks.on("controlToken", (placeable, controlled) => {
    if (controlled && blocksLocalControl(placeable.document)) placeable.release();
  });
  Hooks.on("preUpdateToken", (token, _change, _options, userId) => {
    if (userId === game.user.id && blocksLocalControl(token)) return false;
  });
  if (game.user.isGM) {
    reconcile();
    for (const scene of game.scenes) for (const token of scene.tokens) cleanRestoredToken(token);
    setInterval(reconcile, 750); // Scene presence can change without a document hook.
  } else if (readLeases()[game.user.id]) releaseCurrent();

  return {
    current: () => local,
    isActive(actor, craft, id) {
      const lease = readLeases()[game.user.id];
      return Boolean(local && local.id === lease?.id && (!id || id === lease.id)
        && actor.uuid === lease.actorUuid && craft.entry.id === lease.craftId
        && validLease(lease, game.user, actor, craft, canvas.scene?.id));
    },
    async change(action, actor, entry) {
      const lease = await request(action, actor.uuid, entry);
      if (action !== "take") return;
      const craft = getCraft(game.user, actor, entry.id);
      if (!validLease(lease, game.user, actor, craft, canvas.scene?.id) || !craft.token.object) {
        releaseCurrent();
        throw new Error("Не удалось выбрать жетон на текущей сцене.");
      }
      releaseView();
      local = lease;
      canvas.tokens.activate();
      const placeable = craft.token.object;
      placeable.control({ releaseOthers: true });
      if (!placeable.controlled) {
        releaseCurrent();
        throw new Error("Foundry не передал управление жетоном.");
      }
    },
  };
}
