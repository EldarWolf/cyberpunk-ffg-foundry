import test from "node:test";
import assert from "node:assert/strict";
import { manualNodeMap, mapDraft, parseNodeMap, validateNodeMap } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-map.mjs";
import { dragPoint, layoutNodeBoard, positionDraft } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-display.mjs";
import { editNodeSession, newNodeSession, nodeProjection, performNodeMove, setGate } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-session.mjs";
import { blueprint } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-service.mjs";
const scene = (map = manualNodeMap()) => newNodeSession({ map, id:"r", actorId:"A", playerId:"a" });
const move = (s, to) => performNodeMove(s, "player", { to }).state;

test("draft coordinates in plane units survive zoom, cancel, save and projection without moving a pawn", () => {
  const state = setGate(move(scene(), "cctv"), "security", true);
  const old = structuredClone(state), { map } = state;
  const { points } = layoutNodeBoard(map.nodes, map.edges, map.start);
  const start = points.get("cctv"), point = dragPoint(start, 65, 50, 1000, 500);
  assert.deepEqual(point, dragPoint(start, 130, 100, 2000, 1000));
  const draft = positionDraft(map, points, "cctv", point);
  assert.deepEqual(state, old);
  assert.deepEqual(parseNodeMap(mapDraft(draft)), draft);
  const applied = editNodeSession(state, blueprint(draft, map.start).map);
  assert.deepEqual(applied.positions, old.positions);
  assert.deepEqual(applied.opened, ["security"]);
  assert.deepEqual(applied.map.edges, old.map.edges);
  assert.deepEqual(nodeProjection(applied).nodes.find(n=>n.id==="cctv").point, point);
  assert.equal(move(applied,"guard").positions.player, "guard");
  draft.nodes[1].point.x = Infinity;
  assert.throws(() => validateNodeMap(draft), /Позиция/);
});

test("rerouting a GM gate resets only its opening, disconnected or duplicate edges fail atomically", () => {
  const state = setGate(setGate(move(scene(), "cctv"), "security", true),"vault",true);
  const draft = structuredClone(state.map);
  draft.edges[1].from = "entry";
  assert.deepEqual(editNodeSession(state, draft).opened, ["vault"]);
  draft.edges[1].to = "cctv";
  assert.throws(() => editNodeSession(state, draft), /дубли/);
  draft.edges.splice(1,1);
  assert.throws(() => editNodeSession(state, draft), /достижимы/);
  assert.deepEqual(state.opened, ["security","vault"]);
});


import { assignKnowledge, resolvePlayerNode, recordNodeJournal, revealReward } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-session.mjs";
const record = (state, next) => recordNodeJournal(next, state);
test("three knowledge levels redact string IDs, incidents, awards, portrait hints and historical text before delivery", () => {
  const state = scene();
  Object.assign(state.map.nodes[1], { name:"ЛИЛИЯ", check:4, scout:3, flavor:"ПАРЧА", protection:"firewall", reward:"РУБИН" });
  Object.assign(state.map.edges[0], { rating:5, flavor:"ХРУСТАЛЬ", protection:"authorization" });
  state.opened = ["access"];
  const entered = record(state, move(state,"cctv"));
  const granted = record(entered, revealReward(entered,"cctv"));
  const left = record(granted, move(granted,"entry"));
  left.journal.push("Старая строка ГМа");
  const masked = record(left, assignKnowledge(left,"cctv","masked"));
  const view = nodeProjection(masked);
  const mystery = view.nodes.find(n=>n.masked);
  assert.equal(mystery.name,"?");
  assert.equal(resolvePlayerNode(masked,mystery.id),"cctv");
  assert.equal(resolvePlayerNode(masked,"cctv"), undefined);
  assert.equal(view.edges[0].open,true);
  assert.equal(view.edges[0].rating,undefined);
  assert.equal(view.claims.length,0);
  assert.doesNotMatch(JSON.stringify(view), /cctv|security|access|ЛИЛИЯ|ПАРЧА|ХРУСТАЛЬ|РУБИН|Старая строка|Файервол|Авторизация|scout/);
  const hidden = assignKnowledge(masked,"cctv","hidden");
  assert.equal(nodeProjection(hidden).edges.length,0);
  assert.equal(nodeProjection(hidden).nodes.length,view.nodes.length-1);
  assert.doesNotMatch(JSON.stringify(nodeProjection(hidden)),/cctv|ЛИЛИЯ|ПАРЧА|РУБИН/);
  assert.throws(()=>move(hidden,"cctv"));
  const revealed = nodeProjection(assignKnowledge(hidden,"cctv","known"));
  assert.equal(revealed.claims[0].reward,"РУБИН");
  assert.match(revealed.nodes[1].flavor,/Файервол/);
  assert.equal(revealed.nodes[1].scout,undefined);
  assert.equal(nodeProjection(masked,true).nodes[1].scout,3);
  assert.deepEqual(parseNodeMap(mapDraft(state.map)),state.map);
});

test("distant manual disclosure makes no visit and never discloses a neighbour or reward", () => {
  const state = scene();
  const masked = assignKnowledge(state,"research","masked");
  const result = assignKnowledge(masked,"research","known");
  assert.deepEqual(result.visited,["entry"]);
  assert.deepEqual(result.seen,["entry","cctv","research"]);
  assert.deepEqual(nodeProjection(result).claims,[]);
  assert.equal(nodeProjection(result).edges.length,1);
  assert.throws(()=>assignKnowledge(result,"entry","hidden"), /позицию/);
  assert.throws(()=>assignKnowledge(state, "unknown","known"));
  const changed = structuredClone(state.map);
  changed.nodes[0].scout=6;
  assert.throws(()=>validateNodeMap(changed),/разведки/);
});


import { asTable, compactTable, current, editTable, finishTable, invite, joinTable, removeMember,
  replaceMember, shareNode, sharedAction, writeMember } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-table.mjs";
const group = () => {
  const session = scene();
  const old = { id:"r", playerId:"a", actorId:"A", map:session.map, entryId:"entry", session };
  return joinTable(invite(asTable(old), { id:"s", actorId:"B", playerId:"b", entryId:"lift" }), "s");
};
test("shared map restores the legacy first seat and several independent late entries", () => {
  const room = group();
  assert.throws(()=>invite(room,{id:"extra", actorId:"A", playerId:"a",entryId:"guard"}),/уже/);
  const a = current(room,"r"), b = current(room,"s");
  assert.notDeepEqual(a.session.seen,b.session.seen);
  assert.throws(()=>shareNode(room, "all","entry","hidden"), /позицию/);
  const changed = shareNode(shareNode(room,["s"],"research","masked"),["r"],"research","known");
  assert.equal(nodeProjection(current(changed,"s").session).nodes.find(n=>n.masked).name,"?");
  assert.equal(nodeProjection(current(changed,"r").session).nodes.find(n=>n.id==="research").completed,false);
  const late = invite(changed, {id:"t",playerId:"a",actorId:"C",entryId:"cctv"});
  const open = sharedAction(late,{op:"gate",target:"security",open:true});
  const moved = sharedAction(open,{op:"move",from:"guard",to:"lift"});
  const all = joinTable(moved,"t");
  assert.ok(all.members.every(m=>m.session.positions.sysop==="lift" && m.session.opened.includes("security")));
  assert.deepEqual(all.members.map(m=>m.session.positions.player),["entry","lift","cctv"]);
  const packed=JSON.stringify(compactTable(all));
  assert.equal(packed.match(/"edges"/g).length,1);
  const restored = asTable(JSON.parse(packed));
  assert.deepEqual(restored.members.map(m=>nodeProjection(m.session)),all.members.map(m=>nodeProjection(m.session)));
  const departed=finishTable(restored,"r");
  assert.equal(current(departed).id,"s");
  const remaining=removeMember(departed,"s");
  assert.equal(current(remaining).id,"t");
  assert.equal(current(remaining).session.done,false);
  assert.equal(current(remaining).session.positions.player,"cctv");
});
test("no partial edit can orphan a second participant or transfer an opening to a new route", () => {
  const room=sharedAction(group(),{op:"gate",target:"security",open:true});
  const draft=structuredClone(room.map);
  draft.edges[1].from="entry";
  const changed=editTable(room,draft);
  assert.ok(changed.members.every(m=>!m.session.opened.length));
  draft.nodes=draft.nodes.filter(n=>n.id!=="lift");
  draft.edges=draft.edges.filter(e=>e.to!=="lift").map(e=>e.from==="lift"?{...e,from:"guard"}:e);
  assert.throws(()=>editTable(room,draft),/входа|занятый/);
  assert.ok(room.members.every(m=>m.session.opened.includes("security")));
  const synced=shareNode(room,"all","secret","known");
  assert.ok(synced.members.every(m=>m.session.seen.includes("secret")));
  assert.ok(!synced.members[0].session.seen.includes("research"));
});

import { draftView } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-window.mjs";
test("draft and commit agree when an open gate moves, changes rating or replaces a free path", () => {
  const state = setGate(move(scene(), "cctv"), "security", true);
  const draft = structuredClone(state.map);
  const preview = () => draftView(draft, nodeProjection(state, true)).edges.map(e => e.open);
  const applied = () => nodeProjection(editNodeSession(state, draft), true).edges.map(e => e.open);
  draft.edges[1].rating = 4;
  assert.equal(preview()[1], true);
  assert.deepEqual(preview(), applied());
  draft.edges[1].from = "entry";
  assert.equal(preview()[1], false);
  assert.deepEqual(preview(), applied());
  draft.edges[0].rating = 1;
  assert.equal(preview()[0], false);
  assert.deepEqual(preview(), applied());
  assert.deepEqual(state.opened, ["security"]);
});

import { linkButtons } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-display.mjs";
test("CCTV to lift stays clickable after a node drag places a third marker across its midpoint", () => {
  const map = manualNodeMap();
  const { points } = layoutNodeBoard(map.nodes, map.edges, map.start);
  points.set("cctv",{x:27.97,y:69.83});
  const edges = [...map.edges,{id:"extra",from:"cctv",to:"lift"}];
  const buttons = linkButtons(points,edges);
  const target=buttons.get("extra");
  // The new free link is 28px and a node is 68px. Test their actual hit boxes.
  for (const p of points.values()) assert.ok(Math.abs(target.x-p.x)*7.4>48 || Math.abs(target.y-p.y)*4.25>48);
  for (const [id,p] of buttons) if(id!=="extra") assert.ok(Math.abs(target.x-p.x)*7.4>40 || Math.abs(target.y-p.y)*4.25>28);
  assert.equal(buttons.get("security").x, (points.get("cctv").x + points.get("guard").x)/2);
  assert.deepEqual(buttons,linkButtons(points,edges));
});
