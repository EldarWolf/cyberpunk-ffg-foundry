import { changeTapEntry, enterTapRecord, publishTapEntry } from "./tap-node-admission.mjs";
import { assignKnowledge, editNodeSession, retainedGates, performNodeMove, recordNodeJournal, setGate } from "./tap-node-session.mjs";
import { validateNodeMap } from "./tap-node-map.mjs";

// A seat is a specific user + actor invitation, with a unique continuation ID.
// Reuse the single-seat reducers, but persist the map, gate set and SysOp only once.
export const pair = row => row.playerId + "/" + row.actorId;
export const live = row => Boolean(row.session && !row.session.done);
export const finished = table => table?.members.every(row => row.session?.done);
export function current(table, id) {
  const members = table?.members ?? [];
  const active = members.filter(live);
  const candidates = active.length ? active : members.filter(row => !row.session);
  return candidates.find(row => row.id === id) ?? candidates[0] ?? members[0] ?? null;
}

export function asTable(row) {
  if (!row) return null;
  if (row.format === "seats-1") {
    return { ...row, members: row.members.map(member => {
      if (member.session?.done) return member;
      const session = member.session && { ...member.session, map: row.map, opened: row.opened,
        positions: { player: member.session.positions.player, sysop: row.sysop } };
      return { ...member, map: row.map, session };
    }) };
  }
  return { format: "seats-1", id: row.id, map: row.map, members: [row],
    sysop: row.session?.positions.sysop ?? row.map.sysop, opened: row.session?.opened ?? [] };
}

export function compactTable(table) {
  if (!table) return null;
  return { ...table, members: table.members.map(row => {
    // A departed player's final journal and map must not track later edits.
    if (row.session?.done) return row;
    const { map, session, ...meta } = row;
    if (!session) return { ...meta, session: null };
    const { map: layout, opened, positions, ...local } = session;
    return { ...meta, session: { ...local, positions: { player: positions.player } } };
  }) };
}

export function invite(table, options) {
  if (finished(table)) throw Error("Сеанс уже завершён.");
  const row = publishTapEntry({ ...options, map: table.map });
  if (table.members.some(m => m.id === row.id || pair(m) === pair(row))) throw Error("Этот участник уже добавлен.");
  return { ...table, members: [...table.members, row] };
}

export function replaceMember(table, id, callback) {
  if (!table?.members.some(m => m.id === id)) throw Error("Допуск уже изменился.");
  return { ...table, members: table.members.map(row => row.id === id ? callback(row) : row) };
}

export function removeMember(table, id) {
  if (!table?.members.some(m => m.id === id)) throw Error("Допуск уже изменился.");
  const members = table.members.filter(row => row.id !== id);
  return members.length ? { ...table, members } : null;
}

export function joinTable(table, id) {
  return replaceMember(table, id, row => {
    if (row.session) return row;
    let state = { ...enterTapRecord(row).session, opened: table.opened,
      positions: { player: row.entryId, sysop: table.sysop } };
    for (const setting of row.pending ?? []) state = assignKnowledge(state, setting.id, setting.mode);
    const { pending, ...member } = row;
    return { ...member, session: recordNodeJournal(state) };
  });
}

export function reviseStart(row, entryId) {
  if (row.pending?.some(n => n.id === entryId && n.mode === "hidden")) throw Error("Сначала обнаружь стартовый узел.");
  return changeTapEntry(row, entryId);
}

export function writeMember(row, state) {
  return { ...row, session: recordNodeJournal(state, row.session) };
}

export function shareNode(table, ids, target, mode) {
  const selected = ids === "all" ? table.members.filter(r => !r.session?.done).map(r => r.id) : ids;
  if (!Array.isArray(selected) || !selected.length || !table.map.nodes.some(n => n.id === target)
    || !["known","hidden","masked"].includes(mode)) throw Error("Выбери узел и получателя.");
  return [...new Set(selected)].reduce((draft, id) => replaceMember(draft, id, row => {
    if (row.session?.done) throw Error("Участник уже вышел.");
    if (row.session) return writeMember(row, assignKnowledge(row.session, target, mode));
    if (row.entryId === target && mode === "hidden") throw Error("Сначала измени точку входа.");
    return { ...row, pending: [...(row.pending ?? []).filter(n => n.id !== target), { id: target, mode }] };
  }), table);
}

export function sharedAction(table, input) {
  const members = table.members.map(row => {
    if (!live(row)) return row;
    const state = input.op === "gate" ? setGate(row.session, input.target, input.open)
      : performNodeMove(row.session, "sysop", input).state;
    return state === row.session ? row : writeMember(row, state);
  });
  const first = members.find(live)?.session;
  if (!first) throw Error("В сеансе нет активных участников.");
  return { ...table, members, opened: first.opened, sysop: first.positions.sysop };
}

export function editTable(table, draft) {
  validateNodeMap(draft);
  if (finished(table)) throw Error("Сеанс завершён.");
  const members = table.members.map(row => {
    if (row.session?.done) return row;
    const next = { ...row, map: draft };
    if (!draft.nodes.some(n => n.id === row.entryId)) throw Error("Назначь участникам существующие точки входа.");
    if (!row.session) return { ...next, pending: row.pending?.filter(p => draft.nodes.some(n => n.id === p.id)) };
    return writeMember(next, editNodeSession(row.session, draft));
  });
  const active = members.find(live)?.session;
  if (!active && !draft.nodes.some(n => n.id === table.sysop)) throw Error("Сисоп занимает удаляемый узел.");
  const opened = active?.opened ?? retainedGates(table.map, draft, table.opened);
  return { ...table, map: draft, members, opened };
}

export function finishTable(table, seat) {
  const leave = row => {
    if (!live(row)) return row;
    const text = seat ? "Игрок вышел из сеанса." : "ГМ завершил сеанс.";
    return writeMember(row, { ...row.session, notice: text, event: { text, ids: [] }, done: true });
  };
  return seat ? replaceMember(table, seat, leave)
    : { ...table, members: table.members.filter(row => row.session).map(leave) };
}
