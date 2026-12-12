import { moduleId } from "./profiles.mjs";
import { tapState } from "./tap-state.mjs";
import { playerTapView, publishTapEntry } from "./tap-node-admission.mjs";
import { importTapMapKey, openTapWorld, sealTapWorld } from "./tap-node-vault.mjs";
import { performNodeMove, playerIntent, resolvePlayerNode, revealReward } from "./tap-node-session.mjs";
import { validateNodeMap } from "./tap-node-map.mjs";

import { asTable, compactTable, current, editTable, finishTable, finished, invite, joinTable, live,
  pair, removeMember, replaceMember, reviseStart, sharedAction, shareNode, writeMember } from "./tap-node-table.mjs";

const worldKey = "tapNodesWorld";
const channel = `module.${moduleId}`;
export const tapNodesChanged = "cyberpunk.tapNodesChanged";
const moves = new Set(["move", "intent", "gate", "reveal", "exit"]);
const gm = () => game.users.activeGM;

export function registerTapNodeSettings() {
  game.settings.register(moduleId, worldKey, { scope: "world", config: false, type: Object, default: {} });
}

// Stage 3/4 stored the live record directly. Read it without replacing the old key or writing on unlock.
export function readTable(value) {
  return value?.format === "tap-chart-1" ? value : { format: "tap-chart-1", library: [], record: value ?? null };
}

export function blueprint(map, entryId) {
  validateNodeMap(map);
  if (!map.nodes.some(node => node.id === entryId)) throw Error("Выбери точку входа.");
  const { name, seed, type, difficulty, start, exit, sysop, nodes, edges } = map;
  return structuredClone({ map: { name: name.trim(), seed, type, difficulty, start, exit, sysop, nodes, edges }, entryId });
}

export function registerTapNodeService() {
  let queue = Promise.resolve();
  let key, unlockedData, room, focus, library = [];
  const snapshots = new Map(), cursors = new Map();
  const waiting = new Map();
  const authority = () => game.user.isGM && gm()?.id === game.user.id;
  const envelope = () => game.settings.get(moduleId, worldKey);
  const unlocked = () => authority() && Boolean(key) && unlockedData === envelope().data;
  const seats = table => table?.members ?? [];
  const selected = () => current(room, focus);
  const storedState = () => unlocked() ? selected()?.session : null;
  const owns = (user, actorId) => Boolean(user && !user.isGM && actorId && game.actors.get(actorId)?.testUserPermission(user, "OWNER"));
  const admission = (table, user, actorId) => seats(table).find(member => member.playerId === user.id && member.actorId === actorId);
  const offerFor = (data, user, actorId, includeMap) =>
    playerTapView(admission(data, user, actorId), user.id, actorId, owns(user, actorId), includeMap);
  const send = (payload, to) => game.socket.emit(channel, payload, { recipients: [to] });
  const redraw = () => Hooks.callAll(tapNodesChanged);
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const serial = task => {
    const result = queue.then(task);
    queue = result.catch(() => undefined);
    return result;
  };
  const insistGM = () => {
    if (!authority()) throw Error("Для сеанса нужен активный ГМ.");
  };
  const insistUnlocked = () => {
    insistGM();
    if (!unlocked()) throw Error("Сначала открой хранилище карт TAP.");
  };
  const validateOwner = ({ actorId, playerId }) => {
    const actor = game.actors.get(actorId), user = game.users.get(playerId);
    if (!owns(user, actorId)) throw Error("Выбери персонажа и его владельца.");
    if (!tapState(actor).device) throw Error("Установи TAP персонажу.");
  };

  function announce(previous) {
    const pairs = new Map([...seats(previous), ...seats(room)].map(m => [pair(m), m]));
    for (const { playerId, actorId } of pairs.values()) {
      const user = game.users.get(playerId);
      if (!user?.active) continue;
      const before = offerFor(previous, user, actorId, true);
      const next = offerFor(room, user, actorId, true);
      if (!same(before, next)) send({ type: "state", actorId, record: next }, playerId);
    }
  }

  async function storeRecord(next, maps = library) {
    insistUnlocked();
    const sealed = await sealTapWorld(key, game.world.id, { format: "tap-chart-1", library: maps, record: compactTable(next) });
    insistUnlocked();
    await game.settings.set(moduleId, worldKey, sealed);
    const previous = room;
    library = maps;
    room = next;
    for (const [id, intent] of cursors) {
      const row = seats(room).find(m => m.id === id);
      const updated = row && live(row) && row.session.positions.player === intent.from && playerIntent(row.session, intent.to);
      if (updated) cursors.set(id, updated);
      else cursors.delete(id);
    }
    unlockedData = sealed.data;
    announce(previous);
    redraw();
  }

  async function handle(user, input) {
    insistGM();
    if (input?.op === "status") return unlocked() ? offerFor(room, user, input.actorId, false) : null;
    if (input?.op === "enter") {
      if (!unlocked() || !offerFor(room, user, input.actorId, false)) {
        throw Error("ГМ ещё не открыл карту для этого чарника.");
      }
      const member = admission(room, user, input.actorId);
      if (!member.session) {
        validateOwner(member);
        await storeRecord(joinTable(room, member.id));
      }
      cursors.delete(member.id);
      redraw();
      return offerFor(room, user, input.actorId, true);
    }
    if (!moves.has(input?.op)) throw Error("Неизвестная команда TAP.");
    insistUnlocked();
    const host = user.id === game.user.id && authority();
    const row = host ? selected() : admission(room, user, input.actorId);
    if (!host && (!row || !owns(user, row.actorId))) throw Error("Действия доступны назначенному владельцу и ГМу.");
    if (!row || !live(row) || row.session.id !== input.session) throw Error("Сеанс уже завершён или изменился.");
    const state = row.session;
    if (input.op === "exit") {
      await storeRecord(finishTable(room, host ? null : row.id));
      return null;
    }
    if (host) {
      if (input.op === "gate" || input.op === "move") await storeRecord(sharedAction(room, input));
      else if (input.op === "reveal") {
        const next = revealReward(state, input.target);
        if (next !== state) await storeRecord(replaceMember(room, row.id, m => writeMember(m, next)));
      } else throw Error("Выбор принадлежит игроку.");
      return null;
    }
    if (input.op !== "move" && input.op !== "intent") throw Error("Гейт и результаты меняет только ГМ.");
    const from = resolvePlayerNode(state, input.from);
    const to = resolvePlayerNode(state, input.to);
    if (input.op === "intent") {
      if (from !== state.positions.player) return null;
      const next = playerIntent(state, to);
      if (!same(next, cursors.get(row.id) ?? null)) {
        if (next) cursors.set(row.id, next);
        else cursors.delete(row.id);
        Hooks.callAll("cyberpunk.tapCursor");
      }
      return null;
    }
    validateOwner(row);
    if (from !== state.positions.player) throw Error("Позиция уже изменилась.");
    const next = performNodeMove(state, "player", { from, to }).state;
    await storeRecord(replaceMember(room, row.id, m => writeMember(m, next)));
    return null;
  }

  Hooks.on("userConnected", (user, online) => {
    if (!online && unlocked()) {
      for (const row of seats(room)) if (row.playerId === user.id) cursors.delete(row.id);
      Hooks.callAll("cyberpunk.tapCursor");
    }
  });

  function receive(next, actorId) {
    if (!actorId || (next && next.actorId !== actorId)) return;
    const snapshot = snapshots.get(actorId);
    if (next && !next.view && next.phase === snapshot?.phase) return;
    if (same(snapshot, next)) return;
    if (next) snapshots.set(actorId, next);
    else snapshots.delete(actorId);
    redraw();
  }

  function bindSocket() {
    game.socket.on(channel, (message, senderId) => {
      if (!message) return;
      if (!game.user.isGM && senderId === gm()?.id) {
        if (message.type === "state") receive(message.record, message.actorId ?? message.record?.actorId);
        if (message.type === "reply" && waiting.get(message.id)?.authority === senderId) {
          waiting.get(message.id).resolve(message);
        }
      }
      if (message.type !== "ask" || !authority() || typeof message.id !== "string" || message.id.length > 32) return;
      const user = game.users.get(senderId);
      if (!user?.active || user.isGM) return;
      void serial(async () => {
        let response;
        try { response = { value: await handle(user, message.input) }; }
        catch (error) { response = { error: error.message }; }
        send({ type: "reply", id: message.id, ...response }, user.id);
      }).catch(console.error);
    });
  }
  if (game.ready) bindSocket();
  else Hooks.once("ready", bindSocket);
  function invalidate(actor) {
    if (!game.user.isGM && snapshots.has(actor.id) && !owns(game.user, actor.id)) receive(null, actor.id);
    if (!unlocked()) return;
    for (const row of seats(room)) {
      if (row.actorId !== actor.id) continue;
      const user = game.users.get(row.playerId);
      if (!owns(user, actor.id)) {
        cursors.delete(row.id);
        if (user?.active) send({ type: "state", actorId: actor.id, record: null }, user.id);
      }
    }
    redraw();
  }
  Hooks.on("updateActor", invalidate);
  Hooks.on("deleteActor", invalidate);

  const updateRoom = (id, operation) => serial(async () => {
    insistUnlocked();
    if (!room || room.id !== id) throw Error("Допуск изменился. Открой карту заново.");
    await storeRecord(operation(room));
  });

  return {
    private: storedState,
    cursor: () => unlocked() ? cursors.get(selected()?.id) ?? null : null,
    cursors: () => unlocked() ? seats(room).filter(m => cursors.has(m.id))
      .map(m => ({ ...cursors.get(m.id), memberId: m.id, actorId: m.actorId, playerId: m.playerId })) : [],
    members: () => unlocked() ? seats(room) : [],
    groupId: () => unlocked() ? room?.id : null,
    select(id) {
      insistUnlocked();
      if (!seats(room).some(m => m.id === id && live(m))) throw Error("Участник ещё не вошёл или уже вышел.");
      focus = id;
      redraw();
    },
    invite(id, options) {
      return updateRoom(id, table => {
        validateOwner(options);
        return invite(table, { ...options, id: foundry.utils.randomID() });
      });
    },
    knowledge(id, ids, target, mode) {
      return updateRoom(id, table => shareNode(table, ids, target, mode));
    },
    revoke(id, memberId) {
      return updateRoom(id, table => removeMember(table, memberId));
    },
    entry(id, memberId, entryId) {
      return updateRoom(id, table => replaceMember(table, memberId, m => reviseStart(m, entryId)));
    },
    maps: () => unlocked() ? library.map(({ id, map }) => ({ id, name: map.name, size: map.nodes.length })) : [],
    loadMap(id) {
      insistUnlocked();
      const entry = library.find(row => row.id === id);
      if (!entry) throw Error("Выбери сохранённую карту.");
      return blueprint(entry.map, entry.entryId);
    },
    saveMap(map, entryId, replaceId) {
      const draft = blueprint(map, entryId);
      return serial(async () => {
        insistUnlocked();
        const previous = library.find(row => row.map.name === draft.map.name);
        if (previous?.id !== replaceId) throw Error("Карта с таким именем уже есть. Подтверди замену или измени название.");
        const id = previous?.id ?? foundry.utils.randomID();
        await storeRecord(room, [...library.filter(row => row.id !== id), { id, ...draft }]);
        return id;
      });
    },
    withdraw(id) {
      return updateRoom(room?.id, table => {
        if (!table.members.some(m => m.id === id && !m.session)) throw Error("Допуск уже изменился.");
        return removeMember(table, id);
      });
    },
    record: () => unlocked() ? selected() : null,
    player: actor => !actor.isToken && owns(game.user, actor.id) ? snapshots.get(actor.id) ?? null : null,
    unlocked,
    initialized: () => Boolean(envelope().data),
    unlock(value, create) {
      return serial(async () => {
        insistGM();
        const current = envelope();
        if (create === Boolean(current.data)) throw Error("Состояние хранилища изменилось. Открой окно заново.");
        const nextKey = await importTapMapKey(value);
        if (create) {
          const sealed = await sealTapWorld(nextKey, game.world.id, null);
          insistGM();
          if (envelope().data) throw Error("Хранилище уже создано.");
          await game.settings.set(moduleId, worldKey, sealed);
          unlockedData = sealed.data;
          room = null;
        } else {
          const table = readTable(await openTapWorld(nextKey, game.world.id, current));
          library = table.library;
          room = asTable(table.record);
          unlockedData = current.data;
        }
        key = nextKey;
        cursors.clear();
        announce(null);
        redraw();
      });
    },
    async request(input) {
      if (game.user.isGM) return serial(() => handle(game.user, input));
      const controller = gm();
      if (!controller) throw Error("Активный ГМ нужен для действий TAP.");
      const id = foundry.utils.randomID();
      let timeout;
      try {
        const response = new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(Error("ГМ не ответил. Сверь состояние на карте перед повтором.")), 8000);
          waiting.set(id, { resolve, authority: controller.id });
        });
        send({ type: "ask", id, input }, controller.id);
        const answer = await response;
        if (answer.error) throw Error(answer.error);
        if (input.op === "status" || input.op === "enter") receive(answer.value, input.actorId);
        return answer.value;
      } finally {
        clearTimeout(timeout);
        waiting.delete(id);
      }
    },
    start(args) {
      return serial(async () => {
        insistUnlocked();
        if (room && !finished(room)) throw Error("Сначала заверши текущий допуск TAP.");
        validateOwner(args);
        await storeRecord(asTable(publishTapEntry({ ...args, id: foundry.utils.randomID() })));
      });
    },
    replaceEntry(actorId, entryId) {
      const member = selected();
      return updateRoom(room?.id, table => {
        if (member?.actorId !== actorId) throw Error("Допуск для этого чарника отсутствует.");
        return replaceMember(table, member.id, row => reviseStart(row, entryId));
      });
    },
    edit(map, recordId, original) {
      return updateRoom(recordId, table => {
        if (original && !same(original, table.map)) throw Error("Карта уже изменилась. Отмени черновик и проверь правки.");
        return editTable(table, map);
      });
    },
  };
}
