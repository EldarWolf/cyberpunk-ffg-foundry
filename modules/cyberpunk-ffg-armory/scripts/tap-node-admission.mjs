import { validateNodeMap } from "./tap-node-map.mjs";
import { newNodeSession, nodeProjection } from "./tap-node-session.mjs";

function requireEntry(map, entryId) {
  if (!map.nodes.some(node => node.id === entryId)) throw Error("Выбери действующий узел входа на карте.");
}

export function publishTapEntry({ id, map, entryId, actorId, playerId, sysopId = null }) {
  validateNodeMap(map);
  requireEntry(map, entryId);
  if (!id || !actorId || !playerId || actorId === sysopId) {
    throw Error("Выбери персонажа и владельца.");
  }
  return { id, map, entryId, actorId, playerId, sysopId, session: null };
}

export function changeTapEntry(record, entryId) {
  requireEntry(record.map, entryId);
  return { ...record, entryId };
}

export function enterTapRecord(record) {
  return record.session ? record : { ...record, session: newNodeSession(record) };
}

export function playerTapView(record, userId, actorId, owner, includeMap = false) {
  if (!record || userId !== record.playerId || actorId !== record.actorId || !owner) return null;
  const phase = !record.session ? "offered" : record.session.done ? "ended" : "entered";
  return { actorId, phase, view: includeMap ? nodeProjection(record.session) : null };
}
