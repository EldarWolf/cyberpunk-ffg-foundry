import assert from "node:assert/strict";
import test from "node:test";
import { planReload, reloadOptions } from "../modules/cyberpunk-ffg-armory/scripts/ammo.mjs";
import { activeProfile, makeShot, moduleId, spendShot } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const weaponPath = `flags.${moduleId}.weapon`;
const quantityPath = "system.quantity.value";

function makeFixture() {
  const actor = { uuid: "Actor.test", items: new Map() };
  actor.items[Symbol.iterator] = actor.items.values;
  for (const [id, family, damageBonus, quantity] of [
    ["standard", "cell", 0, 4], ["strong", "cell", 3, 12], ["wrong", "bolt", 5, 6],
  ]) {
    actor.items.set(id, {
      id, name: id, img: "icons/svg/lightning.svg", type: "gear", actor,
      system: { quantity: { value: quantity } },
      getFlag: (_module, key) => key === "ammo" ? { family, damageBonus } : undefined,
    });
  }
  const state = { activeId: "primary", profiles: [{
    id: "primary", magazine: { family: "cell", capacity: 6 }, damage: 5, critical: 3,
  }] };
  return { actor, state, weapon: { actor, id: "weapon" } };
}

test("switching cartridge types changes profile damage and returns unused rounds", () => {
  const { actor, weapon, state } = makeFixture();
  const standard = actor.items.get("standard");
  const strong = actor.items.get("strong");
  assert.deepEqual(reloadOptions(weapon, activeProfile(state).magazine).map(entry => entry.id), ["standard", "strong"]);
  assert.throws(() => planReload(weapon, state, actor.items.get("wrong")), /несовместимы/);
  const partial = planReload(weapon, state, standard);
  assert.equal(partial.updates[0][quantityPath], 0);
  standard.system.quantity.value = 0;
  const loaded = partial.updates.at(-1)[weaponPath];
  assert.equal(activeProfile(loaded).loaded.rounds, 4);
  assert.equal(makeShot(activeProfile(loaded), { success: 2 }).damage, 7);

  const fired = spendShot(loaded, activeProfile(loaded), "shot");
  const switched = planReload(weapon, fired, strong);
  assert.deepEqual(switched.updates.slice(0, 2), [{ _id: "strong", [quantityPath]: 6 }, { _id: "standard", [quantityPath]: 3 }]);
  const next = switched.updates.at(-1)[weaponPath];
  assert.equal(activeProfile(next).loaded.rounds, 6);
  assert.equal(makeShot(activeProfile(next), { success: 2 }).damage, 10);
  assert.equal(switched.returned, undefined);
});

test("topping up adds only missing rounds and an absent source returns a loose stack", () => {
  const { actor, weapon, state } = makeFixture();
  const strong = actor.items.get("strong");
  const full = planReload(weapon, state, strong).updates.at(-1)[weaponPath];
  assert.throws(() => planReload(weapon, full, strong), /полон/);
  strong.system.quantity.value = 6;
  const fired = spendShot(full, activeProfile(full), "shot");
  const toppedUp = planReload(weapon, fired, strong);
  assert.equal(toppedUp.updates[0][quantityPath], 5);
  assert.equal(activeProfile(toppedUp.updates.at(-1)[weaponPath]).loaded.rounds, 6);
  actor.items.delete("strong");
  const switched = planReload(weapon, fired, actor.items.get("standard"));
  assert.equal(switched.returned.system.quantity.value, 5);
  assert.equal(switched.returned.flags[moduleId].ammo.damageBonus, 3);
  assert.equal(switched.returned.flags[moduleId].inventory.placement, undefined);
});

test("existing test profiles keep their current rounds until the first inventory reload", () => {
  const { actor, weapon } = makeFixture();
  const state = { fixture: true, activeId: "primary", profiles: [{
    id: "primary", damage: 5, loaded: { label: "legacy", rounds: 2, damageBonus: 2 },
  }] };
  const standard = actor.items.get("standard");
  const getFlag = standard.getFlag;
  standard.getFlag = (module, key) => key === "ammo" ? { family: "qa-cell", damageBonus: 0 } : getFlag(module, key);
  assert.equal(makeShot(activeProfile(state), { success: 1 }).damage, 8);
  const reload = planReload(weapon, state, standard);
  assert.equal(reload.updates.length, 2);
  assert.equal(reload.returned, undefined);
  assert.equal(activeProfile(reload.updates.at(-1)[weaponPath]).loaded.rounds, 4);
});
