import { neighbors, nodeDifficulty, protectionText, validateNodeMap } from "./tap-node-map.mjs";

const open = (state, edge) => edge.rating === null || state.opened.includes(edge.id);
const node = (state, id) => state.map.nodes.find(entry => entry.id === id);
const pending = (state, id) => state.access?.find(item => item.id === id);
const awarded = (state, id) => state.claims.some(item => item.id === id);

function visit(state, id) {
  state.seen = [...new Set([...state.seen, id, ...neighbors(state.map, id).map(row => row.to).filter(to => !state.hidden?.includes(to))])];
  if (!state.visited.includes(id)) state.visited.push(id);
}

export function newNodeSession({ id, actorId, sysopId = null, playerId, map, entryId = map.start }) {
  validateNodeMap(map);
  if (!id || !actorId || !playerId || actorId === sysopId) throw Error("Выбери персонажа и владельца.");
  const state = {
    id, actorId, sysopId, playerId, map, entryId, positions: { player: entryId, sysop: map.sysop },
    seen: [], visited: [], claims: [], opened: [], done: false, notice: "",
  };
  if (!node(state, entryId)) throw Error("Узел входа отсутствует на карте.");
  visit(state, entryId);
  return state;
}

const mask = (state, id) => state.masks?.find(m => m.id === id);
const known = (state, id) => state.seen.includes(id) && !mask(state, id);
const publicId = (state, id) => mask(state, id)?.key ?? id;

export function resolvePlayerNode(state, key) {
  return state.seen.find(id => publicId(state, id) === key);
}

export function assignKnowledge(state, id, mode) {
  if (!node(state, id) || !["hidden", "masked", "known"].includes(mode)) throw Error("Проверь узел и уровень видимости.");
  if (mode === "hidden" && id === state.positions.player) throw Error("Нельзя скрыть текущую позицию участника.");
  const seen = new Set(state.seen), hidden = new Set(state.hidden);
  const masks = (state.masks ?? []).filter(m => m.id !== id);
  if (mode === "hidden") { seen.delete(id); hidden.add(id); }
  else {
    hidden.delete(id);
    seen.add(id);
    if (mode === "masked") masks.push(mask(state, id) ?? { id, key: "~" + crypto.randomUUID() });
  }
  const next = { ...state, seen: [...seen], hidden: [...hidden], masks };
  // No visit(), reward or adjacent exploration on manual disclosure.
  if (state.seen.includes(id) || mode !== "hidden") {
    next.mapNotice = "ГМ изменил видимую часть карты.";
    next.event = { text: mode === "hidden" ? "Узел скрыт." : mode === "masked" ? "Обнаружен неизвестный узел."
      : "Открыт узел «" + node(state, id).name + "».", ids: mode === "known" ? [id] : [] };
  }
  return next;
}

export function nodeProjection(state, full = false) {
  if (!state) return null;
  const shown = new Set(full ? state.map.nodes.map(entry => entry.id) : state.seen);
  const key = id => full ? id : publicId(state, id);
  const nodes = state.map.nodes.filter(entry => shown.has(entry.id)).map(entry => {
    const id = entry.id;
    const point = entry.point && { x: entry.point.x, y: entry.point.y };
    const position = { ...(point && { point }), player: state.positions.player === id };
    if (!full && mask(state, id)) {
      return { id: key(id), name: "?", masked: true, known: false, ...position };
    }
    return {
      id, name: entry.name, known: state.seen.includes(id), visited: state.visited.includes(id), ...position,
      sysop: state.positions.sysop === id, difficulty: nodeDifficulty(state.map, entry) ?? undefined,
      flavor: protectionText(entry), completed: awarded(state, id),
      ...(full ? { reward: pending(state, id)?.reward || entry.reward, scout: entry.scout,
        maskedForPlayer: Boolean(mask(state, id)) } : {}),
    };
  });
  const edges = state.map.edges.filter(edge => shown.has(edge.from) && shown.has(edge.to)).map(edge => {
    const from = key(edge.from), to = key(edge.to);
    if (from !== edge.from || to !== edge.to) {
      // Only show a traversable path or a barrier. No semantic identifier, lock type or rating.
      return { id: "~" + from + ":" + to, from, to, open: open(state, edge), masked: true };
    }
    return { id: edge.id, from, to, rating: edge.rating, flavor: protectionText(edge), open: open(state, edge) };
  });
  // Raw legacy strings and notices have no provenance. Only a GM may see those.
  const history = (state.events ?? []).filter(event => event.ids.every(id => known(state, id))).map(event => event.text);
  const journal = full ? state.journal ?? [] : history;
  return {
    id: state.id, actorId: state.actorId, playerId: state.playerId, name: state.map.name, type: state.map.type,
    nodes, edges, fog: state.map.nodes.length - nodes.length,
    exit: full || known(state, state.map.exit) ? state.map.exit : null,
    positions: { player: key(state.positions.player), sysop: full || known(state, state.positions.sysop) ? state.positions.sysop : null },
    notice: full ? state.notice : journal.at(-1) ?? "",
    mapNotice: full ? state.mapNotice : state.mapNotice ? "ГМ изменил видимую часть карты." : undefined,
    claims: full ? state.claims : state.claims.filter(c => known(state, c.id)).map(({ id, name, reward }) => ({ id, name, reward })),
    journal, done: state.done,
  };
}

export function recordNodeJournal(state, previous) {
  const events = [...(state.events ?? [])];
  const journal = [...(state.journal ?? [])];
  const event = state.event ?? (state.mapNotice && state.mapNotice !== previous?.mapNotice
    ? { ids: [], text: "ГМ изменил видимую часть карты." } : null);
  if (event) {
    events.push(event);
    journal.push(event.text);
  }
  const { event: consumed, ...rest } = state;
  return { ...rest, events: events.slice(-16), journal: journal.slice(-16) };
}

// Draft preview and commit carry forward only the very same gate.
export function retainedGates(original, draft, opened) {
  const prior = new Map(original.edges.filter(e => e.rating !== null).map(e => [e.id, e]));
  return opened.filter(id => {
    const old = prior.get(id);
    return old && draft.edges.some(e => e.id === id && e.rating !== null && old.from === e.from && old.to === e.to);
  });
}

export function editNodeSession(state, map) {
  validateNodeMap(map);
  if (map.start !== state.map.start || map.sysop !== state.map.sysop || map.exit !== state.map.exit) {
    throw Error("В активном сеансе входы и выход уже закреплены.");
  }
  const ids = new Set(map.nodes.map(entry => entry.id));
  if (![...state.seen, ...Object.values(state.positions)].every(id => ids.has(id))) {
    throw Error("Нельзя удалить разведанный или занятый узел.");
  }
  const opened = retainedGates(state.map, map, state.opened);
  const next = { ...state, map, opened };
  // Pure geometry edits and changes to other objectives must not expand anyone's fog.
  const before = neighbors(state.map, state.positions.player).map(row => row.to);
  const added = neighbors(map, state.positions.player).map(row => row.to)
    .filter(id => !before.includes(id) && !state.hidden?.includes(id));
  if (added.length) next.seen = [...new Set([...state.seen, ...added])];
  if (JSON.stringify(nodeProjection(state)) !== JSON.stringify(nodeProjection(next))) next.mapNotice = "ГМ изменил видимую часть карты.";
  return next;
}

function adjacent(state, role, to) {
  return neighbors(state.map, state.positions[role]).find(row => row.to === to);
}

// A cursor is transient, never part of a world save or the player projection.
export function playerIntent(state, to) {
  if (!state || state.done || !to || !state.seen.includes(to)) return null;
  const link = adjacent(state, "player", to);
  if (!link) return null;
  return { from: state.positions.player, to, edge: link.edge.id, blocked: !open(state, link.edge) };
}

export function performNodeMove(state, role, { to, from }) {
  if (state.done || !["player", "sysop"].includes(role)) throw Error("Сеанс недоступен.");
  if (from !== undefined && from !== state.positions[role]) throw Error("Позиция уже изменилась.");
  const link = adjacent(state, role, to);
  if (!link || (role === "player" && !state.seen.includes(to))) throw Error("Выбери соседний узел.");
  if (role === "player" && !open(state, link.edge)) throw Error("Гейт закрыт. ГМ может открыть его после решения за столом.");
  const next = structuredClone(state);
  next.positions[role] = to;
  if (role === "player") {
    visit(next, to);
    next.notice = "Игрок перешёл в узел «" + node(next, to).name + "».";
    next.event = known(state, to) ? { ids: [to], text: next.notice } : { ids: [], text: "Переход в неизвестный узел." };
  } else if (known(state, to)) {
    next.notice = "Сисоп в узле «" + node(next, to).name + "».";
    next.event = { ids: [to], text: next.notice };
  } else if (known(state, state.positions.sysop)) {
    next.notice = "Сисоп скрылся из виду.";
    next.event = { ids: [], text: next.notice };
  }
  return { state: next };
}

export function setGate(state, id, value) {
  const edge = state.map.edges.find(entry => entry.id === id);
  if (state.done || !edge || edge.rating === null || typeof value !== "boolean") throw Error("Выбери гейт.");
  if (open(state, edge) === value) return state;
  const opened = value ? [...state.opened, id] : state.opened.filter(item => item !== id);
  const next = { ...state, opened };
  if (known(state, edge.from) && known(state, edge.to)) {
    next.notice = (value ? "Открыт" : "Закрыт") + " гейт «" + node(state, edge.from).name + " ↔ " + node(state, edge.to).name + "».";
    next.event = { ids: [edge.from, edge.to], text: next.notice };
  }
  return next;
}

export function revealReward(state, id) {
  const entry = node(state, id);
  if (state.done || !entry || !state.visited.includes(id)) throw Error("Игрок ещё не посетил узел.");
  if (!known(state, id)) throw Error("Сначала раскрой узел участнику.");
  if (awarded(state, id)) return state;
  const prior = pending(state, id);
  const reward = prior?.reward || entry.reward;
  if (!reward) throw Error("Для узла не задан результат.");
  const claim = { id, name: prior?.name || entry.name, reward };
  const notice = "В журнале новый результат · " + claim.name;
  return { ...state, claims: [...state.claims, claim], notice, event: { ids: [id], text: notice } };
}
