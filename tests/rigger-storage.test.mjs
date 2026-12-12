import test from "node:test";
import assert from "node:assert/strict";
import { canRollStoredCraft, droneKey, planStorageChange, readStorageDrop, readStoredCraft, registerStorageDrag,
  storageKey, storedCrafts, worldActorFor } from "../modules/cyberpunk-ffg-armory/scripts/rigger-storage.mjs";
import { droneSkillSource } from "../modules/cyberpunk-ffg-armory/scripts/rigger-roster.mjs";

const user = { id: "owner" };
const gm = { id: "gm", isGM: true };
const observer = { id: "observer" };
const permission = (candidate, level) => candidate === user || (candidate === observer && level !== "OWNER");

function actor(id, flags = {}, extra = {}) {
  return {
    id, uuid: `Actor.${id}`, documentName: "Actor", type: "rival", name: id,
    system: { skills: { Perception: { rank: 1, characteristic: "Cunning" } }, characteristics: { Cunning: { value: 3 } } },
    getFlag: (_module, key) => flags[key], testUserPermission: permission, ...extra,
  };
}

function fixture() {
  const flag = {};
  const pilot = actor("pilot", flag);
  const m = { [droneKey]: { enabled: true, difficulty: 2 } };
  const first = actor("first", m);
  const second = actor("second", m);
  const wrong = actor("wrong");
  const unreadable = actor("unreadable", m, { testUserPermission: () => false });
  const actors = new Map([pilot, first, second, wrong, unreadable].map(doc => [doc.id, doc]));
  const change = params => planStorageChange({ actor: pilot, user, actors, craftUuid: first.uuid,
    revision: "a", action: "attach", ...params });
  function apply({ key, record }) {
    flag[storageKey] ??= {};
    if (record) flag[storageKey][key] = record;
    else delete flag[storageKey][key];
  }
  const read = (index = 0, who = user) => readStoredCraft({ actor: pilot, actors, user: who, entry: storedCrafts(pilot)[index] });
  return { pilot, gm, first, second, wrong, unreadable, actors, change, apply, read };
}

test("world-only links reserve unique UUIDs and resolve independent live actors", () => {
  const { pilot, first, second, change, apply, read } = fixture();
  apply(change());
  assert.throws(() => change(), /уже есть/);
  apply(change({ craftUuid: second.uuid, revision: "b" }));
  assert.deepEqual(storedCrafts(pilot).map(row => [row.actorUuid, row.reserve]), [[first.uuid, true], [second.uuid, true]]);
  first.name = "Renamed";
  first.system.characteristics.Cunning.value = 6;
  assert.equal(read().drone, first);
  assert.equal(read().drone.name, "Renamed");
  assert.equal(read(1).drone.system.characteristics.Cunning.value, 3);
});

test("rejects foreign, missing, unmarked, compendium and synthetic actors without mutation", () => {
  const { pilot, wrong, unreadable, actors, change } = fixture();
  assert.throws(() => change({ user: observer }), /владельца чарника/);
  assert.throws(() => change({ craftUuid: unreadable.uuid }), /владельца к мировому актору/);
  assert.throws(() => change({ craftUuid: wrong.uuid }), /отметить/);
  assert.throws(() => change({ craftUuid: "Actor.missing" }), /владельца к мировому актору/);
  assert.throws(() => change({ craftUuid: "Scene.test.Token.t.Actor.test" }), /мирового каталога/);
  assert.throws(() => change({ craftUuid: "Compendium.pack.Actor.test" }), /мирового каталога/);
  assert.equal(worldActorFor(actors, undefined), null);
  assert.deepEqual(storedCrafts(pilot), []);
});

test("activation is reversible and does not change rights, data or other links", () => {
  const { pilot, first, second, change, apply, read } = fixture();
  apply(change());
  apply(change({ craftUuid: second.uuid }));
  apply(change({ action: "activate", expectedRevision: "a", revision: "c" }));
  assert.equal(read().code, "deployed");
  assert.equal(read().difficulty, 2);
  assert.equal(read(0, observer).canUse, false);
  assert.equal(read(1).code, "reserve");
  assert.throws(() => change({ action: "detach", expectedRevision: "a" }), /Запись изменилась/);
  apply(change({ action: "reserve", expectedRevision: "c", revision: "d" }));
  assert.equal(read().code, "reserve");
  apply(change({ action: "detach", expectedRevision: "d" }));
  assert.equal(first.testUserPermission(user, "OWNER"), true);
  assert.equal(first.getFlag("", droneKey).enabled, true);
  assert.deepEqual(storedCrafts(pilot).map(row => row.actorUuid), [second.uuid]);
});

test("missing and now restricted links stay removable without touching the source actor", () => {
  const { first, actors, change, apply, read } = fixture();
  apply(change());
  first.testUserPermission = () => false;
  assert.equal(read().code, "restricted");
  assert.throws(() => change({ action: "activate", expectedRevision: "a" }), /владельца к мировому актору/);
  actors.delete(first.id);
  assert.equal(read().code, "missing");
  apply(change({ action: "detach", expectedRevision: "a" }));
  assert.equal(actors.has(first.id), false);
});

test("an active world drone uses Pilot Mode with no token and only while its owner has access", () => {
  const { pilot, first, change, apply, read } = fixture();
  first.system.characteristics.Brawn = { value: 4 };
  first.system.skills.Brawl = { rank: 1, characteristic: "Brawn" };
  pilot.system.characteristics.Cunning.value = 5;
  pilot.system.characteristics.Brawn = { value: 2 };
  pilot.system.skills.Brawl = { rank: 3, characteristic: "Brawn" };
  apply(change());
  assert.equal(canRollStoredCraft(read()), false);
  apply(change({ action: "activate", expectedRevision: "a", revision: "b" }));
  const craft = read();
  assert.equal(canRollStoredCraft(craft), true);
  assert.equal(craft.entry.tokenUuid, undefined);
  const mental = droneSkillSource(craft.drone, pilot, "Perception", "pilot");
  assert.equal(mental.characteristic.value, 5);
  const physical = droneSkillSource(craft.drone, pilot, "Brawl", "pilot");
  assert.equal(physical.characteristic.value, 4);
  assert.equal(physical.skill.rank, 3);
  assert.equal(canRollStoredCraft(read(0, observer)), false);
  apply(change({ action: "reserve", expectedRevision: "b", revision: "c" }));
  assert.equal(canRollStoredCraft(read()), false);
});

test("the storage-only drag appears even without TOKEN_CREATE and removes its handler when closed", t => {
  const { actors, first, unreadable } = fixture();
  const listeners = new Map();
  const row = { dataset: { entryId: first.id }, isConnected: true, draggable: false,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type) };
  const restricted = { ...row, dataset: { entryId: unreadable.id } };
  first.visible = unreadable.visible = true;
  const nativeUser = { ...user, can: () => false };
  first.testUserPermission = candidate => candidate.id === user.id;
  Object.assign(globalThis, {
    game: { actors, user: nativeUser },
    ui: { actors: { element: { querySelectorAll: () => [row, restricted] } } },
    Hooks: { on() {} },
  });
  t.after(() => {
    delete globalThis.game;
    delete globalThis.ui;
    delete globalThis.Hooks;
  });
  let open = true;
  const refresh = registerStorageDrag(() => open);
  refresh();
  assert.equal(row.draggable, true);
  assert.equal(restricted.draggable, false);

  const data = new Map();
  const event = { currentTarget: row, dataTransfer: {
    setData: data.set.bind(data), getData: data.get.bind(data),
  }, stopImmediatePropagation() {} };
  listeners.get("dragstart")(event);
  assert.equal(data.has("text/plain"), false);
  assert.deepEqual(readStorageDrop(event), { type: "Actor", uuid: first.uuid });
  open = false;
  refresh();
  assert.equal(row.draggable, false);
  assert.equal(listeners.size, 0);
});
