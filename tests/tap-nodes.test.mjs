import test from "node:test";
import assert from "node:assert/strict";
import { defenseRatings, generateNodeMap, manualNodeMap, mapDraft, parseNodeMap, validateNodeMap } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-map.mjs";
import { inspectTapBoard } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-display.mjs";
import { editNodeSession, newNodeSession, nodeProjection, performNodeMove, playerIntent, revealReward, setGate } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-session.mjs";
import { readTable } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-service.mjs";
import { newTapMapKey, importTapMapKey, sealTapWorld, openTapWorld } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-vault.mjs";

const start = map => newNodeSession({ id: "sw", actorId: "pc", sysopId: "npc", playerId: "owner", map });
const step = (state, to) => performNodeMove(state, "player", { to }).state;
const generated = () => generateNodeMap({ type: "corporate", difficulty: defenseRatings.corporate, size: 8, seed: "wolf-corp-08" });
const inspect = (state, id, role = "player") => inspectTapBoard(nodeProjection(state, role === "sysop"), role,
  { kind: "node", id }, { strain: { value: 4, max: 12 } });

test("map difficulty is inherited only on protected objectives and overrides survive serialization, including zero", () => {
  const map = generated();
  assert.deepEqual(defenseRatings, { public: 1, local: 2, corporate: 3, government: 4, military: 5 });
  assert.deepEqual(parseNodeMap(mapDraft(map)), map);
  const camera = map.nodes.find(row => row.id === "cctv");
  assert.equal(camera.check, "inherit");
  for (const invalid of [-1, 6, 1.5, null, "3", "no", true]) {
    camera.check = invalid;
    assert.throws(() => validateNodeMap(map), /сложность/);
  }
  camera.check = 0;
  assert.deepEqual(parseNodeMap(mapDraft(map)), map);
  const seen = nodeProjection(step(start(map), "cctv"));
  assert.equal(seen.nodes.find(row => row.id === "cctv").difficulty, 0);
  assert.equal(seen.edges.find(row => row.id === "security").rating, 3);
  assert.equal(seen.nodes.find(row => row.id === "guard").difficulty, undefined);
  assert.equal(seen.claims.length, 0);
  assert.equal(JSON.stringify(seen).includes(camera.reward), false);
});

test("manual format round trips and seeded generation keeps type, difficulty and size independent", () => {
  const manual = manualNodeMap();
  assert.deepEqual(parseNodeMap(mapDraft(manual)), manual);
  const options = { type: "corporate", difficulty: 2, size: 8, seed: "wolf-corp-08" };
  const map = generateNodeMap(options);
  assert.deepEqual(generateNodeMap(options), map);
  assert.equal(map.nodes.length, 8);
  assert.equal(map.edges.find(edge => edge.id === "security").rating, 2);
  assert.equal(generateNodeMap({ ...options, type: "military" }).nodes.length, 8);
  assert.equal(generateNodeMap({ ...options, difficulty: 4 }).edges.find(edge => edge.id === "security").rating, 4);
  assert.throws(() => parseNodeMap({ ...mapDraft(map), edges: "access | entry | cctv |" }), /достижимы/);
  assert.throws(() => parseNodeMap({ ...mapDraft(map), edges: mapDraft(map).edges + "\ndup | cctv | entry |" }), /дубли/);
});

test("the player projection omits hidden nodes, seed, rewards and undiscovered SysOp coordinates", () => {
  const map = generateNodeMap({ type: "corporate", difficulty: 2, size: 8, seed: "secret-seed" });
  const state = start(map);
  assert.equal(nodeProjection(state).positions.sysop, null);
  assert.equal(nodeProjection(state, true).positions.sysop, "guard");
  assert.equal(nodeProjection(state, true).nodes.find(node => node.id === "secret").known, false);
  const publicJson = JSON.stringify(nodeProjection(state));
  assert.doesNotMatch(publicJson, /секретный архив|Секретные документы|secret-seed|vault|guard|Шлюз/);
  const changed = structuredClone(map);
  changed.nodes.find(node => node.id === "secret").reward = "replacement";
  assert.deepEqual(nodeProjection(editNodeSession(state, changed)), nodeProjection(state));
});

test("intent is limited to neighboring known nodes, including a locked gate; no position or reward changes", () => {
  const state = step(start(generated()), "cctv");
  const old = structuredClone(state);
  assert.deepEqual(playerIntent(state, "guard"), { from: "cctv", to: "guard", edge: "security", blocked: true });
  for (const id of ["secret", "cctv", null, "absent"]) assert.equal(playerIntent(state, id), null);
  assert.deepEqual(state, old);
  assert.throws(() => step(state, "guard"), /закрыт/);
  assert.deepEqual(state, old);
  assert.equal(state.claims.length, 0);
});

test("no turn, initiative, check or strain limit on consecutive moves in either direction", () => {
  let state = start(generated());
  for (let i = 0; i < 10; i++) state = step(state, i % 2 ? "entry" : "cctv");
  assert.equal(state.positions.player, "entry");
  assert.equal(state.turn, undefined);
  assert.equal(state.claims.length, 0);
  assert.equal(state.seen.includes("secret"), false);
  assert.throws(() => step(state, "lift"), /соседний/);
});

test("the GM can open and close a gate independently; a SysOp move never implicitly opens it", () => {
  const state = step(start(generated()), "cctv");
  const there = performNodeMove(state, "sysop", { to: "cctv" }).state;
  assert.throws(() => step(there, "guard"), /закрыт/);
  const open = setGate(there, "security", true);
  assert.deepEqual(there.positions, open.positions);
  assert.equal(setGate(open, "security", true), open);
  const behind = step(open, "guard");
  assert.equal(behind.claims.length, 0);
  const closed = setGate(behind, "security", false);
  assert.throws(() => step(closed, "cctv"), /закрыт/);
  assert.equal(inspect(closed, "cctv").actions.length, 0);
  assert.ok(inspect(closed, "cctv", "sysop").actions.some(row => row.action === "nodeGate") === false);
  assert.ok(inspect(closed, "guard", "sysop").actions.some(row => row.action === "nodeGate"));
});

test("GM descriptions and ICE variants round trip and only travel with visible entries", () => {
  const map = generated();
  Object.assign(map.nodes[1], { flavor: "Синий след | за стеклом", protection: "mental", check: 1 });
  Object.assign(map.edges[1], { flavor: "Три буквы", protection: "password" });
  Object.assign(map.nodes[3], { flavor: "скрыто", protection: "physical" });
  assert.deepEqual(parseNodeMap(mapDraft(map)), map);
  const first = start(map);
  const view = JSON.stringify(nodeProjection(first));
  assert.match(view, /ментальный урон.*Синий след/);
  assert.doesNotMatch(view, /скрыто|Три буквы|физический урон|Пароль/);
  const at = step(first, "cctv");
  const guard = inspect(at, "guard");
  assert.equal(guard.gate.flavor, "Пароль · Три буквы");
  assert.equal(guard.gate.rating, 3);
  assert.equal(guard.actions.length, 0);
  assert.equal(inspect(at, "cctv").actions.length, 0);
});

test("narrative results are private until explicit GM release, repeat and map edits preserve claims", () => {
  const model = start(manualNodeMap());
  assert.throws(() => revealReward(model, "cctv"), /посетил/);
  const at = step(model, "cctv");
  assert.equal(at.claims.length, 0);
  assert.equal(nodeProjection(at).nodes[1].reward, undefined);
  const shown = revealReward(at, "cctv");
  assert.equal(revealReward(shown, "cctv"), shown);
  const draft = structuredClone(shown.map);
  draft.nodes[1].reward = "private revision";
  const revised = editNodeSession(shown, draft);
  assert.deepEqual(revised.claims, shown.claims);
  assert.doesNotMatch(JSON.stringify(nodeProjection(revised)), /private revision/);
});

test("a previous encrypted game restores with the same key and ignores old resource locks", async () => {
  const state = step(start(manualNodeMap()), "cctv");
  const turn = { role: "sysop", moves: 2, acted: true };
  const old = { session: { ...state, turn, access: [{ id: "cctv", name: "Old", reward: "Previous access" }] } };
  const secret = newTapMapKey();
  const sealed = await sealTapWorld(await importTapMapKey(secret), "swtest", old);
  const table = readTable(await openTapWorld(await importTapMapKey(secret), "swtest", sealed));
  assert.deepEqual(table.library, []);
  assert.deepEqual(table.record, old);
  assert.equal(nodeProjection(table.record.session).turn, undefined);
  assert.deepEqual(step(table.record.session, "entry").turn, turn);
  assert.equal(revealReward(table.record.session, "cctv").claims[0].reward, "Previous access");
});

test("short improvised maps are connected, deterministic and may have no rewards", () => {
  for (let size = 3; size <= 9; size++) {
    const params = { type: "local", size, difficulty: 4, seed: "on-demand" };
    const map = generateNodeMap(params);
    assert.deepEqual(map, generateNodeMap(params));
    assert.equal(map.nodes.length, size);
    for (const row of map.nodes) row.reward = "";
    assert.equal(validateNodeMap(map), map);
  }
});

test("unseen gate changes stay private and reusing a gate ID does not unlock a different passage", () => {
  const state = start(generated());
  assert.deepEqual(nodeProjection(state), nodeProjection(setGate(state, "vault", true)));
  const at = setGate(step(state, "cctv"), "security", true);
  const draft = structuredClone(at.map);
  draft.edges.find(edge => edge.id === "security").from = "entry";
  assert.deepEqual(editNodeSession(at, draft).opened, []);
});
