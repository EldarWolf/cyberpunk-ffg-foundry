import assert from "node:assert/strict";
import test from "node:test";
import { planRiggerAssignment, planRiggerCheck, riggerState } from "../modules/cyberpunk-ffg-armory/scripts/rigger-state.mjs";

const gm = { id: "gm", isGM: true };
const owner = { id: "owner" };
const observer = { id: "observer" };
const stranger = { id: "stranger" };
const permission = { LIMITED: 1, OBSERVER: 2, OWNER: 3 };
function actor(id, owners) {
  return {
    id, uuid: `Actor.${id}`, documentName: "Actor",
    testUserPermission: (user, level) => (owners[user.id] ?? 0) >= permission[level],
  };
}
function fixture() {
  const rigger = actor("rigger", { owner: 3, observer: 2 });
  const drone = actor("drone", { owner: 1, observer: 1 });
  drone.system = {
    skills: { Perception: { characteristic: "Cunning", rank: 2, boost: 1, upgrades: 1 } },
    characteristics: { Cunning: { value: 3 } },
  };
  const actors = new Map([[drone.id, drone]]);
  const link = { droneId: drone.id, online: true, difficulty: 2, revision: "start" };
  return { actor: rigger, drone, actors, assignments: { [rigger.uuid]: link }, link, droneId: drone.id, editing: true };
}

test("the GM can appoint one known drone, rejects invalid input, and keeps a no-op revision", () => {
  const setup = fixture();
  const input = { ...setup, droneId: setup.drone.id, online: true, difficulty: 2,
    expectedRevision: "start", revision: "next" };
  assert.throws(() => planRiggerAssignment({ ...input, user: owner }), /ведущему/);
  assert.throws(() => planRiggerAssignment({ ...input, user: gm, difficulty: -1 }), /сложность/);
  assert.throws(() => planRiggerAssignment({ ...input, user: gm, droneId: "gone" }), /Perception/);
  assert.throws(() => planRiggerAssignment({ ...input, user: gm, expectedRevision: "stale" }), /изменилось/);
  assert.equal(planRiggerAssignment({ ...input, user: gm }), setup.assignments);
  const next = planRiggerAssignment({ ...input, user: gm, online: false });
  assert.deepEqual(next[setup.actor.uuid], { ...setup.link, online: false, revision: "next" });
  assert.equal(setup.assignments[setup.actor.uuid].online, true);
  assert.deepEqual(planRiggerAssignment({ ...input, user: gm, droneId: "" }), {});
});

test("basic mode uses the drone's Perception with explicit GM difficulty", () => {
  const setup = fixture();
  const plan = planRiggerCheck({ ...setup, user: owner });
  assert.equal(plan.drone, setup.drone);
  assert.equal(plan.pool.ability, 3);
  assert.equal(plan.pool.boost, 1);
  assert.equal(plan.pool.difficulty, 2);
  assert.equal(plan.upgrades, 3);
});

test("observer, stranger and a locked owner sheet cannot launch a drone check", () => {
  const setup = fixture();
  assert.equal(riggerState({ ...setup, user: observer }).status, "online");
  assert.deepEqual(riggerState({ ...setup, user: stranger }), { status: "denied", editable: false });
  for (const [user, editing] of [[observer, true], [stranger, true], [owner, false]]) {
    assert.throws(() => planRiggerCheck({ ...setup, user, editing }), /права владельца/);
  }
});

test("disconnect, lost read permission, replacement and deletion invalidate an open roll", () => {
  const setup = fixture();
  const input = { ...setup, user: owner, expectedRevision: "start" };
  assert.equal(planRiggerCheck(input).revision, "start");
  const keys = setup.actor.uuid;
  assert.throws(() => planRiggerCheck({ ...input, assignments: { [keys]: { ...setup.link, online: false } } }), /связь/);
  assert.throws(() => planRiggerCheck({ ...input, assignments: { [keys]: { ...setup.link, revision: "restored" } } }), /изменились/);
  assert.throws(() => planRiggerCheck({ ...input, droneId: "foreign" }), /изменились/);
  assert.throws(() => planRiggerCheck({ ...input, actors: new Map() }), /недоступен/);
  const hidden = { ...setup.drone, testUserPermission: () => false };
  const restricted = riggerState({ ...input, actors: new Map([[setup.drone.id, hidden]]) });
  assert.equal(restricted.status, "restricted");
  assert.equal(restricted.drone, undefined);
});
