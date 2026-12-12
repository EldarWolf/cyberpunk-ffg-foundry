import test from "node:test";
import assert from "node:assert/strict";
import { canTakeCraft, restoredOwnership } from "../modules/cyberpunk-ffg-armory/scripts/rigger-control.mjs";
import { changeRoster, droneSkillSource, readCraft, rosterFor } from "../modules/cyberpunk-ffg-armory/scripts/rigger-roster.mjs";

const user = { id: "pilot" };
const drone = {
  id: "drone", uuid: "Actor.drone", documentName: "Actor", testUserPermission: (_user, level) => level === "LIMITED",
  system: { skills: { Perception: { characteristic: "Cunning", rank: 2 }, Gunnery: { characteristic: "Agility", rank: 1 } },
    characteristics: { Cunning: { value: 3 }, Agility: { value: 5 } } },
};
const pilot = {
  uuid: "Actor.pilot", testUserPermission: candidate => candidate.id === user.id,
  system: { skills: { Perception: { rank: 1 }, Gunnery: { rank: 3 } }, characteristics: { Cunning: { value: 5 } } },
};
const token = { uuid: "Scene.y.Token.t", actor: drone, actorId: drone.id, actorLink: false, parent: { id: "y" },
  sight: { enabled: true }, hidden: false };
const legacy = { droneId: drone.id, online: true, difficulty: 2, revision: "first" };
const entry = { ...legacy, id: "drone", tokenUuid: token.uuid, reserve: false };
const actors = new Map([[drone.id, drone]]);
const resolveToken = uuid => uuid === token.uuid ? token : null;

test("legacy assignments remain usable and acquire a token only after an explicit GM assignment", () => {
  const assignments = { [pilot.uuid]: legacy };
  assert.deepEqual(rosterFor(assignments, pilot.uuid), [{ ...legacy, id: drone.id, tokenUuid: null, reserve: false }]);
  const next = changeRoster({ actor: pilot, assignments, entry, existingId: drone.id, expectedRevision: "first",
    revision: "second", actors, resolveToken });
  assert.deepEqual(rosterFor(next, pilot.uuid), [{ ...entry, revision: "second" }]);
  assert.equal(assignments[pilot.uuid], legacy);
  assert.throws(() => changeRoster({ actor: pilot, assignments: next, entry, revision: "third", actors, resolveToken }), /уже назначен/);
});

test("a craft must be online, unlinked, sight-capable, readable and in the owner's current scene", () => {
  const args = { actor: pilot, entry, user, actors, resolveToken };
  assert.equal(canTakeCraft(readCraft(args), user, pilot, "y"), true);
  assert.equal(canTakeCraft(readCraft(args), user, pilot, "other"), false);
  assert.equal(canTakeCraft(readCraft({ ...args, entry: { ...entry, reserve: true } }), user, pilot, "y"), false);
  assert.equal(canTakeCraft(readCraft({ ...args, entry: { ...entry, online: false } }), user, pilot, "y"), false);
  assert.equal(readCraft({ ...args, resolveToken: () => ({ ...token, actorLink: true }) }).code, "missing");
  assert.equal(canTakeCraft(readCraft(args), { id: "observer" }, pilot, "y"), false);
});

test("revocation restores the prior level, preserving unrelated delta rights and external revocation", () => {
  const lease = { userId: "pilot", priorLevel: null, priorNull: true };
  assert.equal(restoredOwnership({ pilot: 3 }, lease), null);
  assert.deepEqual(restoredOwnership({ pilot: 3, observer: 2 }, lease), { observer: 2 });
  assert.deepEqual(restoredOwnership({ pilot: 3 }, { ...lease, priorNull: false, priorLevel: 1 }), { pilot: 1 });
  assert.equal(restoredOwnership({ pilot: 2 }, lease), undefined);
});

test("a restored or copied Token Delta discards its temporary permission and its grant marker", () => {
  const marker = { userId: "pilot", priorLevel: null, priorNull: true };
  const createdOwnership = { pilot: 3, default: 0 };
  assert.deepEqual(restoredOwnership(createdOwnership, marker), { default: 0 });
  assert.equal(createdOwnership.pilot, 3);
});

test("Basic uses the drone's characteristic and rank, Pilot uses the supported hybrid and flags unknown Agility", () => {
  assert.equal(droneSkillSource(drone, pilot, "Perception", "basic").characteristic.value, 3);
  const hybrid = droneSkillSource(drone, pilot, "Perception", "pilot");
  assert.equal(hybrid.characteristic.value, 5);
  assert.equal(hybrid.skill.rank, 2);
  const manual = droneSkillSource(drone, pilot, "Gunnery", "pilot");
  assert.equal(manual.skill.rank, 0);
  assert.equal(manual.characteristic.value, 0);
  assert.match(manual.manual, /Agility.*Ранг навыка 3/);
});
