import assert from "node:assert/strict";
import test from "node:test";
import { limitedAttacks, matchesOutOfAmmo, canSpendOutOfAmmo } from "../modules/cyberpunk-ffg-armory/scripts/ammo-reserve.mjs";
import { spendOutOfAmmo } from "../modules/cyberpunk-ffg-armory/scripts/ammo.mjs";
import { spendShot } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const magazine = { family: "special", capacity: 4 };
const profiles = () => [
  { id: "main", magazine, qualities: ["Limited Ammo 2"],
    loaded: { rounds: 4, loadId: "loaded", sources: [{ sourceId: "reserve", rounds: 4 }] } },
  { id: "alternative", magazine: { ...magazine, tracking: "narrative" }, loaded: { rounds: 1, loadId: "other" } },
];
const card = { itemUuid: "Actor.a.Item.weapon", profileId: "main", loadId: "loaded",
  remaining: 3, skill: "Ranged: Light", threat: 3, despair: 0 };

test("Interface Zero spending checks net Threat, Despair and the qualities of the fired profile", () => {
  assert.equal(canSpendOutOfAmmo(card), true);
  assert.equal(canSpendOutOfAmmo({ ...card, threat: 2 }), false);
  assert.equal(canSpendOutOfAmmo({ ...card, threat: 2, qualities: ["Small Mag"] }), true);
  assert.equal(canSpendOutOfAmmo({ ...card, qualities: ["Big Mag"] }), false);
  assert.equal(canSpendOutOfAmmo({ ...card, threat: 0, despair: 1, qualities: ["Big Mag"] }), true);
  assert.equal(canSpendOutOfAmmo({ ...card, skill: "Melee" }), false);
  assert.equal(canSpendOutOfAmmo({ ...card, remaining: 0 }), false);
  assert.equal(canSpendOutOfAmmo({ ...card, loadId: undefined }), false);
  assert.equal(canSpendOutOfAmmo({ ...card, despair: 1, backpackLoadId: "home-rule" }), false);
});

test("the number of Limited Ammo attacks and remaining rounds are independent", () => {
  const state = { activeId: "alternative", profiles: profiles() };
  const first = state.profiles[0];
  assert.equal(limitedAttacks(first, magazine), 2);
  const after = spendShot(state, first, "first", { loadId: "different", countLimited: true });
  const second = spendShot(after, after.profiles[0], "second", { countLimited: true });
  assert.equal(first.loaded.rounds, 4);
  assert.equal(second.activeId, "alternative");
  assert.equal(second.profiles[0].loaded.rounds, 2);
  assert.equal(second.profiles[0].loaded.loadId, "loaded");
  assert.equal(second.profiles[0].loaded.sources[0].rounds, 2);
  assert.equal(limitedAttacks(second.profiles[0], magazine), 0);
  assert.equal(limitedAttacks(first, { ...magazine, tracking: "narrative" }), null);
  assert.equal(second.profiles[1], state.profiles[1]);
});

test("a legacy narrative charge gains an identity once, without consuming its reserve", () => {
  const [main, alternative] = profiles();
  const legacy = { ...alternative, loaded: { rounds: 1 } };
  const state = { activeId: "main", profiles: [main, legacy] };
  const next = spendShot(state, legacy, "first", { loadId: "new-id" });
  assert.deepEqual(next.profiles[1].loaded, { rounds: 1, loadId: "new-id" });
  assert.equal(spendShot(next, next.profiles[1], "second", { loadId: "unused" }), next);
});

test("GM-only depletion targets the recorded charge and rejects stale or repeated use", async t => {
  let state = { activeId: "alternative", profiles: profiles() };
  const other = state.profiles[1];
  const reserve = { rounds: 10 };
  const items = new Map([["reserve", reserve]]);
  let writes = 0;
  const weapon = {
    id: "weapon", uuid: card.itemUuid, type: "weapon", actor: { items }, isOwner: true, system: {},
    getFlag: () => state,
    update: async fields => { writes++; state = fields["flags.cyberpunk-ffg-armory.weapon"]; },
  };
  items.set(weapon.id, weapon);
  const message = { isContentVisible: true, getFlag: () => card };
  t.mock.method(items, "set"); // Neither the reserved source nor the embedded collection is changed.
  const priorGame = globalThis.game;
  const priorFoundry = globalThis.foundry;
  t.after(() => { globalThis.game = priorGame; globalThis.foundry = priorFoundry; });
  globalThis.game = { user: { isGM: false }, messages: new Map([["card", message]]) };
  globalThis.foundry = { utils: { fromUuid: async () => weapon, randomID: () => "projection" } };
  assert.throws(() => spendOutOfAmmo("card"), /ведущему/);
  game.user.isGM = true;
  assert.equal(matchesOutOfAmmo(weapon, state.profiles[0], { ...card, itemUuid: "Scene.b.Token.c.Actor.a.Item.weapon" }), false);
  state.profiles[0].loaded.loadId = "fresh";
  await assert.rejects(spendOutOfAmmo("card"), /заменён/);
  assert.equal(writes, 0);
  state.profiles[0].loaded.loadId = card.loadId;
  await spendOutOfAmmo("card");
  await assert.rejects(spendOutOfAmmo("card"), /исчерпан/);
  assert.equal(writes, 1);
  assert.equal(state.profiles[0].loaded, null);
  assert.equal(state.profiles[0].ammoState, "depleted");
  assert.equal(state.profiles[1], other);
  assert.equal(state.activeId, other.id);
  assert.equal(reserve.rounds, 10);
  assert.equal(items.set.mock.callCount(), 0);
});
