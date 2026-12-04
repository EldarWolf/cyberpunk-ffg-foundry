import assert from "node:assert/strict";
import test from "node:test";
import { installAttackRoutes } from "../modules/cyberpunk-ffg-armory/scripts/entrypoints.mjs";
import { makeShot, spendShot } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const primary = {
  id: "primary", label: "Основной", skill: "Ranged: Light", damage: 5, critical: 3,
  loaded: { label: "Патроны", damageBonus: 2, rounds: 4 },
};
const blade = { id: "blade", label: "Штык", skill: "Melee", damage: 4, critical: 3 };

test("the shot result captures ammunition damage and net successes", () => {
  const result = makeShot(primary, { success: 2 });
  assert.equal(result.damage, 9);
  assert.equal(result.baseDamage, 7);
  assert.equal(makeShot(primary, { success: 0 }).damage, null);
});

test("spending one round preserves the previous state and the melee profile", () => {
  const state = { activeId: "primary", profiles: [primary, blade] };
  const next = spendShot(state, primary, "attack-id");
  assert.equal(next.profiles[0].loaded.rounds, 3);
  assert.equal(state.profiles[0].loaded.rounds, 4);
  assert.equal(next.profiles[1], blade);
  assert.equal(spendShot(next, blade, "melee-id"), next);
});

test("the fork hotbar payload retains the complete synthetic Item UUID", async t => {
  const uuid = "Scene.scene.Token.token.Actor.actor.Item.weapon";
  const item = {
    type: "weapon", uuid, name: "Fixture",
    getFlag: () => ({ activeId: "primary", profiles: [primary, blade] }),
  };
  let assigned;
  const assignment = new Promise(resolve => { assigned = resolve; });
  globalThis.foundry = { utils: { fromUuidSync: value => value === uuid ? item : null } };
  globalThis.game = {
    ffg: { DiceHelpers: {} }, macros: [], user: { assignHotbarMacro: (macro, slot) => assigned({ macro, slot }) },
  };
  globalThis.Macro = { create: async data => data };
  t.after(() => {
    delete globalThis.foundry;
    delete globalThis.game;
    delete globalThis.Macro;
  });

  const { onHotbarDrop } = installAttackRoutes();
  assert.equal(onHotbarDrop({ type: "Transfer", nativeData: { type: "Item", uuid } }, 7), false);
  const { macro, slot } = await assignment;
  assert.equal(slot, 7);
  assert.match(macro.command, /attackByUuid/);
  assert.ok(macro.command.includes(uuid));
  assert.equal(onHotbarDrop({ type: "Transfer" }, 8), undefined);
});
