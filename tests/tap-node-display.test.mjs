import test from "node:test";
import assert from "node:assert/strict";
import { chartGlyph, chartStrip, inspectTapBoard, layoutNodeBoard, nextMapId } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-display.mjs";
import { manualNodeMap } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-map.mjs";
import { setGate, editNodeSession, newNodeSession, nodeProjection, performNodeMove, recordNodeJournal } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-session.mjs";

const start = () => newNodeSession({ id: "s", actorId: "a", sysopId: "g", playerId: "p", map: manualNodeMap() });

test("the board positions remain anchored when another node becomes visible", () => {
  const before = start();
  const initial = nodeProjection(before);
  const initialLayout = layoutNodeBoard(initial.nodes, initial.edges, "entry");
  assert.deepEqual([...initialLayout.points.keys()].sort(), ["cctv", "entry"]);
  const after = nodeProjection(performNodeMove(before, "player", { to: "cctv" }).state);
  const revealed = layoutNodeBoard(after.nodes, after.edges, "entry", initialLayout.positions);
  for (const [id, point] of initialLayout.points) assert.deepEqual(revealed.points.get(id), point);
  assert.ok(revealed.points.has("guard"));
  assert.equal(revealed.points.has("secret"), false);
  assert.equal(new Set([...revealed.points.values()].map(point => JSON.stringify(point))).size, revealed.points.size);
});

test("inspection separates intent from movement and explains blocked actions without mutating the session", () => {
  const model = start(), state = nodeProjection(model);
  const preview = inspectTapBoard(state, "player", { kind: "node", id: "cctv" }, { strain: { value: 0, max: 10 } });
  assert.equal(preview.actions[0].label, "Перейти");
  assert.equal(model.positions.player, "entry");
  assert.equal(model.turn, undefined);
  const reached = nodeProjection(performNodeMove(model, "player", { to: "cctv" }).state);
  const selectedGate = inspectTapBoard(reached, "player", { kind: "edge", id: "security" }, {});
  assert.equal(selectedGate.actions.length, 0);
  assert.match(selectedGate.reason, /закрыт/);
  const returnTrip = inspectTapBoard(reached, "player", { kind: "node", id: "entry" }, { strain: { value: 8, max: 10 } });
  assert.deepEqual(returnTrip.actions.map(action => action.action), ["nodeMove"]);
  const observer = inspectTapBoard(reached, "player", { kind: "node", id: "guard" }, { block: "Только просмотр." });
  assert.equal(observer.reason, "Только просмотр.");
  assert.equal(observer.actions.length, 0);
  assert.ok(!JSON.stringify(observer).includes("secret"));
});

test("new IDs avoid collisions and the public journal leaves hidden edit details out", () => {
  assert.equal(nextMapId([{ id: "node-1" }, { id: "node-3" }], "node"), "node-2");
  const state = start(), draft = structuredClone(state.map);
  draft.nodes.find(node => node.id === "secret").reward = "private";
  const edited = recordNodeJournal(editNodeSession(state, draft), state);
  assert.equal(nodeProjection(edited).journal.length, 0);
  draft.nodes.find(node => node.id === "cctv").name = "Наблюдение";
  const disclosed = recordNodeJournal(editNodeSession(state, draft), state);
  assert.match(nodeProjection(disclosed).journal[0], /видимую часть/);
  assert.doesNotMatch(JSON.stringify(nodeProjection(disclosed)), /private/);
});

test("only explicit adjacent intent enables the strip, never inspection alone or stale intent", () => {
  const view = nodeProjection(start());
  const data = inspectTapBoard(view, "player", { kind: "node", id: "cctv" }, {});
  const strip = intent => chartStrip(data, "player", true, intent);
  assert.equal(strip(null).action, "Бросок");
  assert.equal(strip("other").move, null);
  assert.equal(strip("cctv").route, "access");
  assert.equal(strip("cctv").move.to, "cctv");
  assert.equal(strip("cctv").action, "Перейти");
  assert.deepEqual(strip("cctv").menuActions, []);
  assert.equal(chartStrip(data, "player", false, "cctv").action, null);
  assert.equal(chartStrip(data, "player", false, "cctv").move, null);
});

test("a known gate exposes rating and protection, manual GM change preserves intent but does not move", () => {
  const session = performNodeMove(start(), "player", { to: "cctv" }).state;
  session.map.edges.find(e => e.id === "security").protection = "mental";
  const caption = model => chartStrip(inspectTapBoard(nodeProjection(model), "player",
    { kind: "node", id: "guard" }, {}), "player", true, "guard");
  const strip = caption(session);
  assert.equal(strip.route, "security");
  assert.equal(strip.move, null);
  assert.equal(strip.action, "Бросок");
  assert.match(strip.description, /Гейт закрыт · 2 · ICE/);
  const gm = inspectTapBoard(nodeProjection(session, true), "sysop", { kind: "edge", id: "security" }, {});
  assert.deepEqual(chartStrip(gm, "sysop", true).menuActions.map(a => a.action), ["nodeGate", "nodeMove"]);
  assert.equal(chartStrip(gm, "sysop", true).move, null);
  const opened = setGate(session, "security", true);
  assert.equal(caption(opened).move.to, "guard");
  assert.equal(opened.positions.player, "cctv");
  assert.deepEqual(session.opened, []);
});

test("the scene uses public geometry only and the icon fallback is a fixed path", () => {
  const state = start();
  const before = nodeProjection(state);
  const hidden = structuredClone(state);
  hidden.map.nodes.find(n => n.id === "secret").name = "Сюрприз";
  hidden.map.nodes.find(n => n.id === "guard").flavor = "Невидимая пометка";
  hidden.positions.sysop = "secret";
  assert.deepEqual(nodeProjection(hidden), before);
  assert.equal(chartGlyph("node-9"), chartGlyph("__proto__"));
  assert.notEqual(chartGlyph("lock"), chartGlyph("open"));
  const gm = nodeProjection(state, true);
  const { points } = layoutNodeBoard(gm.nodes, gm.edges, "entry");
  assert.equal(new Set([...points.values()].map(point => JSON.stringify(point))).size, gm.nodes.length);
  assert.ok([...points.values()].every(p => p.x >= 10 && p.x <= 90 && p.y >= 15 && p.y <= 85));
});
