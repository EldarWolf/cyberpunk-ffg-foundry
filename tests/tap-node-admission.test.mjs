import test from "node:test";
import assert from "node:assert/strict";
import { changeTapEntry, enterTapRecord, playerTapView, publishTapEntry } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-admission.mjs";
import { manualNodeMap, generateNodeMap } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-map.mjs";
import { nodeProjection, performNodeMove } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-session.mjs";
import { newTapMapKey, importTapMapKey, sealTapWorld, openTapWorld } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-vault.mjs";
import { registerTapNodeService } from "../modules/cyberpunk-ffg-armory/scripts/tap-node-service.mjs";

const publish = (map, entryId = map.start) => publishTapEntry({
  id: "session", actorId: "hacker", playerId: "owner", sysopId: "sysop", first: "player", encounter: null, map, entryId,
});
const ownerView = (record, includeMap = true) => playerTapView(record, "owner", "hacker", true, includeMap);

test("TAP admission reveals no map before entry and is bound to the exact user and actor ownership", () => {
  assert.equal(ownerView(null), null);
  const record = publish(manualNodeMap());
  assert.deepEqual(ownerView(record), { actorId: "hacker", phase: "offered", view: null });
  const ongoing = enterTapRecord(record);
  assert.equal(playerTapView(ongoing, "other-owner", "hacker", true, true), null);
  assert.equal(playerTapView(ongoing, "owner", "hacker", false, true), null);
  assert.equal(playerTapView(ongoing, "owner", "another-actor", true, true), null);
  assert.deepEqual(ownerView(ongoing, false), { actorId: "hacker", phase: "entered", view: null });
});

test("two admissions reuse the same authored map while selecting different starts and routes", () => {
  const map = manualNodeMap();
  const first = enterTapRecord(publish(map));
  const other = enterTapRecord(changeTapEntry(publish(map), "lift"));
  assert.equal(first.map, other.map);
  assert.equal(first.session.positions.player, map.start);
  assert.equal(other.session.positions.player, "lift");
  assert.notDeepEqual(first.session.seen, other.session.seen);
  assert.throws(() => changeTapEntry(first, "absent"), /узел входа/);
});

test("changing a published start after entry cannot move the player or reset their progress", () => {
  let record = enterTapRecord(publish(manualNodeMap()));
  const { state } = performNodeMove(record.session, "player", { to: "cctv" }, null);
  record = { ...record, session: state };
  const changed = changeTapEntry(record, "lift");
  assert.equal(changed.entryId, "lift");
  assert.equal(changed.session.entryId, record.map.start);
  assert.equal(changed.session.positions.player, "cctv");
  assert.equal(changed.session.positions.player, "cctv");
  assert.equal(enterTapRecord(changed), changed);
  assert.deepEqual(ownerView(changed), ownerView(record));
});

test("the player projection omits the seed, unrevealed locations, rewards and off-screen sysop", () => {
  const map = generateNodeMap({ type: "corporate", difficulty: 2, size: 8, seed: "wolfs-secret-seed" });
  const record = enterTapRecord(publish(map));
  const view = ownerView(record).view;
  for (const node of map.nodes.filter(node => !record.session.seen.includes(node.id))) {
    assert.ok(!JSON.stringify(view).includes(node.name));
    if (node.reward) assert.ok(!JSON.stringify(view).includes(node.reward));
  }
  assert.equal(view.positions.sysop, null);
  assert.ok(!JSON.stringify(view).includes("wolfs-secret-seed"));
});

test("a portable TAP map key restores the same session and fails closed for altered data or a different world", async () => {
  const record = enterTapRecord(publish(manualNodeMap(), "lift"));
  record.session = performNodeMove(record.session, "player", { to: "research" }, null).state;
  const secret = newTapMapKey();
  const key = await importTapMapKey(secret);
  const a = await sealTapWorld(key, "swtest", record);
  const b = await sealTapWorld(key, "swtest", record);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.data, b.data);
  for (const value of ["hacker", "research", "nodes", "session", secret]) {
    assert.ok(!JSON.stringify(a).includes(value));
  }
  const cleanKey = await importTapMapKey(secret);
  const restored = await openTapWorld(cleanKey, "swtest", JSON.parse(JSON.stringify(a)));
  assert.deepEqual(restored, record);
  assert.deepEqual(nodeProjection(restored.session), ownerView(record).view);
  await assert.rejects(() => openTapWorld(cleanKey, "different-world", a), /этого мира/);
  await assert.rejects(() => openTapWorld(cleanKey, "swtest", { ...a, data: a.data.slice(2) }), /этого мира/);
  await assert.rejects(async () => openTapWorld(await importTapMapKey(newTapMapKey()), "swtest", a), /этого мира/);
});

test("the GM service routes replies by socket sender and records one entry from duplicate requests", async t => {
  const host = { id: "host", active: true, isGM: true };
  const owner = { id: "owner", active: true, isGM: false };
  const other = { id: "other", active: true, isGM: false };
  const users = Object.assign(new Map([host, owner, other].map(user => [user.id, user])), { activeGM: host });
  const makeActor = id => {
    const actor = { id, uuid: `Actor.${id}`, testUserPermission: () => true };
    actor.items = [{
      id: "tap", type: "gear", actor,
      getFlag(_module, key) {
        if (key === "tap") return { kind: "tap", capacity: 4 };
        if (key === "tapMount") return { actorUuid: actor.uuid, itemId: "tap", location: "tap" };
      },
    }];
    return actor;
  };
  const actors = new Map(["hacker", "sysop", "second", "third"].map(id => [id, makeActor(id)]));
  const messages = [], replies = new Map();
  let onSocket, world = {}, writes = 0, sequence = 0;
  const game = {
    ready: true, world: { id: "swtest" }, user: host, users, actors,
    socket: {
      on(_channel, listen) { onSocket = listen; },
      emit(_channel, message, { recipients }) {
        messages.push({ message, recipients });
        if (message.type === "reply") replies.get(message.id)?.(message);
      },
    },
    settings: { get: () => world, async set(_module, _setting, value) { world = value; writes++; } },
  };
  Object.assign(globalThis, { game, Hooks: { on() {}, callAll() {} }, foundry: { utils: { randomID: () => "session" + (++sequence) } } });
  t.after(() => {
    delete globalThis.game;
    delete globalThis.Hooks;
    delete globalThis.foundry;
  });
  const ask = (user, op, extra = {}) => new Promise(resolve => {
    const id = String(++sequence);
    replies.set(id, resolve);
    onSocket({ id, type: "ask", input: { op, actorId: "hacker", ...extra } }, user.id);
  });
  const service = registerTapNodeService();
  const key = newTapMapKey();
  await service.unlock(key, true);
  assert.equal((await ask(owner, "status")).value, null);
  const map = manualNodeMap();
  await service.start({ map, actorId: "hacker", sysopId: "sysop", playerId: "owner", entryId: "cctv", first: "player" });
  assert.equal((await ask(owner, "status")).value.phase, "offered");
  assert.match((await ask(other, "enter", { playerId: owner.id })).error, /не открыл/);
  const [first, repeated] = await Promise.all([ask(owner, "enter"), ask(owner, "enter")]);
  assert.deepEqual(first.value, repeated.value);
  assert.equal(first.value.view.positions.player, "cctv");
  assert.equal(first.value.view.claims.length, 0);
  assert.equal(writes, 3);
  for (const { message, recipients } of messages.filter(event => event.recipients.includes(other.id))) {
    assert.deepEqual(recipients, [other.id]);
    assert.equal(message.record, undefined);
    assert.equal(message.value?.view, undefined);
  }
  assert.deepEqual(Object.keys(world), ["version", "iv", "data"]);
  const reopened = registerTapNodeService();
  await reopened.unlock(key, false);
  assert.equal(reopened.private().positions.player, "cctv");
  assert.equal(reopened.private().claims.length, 0);
  assert.equal(writes, 3);

  const session = reopened.private().id;
  const before = writes;
  const choice = { session, from: "cctv", to: "guard" };
  assert.match((await ask(other, "intent", choice)).error, /назначенному/);
  await ask(owner, "intent", choice);
  assert.deepEqual(reopened.cursor(), { from: "cctv", to: "guard", edge: "security", blocked: true });
  assert.equal(writes, before);
  assert.equal(reopened.private().positions.player, "cctv");
  for (const [op, args] of [["gate", { target: "security", open: true }], ["reveal", { target: "cctv" }],
    ["move", choice], ["prepare", {}], ["end", {}]]) {
    assert.ok((await ask(owner, op, { ...args, session })).error);
  }
  assert.equal(writes, before);
  await reopened.request({ op: "gate", session, target: "security", open: true });
  assert.equal(reopened.cursor().blocked, false);
  assert.equal(reopened.private().positions.player, "cctv");
  const [a, b] = await Promise.all([ask(owner, "move", choice), ask(owner, "move", choice)]);
  assert.equal(a.value, null);
  assert.match(b.error, /Позиция/);
  assert.equal(reopened.cursor(), null);
  assert.equal(reopened.private().positions.player, "guard");
  assert.equal(writes, before + 2);
  const grant = { op: "reveal", session, target: "guard" };
  await Promise.all([reopened.request(grant), reopened.request(grant)]);
  assert.equal(reopened.private().claims.length, 1);
  assert.equal(writes, before + 3);
  const live = structuredClone(reopened.private());
  const id = await reopened.saveMap(map, "lift");
  assert.deepEqual(reopened.private(), live);
  const copy = reopened.loadMap(id);
  assert.deepEqual(Object.keys(copy), ["map", "entryId"]);
  copy.map.nodes[0].name = "revised";
  assert.notEqual(reopened.loadMap(id).map.nodes[0].name, "revised");
  await assert.rejects(async () => reopened.saveMap(copy.map, "entry"), /замену/);
  await reopened.saveMap(copy.map, "entry", id);
  const recovered = registerTapNodeService();
  await recovered.unlock(key, false);
  assert.equal(recovered.maps().length, 1);
  assert.equal(recovered.loadMap(id).map.nodes[0].name, "revised");
  assert.deepEqual(recovered.private(), live);
  assert.equal(recovered.cursor(), null);
  assert.ok(messages.every(event => !JSON.stringify(event.message).includes("revised")));
  assert.ok(!JSON.stringify(world).includes("revised"));

  await recovered.invite(recovered.groupId(), { actorId: "second", playerId: "other", entryId: "entry" });
  assert.equal((await ask(owner, "status", { actorId: "second" })).value, null);
  const extra = (await ask(other, "enter", { actorId: "second" })).value;
  const sid = extra.view.id;
  assert.ok((await ask(other, "move", { session, actorId:"second", from:"entry", to:"cctv" })).error);
  await ask(other,"intent",{ session:sid, actorId:"second", from:"entry", to:"cctv" });
  await ask(owner,"intent",{ session, from:"guard", to:"lift" });
  assert.deepEqual(recovered.cursors().map(c=>c.to),["lift","cctv"]);
  const beforeMask=messages.length;
  await recovered.knowledge(recovered.groupId(), [sid], "cctv", "masked");
  const privateChanges=messages.slice(beforeMask);
  assert.equal(privateChanges.length,1);
  assert.deepEqual(privateChanges[0].recipients,["other"]);
  assert.doesNotMatch(JSON.stringify(privateChanges), /CCTV|cctv|security|access/);
  const redacted = privateChanges[0].message.record.view.nodes.find(n=>n.masked);
  assert.ok((await ask(other,"move",{session:sid,actorId:"second",from:"entry",to:"cctv"})).error);
  assert.equal((await ask(other,"move",{session:sid,actorId:"second",from:"entry",to:redacted.id})).value,null);
  assert.equal(recovered.cursors().length,1);
  await recovered.invite(recovered.groupId(), { actorId:"third",playerId:"owner",entryId:"lift" });
  const third=(await ask(owner,"enter",{actorId:"third"})).value;
  assert.equal(third.view.positions.player,"lift");
  assert.ok((await ask(owner,"move",{session,actorId:"third",from:"guard",to:"lift"})).error);
  await ask(owner,"exit",{session});
  assert.equal((await ask(owner,"status")).value.phase,"ended");
  assert.equal((await ask(owner,"status",{actorId:"third"})).value.phase,"entered");
  assert.equal((await ask(other,"status",{actorId:"second"})).value.phase,"entered");
  await recovered.revoke(recovered.groupId(), sid);
  assert.equal((await ask(other,"status",{actorId:"second"})).value,null);
  assert.equal(recovered.private().actorId,"third");
});
