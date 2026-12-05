import assert from "node:assert/strict";
import test from "node:test";
import { applyBuild, attachmentOptions, effectiveProfile, planBuild, weaponSprite, weaponVisual } from "../modules/cyberpunk-ffg-armory/scripts/attachments.mjs";
import { makeShot, moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { planAttachmentDrop, WorkbenchDraft } from "../modules/cyberpunk-ffg-armory/scripts/workbench.mjs";

const profile = { id: "primary", label: "Основной", skill: "Ranged: Light", damage: 5, critical: 3, loaded: { rounds: 1, damageBonus: 3 } };
const state = { activeId: "primary", profiles: [profile], workbench: { family: "cell", baseImage: "base.png" } };
const placement = { surface: "pocket-1", x: 0, y: 0, rotated: false };
const definition = { slot: "muzzle", family: "cell", profileId: "primary", damage: 2, critical: -1, layerImage: "muzzle.png" };

function makeActor(uuid = "Actor.user") {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  return { uuid, items, isOwner: true };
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

test("a direct fit stages only its point and a stale return never writes", async t => {
  stubFoundry(t);
  const actor = makeActor();
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state });
  addItem(actor, "original", "gear", { attachment: definition, inventory: { w: 1, h: 1, placement } });
  const { installed } = planBuild(weapon, state, { muzzle: "original" });
  actor.items.delete("original");
  weapon.getFlag = (_module, key) => key === "weapon" && { ...state, workbench: { ...state.workbench, installed } };
  addItem(actor, "replacement", "gear", { attachment: { ...definition, damage: 4 } });
  addItem(actor, "sight", "gear", { attachment: { ...definition, slot: "sight", boost: 1 } });
  const draft = new WorkbenchDraft(weapon);
  draft.selections.sight = "sight";
  assert.throws(() => planAttachmentDrop(draft, "replacement", "sight"), /не подходит/);
  const drop = planAttachmentDrop(draft, "replacement", "muzzle");
  assert.deepEqual(drop.other, { sight: "sight" });
  assert.equal(drop.selections.sight, "");
  assert.match(drop.text, /урон 10 → 12/);
  assert.match(drop.text, /original.*столбец 1, строка 1/);
  assert.deepEqual(drop.returns[0].placement, placement);
  addItem(actor, "blocker", "gear", { inventory: { w: 1, h: 1, placement } });
  globalThis.foundry.documents = { modifyBatch() { assert.fail("stale forecast must fail before preflight"); } };
  await assert.rejects(applyBuild(weapon, drop.selections, draft.original, drop.returns), /Место возврата/);
  assert.ok(actor.items.has("replacement"));
  assert.deepEqual(weapon.getFlag(moduleId, "weapon").workbench.installed, installed);
  assert.equal(planAttachmentDrop(draft, "replacement", "muzzle").returns[0].destination, "Вне сетки");
});
