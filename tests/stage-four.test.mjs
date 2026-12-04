import assert from "node:assert/strict";
import test from "node:test";
import { attachmentOptions, effectiveProfile, planBuild, weaponSprite, weaponVisual } from "../modules/cyberpunk-ffg-armory/scripts/attachments.mjs";
import { makeShot, moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const profile = { id: "primary", label: "Основной", damage: 5, critical: 3, loaded: { damageBonus: 3 } };
const state = { activeId: "primary", profiles: [profile], workbench: { family: "cell", baseImage: "base.png" } };
const placement = { surface: "pocket-1", x: 0, y: 0, rotated: false };
const definition = { slot: "muzzle", family: "cell", profileId: "primary", damage: 2, critical: -1, layerImage: "muzzle.png" };

function makeActor(uuid = "Actor.user") {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  return { uuid, items };
}

function addItem(actor, id, type, flags, quantity = 1) {
  const item = {
    id, name: id, type, actor, isOwner: true, system: { quantity: { value: quantity } },
    getFlag: (_module, key) => flags[key],
    toObject() { return { _id: id, name: id, type, system: structuredClone(this.system), flags: { [moduleId]: structuredClone(flags) } }; },
  };
  actor.items.set(id, item);
  return item;
}

function stubFoundry(t) {
  globalThis.foundry = { utils: {
    deepClone: structuredClone,
    setProperty(object, path, value) {
      assert.equal(path, `flags.${moduleId}.inventory`);
      object.flags[moduleId].inventory = value;
    },
  } };
  t.after(() => delete globalThis.foundry);
}

test("the same installed part supplies a sprite layer and profile-specific modifiers", t => {
  stubFoundry(t);
  const actor = makeActor();
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state });
  addItem(actor, "mod", "gear", { attachment: definition, inventory: { w: 1, h: 1, placement } });
  addItem(actor, "wrong-family", "gear", { attachment: { ...definition, family: "other" } });
  const visual = weaponVisual(weapon);
  assert.deepEqual(attachmentOptions(weapon, visual).map(({ item }) => item.id), ["mod"]);
  assert.throws(() => planBuild(weapon, state, { muzzle: "wrong-family" }), /недоступен/);
  const { installed, consumed, restored } = planBuild(weapon, state, { muzzle: "mod" });
  assert.deepEqual(consumed, ["mod"]);
  assert.deepEqual(restored, []);
  assert.deepEqual(weaponSprite(visual, installed).layers, [{ slot: "muzzle", src: "muzzle.png", name: "mod" }]);
  assert.deepEqual(weaponSprite(visual).layers, []);
  const effective = effectiveProfile(profile, installed);
  assert.equal(makeShot(effective, { success: 2 }).damage, 12);
  assert.equal(effective.critical, 2);
  assert.equal(effectiveProfile({ ...profile, id: "blade" }, installed).damage, 5);
  assert.equal(makeShot(effectiveProfile(profile, []), { success: 2 }).damage, 10);
});

test("removing an attachment restores its original location only when available", t => {
  stubFoundry(t);
  const actor = makeActor();
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state });
  addItem(actor, "mod", "gear", { attachment: definition, inventory: { w: 1, h: 1, placement } });
  const { installed } = planBuild(weapon, state, { muzzle: "mod" });
  const equipped = { ...state, workbench: { ...state.workbench, installed } };
  actor.items.delete("mod");
  const remove = () => planBuild(weapon, equipped, {}).restored[0];
  assert.deepEqual(remove().flags[moduleId].inventory.placement, placement);
  addItem(actor, "battery", "gear", { inventory: { w: 1, h: 1, placement } });
  assert.equal(remove().flags[moduleId].inventory.placement, null);
  assert.deepEqual(installed[0].data.flags[moduleId].inventory.placement, placement);
});

test("installing from a stack reserves one part and leaves the rest in inventory", t => {
  stubFoundry(t);
  const actor = makeActor();
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state });
  addItem(actor, "mod", "gear", { attachment: definition }, 3);
  const { installed, consumed, decreased } = planBuild(weapon, state, { muzzle: "mod" });
  assert.deepEqual(consumed, []);
  assert.deepEqual(decreased, [{ _id: "mod", "system.quantity.value": 2 }]);
  assert.equal(installed[0].data.system.quantity.value, 1);
});
