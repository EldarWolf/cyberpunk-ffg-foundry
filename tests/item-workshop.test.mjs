import assert from "node:assert/strict";
import test from "node:test";
import { attachmentProfiles, effectiveProfile } from "../modules/cyberpunk-ffg-armory/scripts/attachments.mjs";
import { itemActionChoices } from "../modules/cyberpunk-ffg-armory/scripts/inventory-controls.mjs";
import { catalogueFlags, prepareNativeCatalogueCopy } from "../modules/cyberpunk-ffg-armory/scripts/intake.mjs";
import { canOpenItemWorkshop } from "../modules/cyberpunk-ffg-armory/scripts/item-workshop.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { draftWorkshop, planWorkshopUpdate, saveWorkshop } from "../modules/cyberpunk-ffg-armory/scripts/workshop-draft.mjs";
import { weaponWorkshopFields, workshopFields } from "../modules/cyberpunk-ffg-armory/scripts/workshop-fields.mjs";
import { addWorkshopQuality, filterWorkshopQualityOptions, workshopQualityEntries, workshopQualityOptions, workshopQualityRank }
  from "../modules/cyberpunk-ffg-armory/scripts/workshop-qualities.mjs";

const gm = { isGM: true };
const observer = { isGM: false };
const weaponPath = `flags.${moduleId}.weapon`;
const profile = { id: "main", label: "Дозор", damage: 6, critical: 3, skill: "Ranged: Light", range: "Short" };

function document(type, flags = {}, compendium) {
  const updates = [];
  return {
    type, compendium, updates, name: "Тестовый шаблон", isOwner: true, id: "abc",
    img: "item.png", system: { hardpoints: { value: 5 }, soak: { value: 0 }, defence: { value: 0 },
      itemmodifier: [], damage: { value: 6 }, crit: { value: 3 } },
    getFlag: (_scope, key) => flags[key],
    update: async fields => { updates.push(structuredClone(fields)); },
    updateSource: fields => updates.push(structuredClone(fields)),
  };
}

function setup(t) {
  let id = 0;
  globalThis.game = { user: gm };
  globalThis.foundry = { utils: { randomID: () => `qa-${++id}` } };
  t.after(() => { delete globalThis.game; delete globalThis.foundry; });
}

test("the weapon layout keeps every existing field and presents common profile edits before optional details", t => {
  setup(t);
  const item = document("weapon", { weapon: { profiles: [{ ...profile, magazine: { family: "pulse", capacity: 6, tracking: "perShot" } }], activeId: "main" } });
  const draft = draftWorkshop(item);
  const all = workshopFields(draft, draft.profiles[0]);
  const groups = weaponWorkshopFields(all);
  assert.deepEqual(groups.parameters.map(field => field.key), ["profile.label", "profile.skill", "profile.damage",
    "profile.critical", "profile.range", "profile.qualities"]);
  assert.deepEqual(groups.magazine.map(field => field.key), ["magazine", "profile.magazine.family",
    "profile.magazine.tracking", "profile.magazine.capacity"]);
  assert.deepEqual(groups.rules.map(field => field.key), ["profile.houseRules.backpack"]);
  assert.ok(groups.platform.some(field => field.key === "visual.kind"));
  assert.ok(groups.platform.every(field => !field.key.startsWith("slot.")));
  assert.deepEqual(Object.values(groups).flat().map(field => field.key).sort(),
    [...all.fields, ...all.profiles].map(field => field.key).sort());
  const withoutMagazine = workshopFields(draft, { ...draft.profiles[0], magazine: undefined });
  assert.deepEqual(weaponWorkshopFields(withoutMagazine).magazine.map(field => field.key), ["magazine"]);
});

test("the quality catalogue filters by target, keeps legacy IDs, and uses the existing rank bounds", () => {
  const native = [{ type: "itemmodifier", name: "Reinforced", system: { type: "armour" } },
    { type: "itemmodifier", name: "Accurate", system: { type: "weapon" } },
    { type: "gear", name: "Blast", system: { type: "armour" } }];
  assert.deepEqual(workshopQualityOptions("armour", native).map(entry => entry.id), ["inferior", "reinforced", "superior"]);
  const options = workshopQualityOptions("weapon");
  assert.deepEqual(filterWorkshopQualityOptions([...options].reverse(), "accurate").map(entry => entry.id),
    ["accurate", "inaccurate"]);
  const state = workshopQualityEntries([{ id: "old-key", name: "Архивный импульс", rating: 3 }, "Accurate 2"]);
  assert.equal(addWorkshopQuality(state, options.find(entry => entry.id === "accurate")), state);
  assert.deepEqual(addWorkshopQuality(state, options.find(entry => entry.id === "sunder")), [
    { id: "old-key", name: "Архивный импульс", rating: 3 }, { id: "accurate", name: "Accurate", rating: 2 },
    { id: "sunder", name: "Sunder", rating: null },
  ]);
  for (const invalid of ["", "0", "-1", "1.5", String(Number.MAX_SAFE_INTEGER + 1)]) {
    assert.equal(workshopQualityRank(invalid), null);
  }
  assert.equal(workshopQualityRank("1"), 1);
  assert.equal(workshopQualityRank(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
});

test("visual quality fields keep operations separate and do not add qualities to TAP or ordinary gear", t => {
  setup(t);
  const gear = document("gear");
  const draft = draftWorkshop(gear);
  const qualityFields = category => workshopFields({ ...draft, category }, profile).fields.filter(field => field.quality);
  assert.deepEqual(qualityFields("ammo").map(field => [field.key, field.quality.scope, field.quality.operation]), [
    ["ammo.effects.addQualities", "weapon", "add"], ["ammo.effects.removeQualities", "weapon", "remove"],
  ]);
  draft.attachment.category = "plate";
  assert.deepEqual(qualityFields("attachment").map(field => [field.key, field.quality.scope, field.quality.operation]), [
    ["attachment.addQualities", "armour", "add"], ["attachment.removeQualities", "armour", "remove"],
  ]);
  const armourDraft = draftWorkshop(document("armour"));
  assert.deepEqual(workshopFields(armourDraft).fields.filter(field => field.quality).map(field => field.quality.scope), ["armour"]);
  assert.deepEqual(qualityFields("gear"), []);
  assert.deepEqual(qualityFields("tap"), []);
  assert.equal(workshopFields({ ...draft, category: "attachment" }, profile).profiles.find(field => field.quality).quality.scope,
    "weapon");
});

test("open Compendium and World platforms share authoring, locked packs and observers cannot save", async t => {
  setup(t);
  for (const pack of [undefined, { locked: false }]) {
    const weapon = document("weapon", {}, pack);
    const draft = draftWorkshop(weapon);
    draft.visual.family = "Посейдон";
    draft.profiles[0].magazine = { family: " Заря 8 ", capacity: "4" };
    await saveWorkshop(weapon, draft);
    const [update] = weapon.updates;
    assert.equal(update[weaponPath].profiles[0].magazine.family, "заря 8");
    assert.equal(update[weaponPath].workbench.family, "посейдон");
    assert.equal(weapon.updates.length, 1);
    assert.throws(() => planWorkshopUpdate(weapon, observer, draft), /недоступны/);
  }
  const locked = document("weapon", {}, { locked: true });
  assert.ok(canOpenItemWorkshop(locked, gm), "GM has an explanation and copy path");
  assert.ok(!canOpenItemWorkshop(locked, observer));
  await assert.rejects(saveWorkshop(locked, draftWorkshop(locked)), /недоступны/);
  assert.equal(locked.updates.length, 0);
});

test("duplicate profile identifies the conflicting row and leaves the draft and document intact", async t => {
  setup(t);
  const item = document("weapon", { weapon: { profiles: [profile], activeId: "main" } });
  const draft = draftWorkshop(item);
  draft.profiles.push({ ...profile, label: "Черновик" });
  await assert.rejects(saveWorkshop(item, draft), error => error.field === "profile.id" && error.profileIndex === 1);
  assert.equal(item.updates.length, 0);
  assert.equal(draft.profiles[1].label, "Черновик");
  draft.profiles[1].id = "alternative";
  await saveWorkshop(item, draft);
  assert.equal(item.updates[0][weaponPath].profiles.length, 2);
});

test("ammo hides the direct container command and replacement needs approval in a single document write", async t => {
  setup(t);
  const ammo = document("gear", { ammo: { family: "заря 8", damageBonus: 3 } });
  assert.ok(!itemActionChoices(ammo, {}).some(([label]) => label === "Настроить контейнер"));
  const draft = draftWorkshop(ammo);
  draft.category = "container";
  draft.container.sections[0].label = "Футляр";
  await assert.rejects(saveWorkshop(ammo, draft), /Подтверди замену/);
  assert.equal(ammo.updates.length, 0);
  await saveWorkshop(ammo, draft, true);
  const [change] = ammo.updates;
  assert.equal(change[`flags.${moduleId}.-=ammo`], null);
  assert.equal(change[`flags.${moduleId}.inventory`].container.sections[0].label, "Футляр");
  assert.equal(ammo.type, "gear");
});

test("a native or module catalogue copy keeps author settings and drops actor runtime data", t => {
  setup(t);
  const weapon = { profiles: [{ ...profile, magazine: { family: "заря 8", capacity: 4 },
    loaded: { rounds: 2, sourceActorUuid: "Actor.foreign" }, ammoState: "jammed" },
  { ...profile, id: "from-part", providedBy: "muzzle" }], activeId: "from-part",
  workbench: { family: "посейдон", slots: ["muzzle"], baseImage: "sprite.png", installed: [{ actorUuid: "Actor.foreign" }] },
  combatSource: "foreign", lastAttackId: "foreign" };
  const flags = { weapon, spriteLayout: { layers: [{ src: "overlay.png" }] },
    imported: { actor: "Actor.foreign" }, inventory: { w: 1, h: 1, equippedSlot: "primary" } };
  const first = catalogueFlags(flags, { w: 1, h: 1 });
  const second = catalogueFlags(flags, { w: 1, h: 1 });
  first.weapon.profiles[0].damage = 7;
  assert.equal(weapon.profiles[0].damage, 6);
  assert.equal(second.weapon.profiles[0].damage, 6);
  assert.equal(second.weapon.activeId, "main");
  assert.equal(second.weapon.profiles[0].magazine.family, "заря 8");
  assert.equal(second.spriteLayout.layers[0].src, "overlay.png");
  assert.equal(second.weapon.workbench.baseImage, "sprite.png");
  assert.ok(!JSON.stringify(second).includes("foreign"));
  const world = document("weapon", flags);
  prepareNativeCatalogueCopy(world, { _stats: { compendiumSource: "Compendium.world.qa.Item.X" }, flags: { [moduleId]: flags }, system: world.system });
  const copied = world.updates[0][`flags.${moduleId}`];
  assert.equal(copied["-=imported"], null);
  assert.equal(copied.weapon["-=combatSource"], null);
  assert.equal(copied.inventory.equippedSlot, null);
  assert.equal(copied.weapon.workbench.installed.length, 0);
});

test("the four visual TAP categories author only their supported fields and keep catalogue copies independent", t => {
  setup(t);
  const key = `flags.${moduleId}.tap`;
  const examples = [
    ["tap", { capacity: "6", firewall: "2", range: "short" }, { kind: "tap", capacity: 6, firewall: 2, range: "short" }],
    ["firewall", { bonus: "3" }, { kind: "firewall", bonus: 3 }],
    ["engrams", { kind: "sprite", ams: "2", neuralArmor: "1" }, { kind: "sprite", ams: 2, neuralArmor: 1 }],
    ["subscriptions", { kind: "service", description: "<note>\nБытовой" }, { kind: "service" }],
  ];
  for (const [category, edit, expected] of examples) {
    const item = document("gear", {}, { locked: false });
    const draft = draftWorkshop(item);
    draft.category = category;
    Object.assign(draft.tapSettings[category], edit);
    const fields = workshopFields(draft).fields;
    assert.ok(fields.every(field => field.key.startsWith(`tapSettings.${category}.`)));
    const planned = planWorkshopUpdate(item, gm, draft);
    assert.deepEqual(planned[key], expected);
    assert.equal(item.updates.length, 0);
    assert.throws(() => planWorkshopUpdate(item, observer, draft), /недоступны/);
    if (category === "subscriptions") {
      assert.equal(planned["system.description"], "&lt;note&gt;<br>Бытовой");
      assert.ok(fields.every(field => !/ams|neural/i.test(field.key)));
    }
    const flags = { tap: planned[key], tapMount: { actorUuid: "Actor.old" } };
    const copy = catalogueFlags(flags, { w: 1, h: 1 });
    assert.deepEqual(copy.tap, expected);
    assert.notEqual(copy.tap, flags.tap);
    assert.equal(copy.tapMount, undefined);
  }
});

test("TAP editor rejects invalid values or mounted gear and replaces incompatible categories explicitly", t => {
  setup(t);
  const item = document("gear", { tap: { kind: "module", ams: 3, neuralArmor: 1 } }, { locked: false });
  const draft = draftWorkshop(item);
  assert.equal(draft.category, "engrams");
  draft.tapSettings.engrams.ams = "0";
  assert.throws(() => planWorkshopUpdate(item, gm, draft), error => error.field === "tapSettings.engrams.ams");
  draft.category = "subscriptions";
  assert.throws(() => planWorkshopUpdate(item, gm, draft), /Подтверди замену/);
  const change = planWorkshopUpdate(item, gm, draft, true);
  assert.deepEqual(change[`flags.${moduleId}.tap`], { kind: "subscription", "-=ams": null, "-=neuralArmor": null });
  const model = { tap: { kind: "tap", capacity: 4 }, tapMount: { actorUuid: "Actor.test", itemId: "abc", location: "tap" } };
  const mounted = document("gear", model);
  mounted.actor = { uuid: "Actor.test" };
  assert.throws(() => planWorkshopUpdate(mounted, gm, draftWorkshop(mounted)), /инвентарь/);
});

test("authored attachment adds and removes an independent attack while keeping profile-specific effects", t => {
  setup(t);
  const part = document("itemattachment");
  const draft = draftWorkshop(part);
  Object.assign(draft.attachment, { category: "muzzle", family: "Посейдон", hardpoints: "1", damage: 2, profileId: "main",
    profiles: [{ ...profile, id: "arc", label: "Дуга", damage: "4", skill: "Melee" }] });
  const definition = planWorkshopUpdate(part, gm, draft)[`flags.${moduleId}.attachment`];
  const base = { profiles: [profile], activeId: "main" };
  const installed = [{ definition }];
  const built = attachmentProfiles(base, installed);
  assert.equal(built.profiles[1].label, "Дуга");
  assert.equal(effectiveProfile(built.profiles[0], installed).damage, 8);
  assert.equal(effectiveProfile(built.profiles[1], installed).damage, 4);
  assert.equal(attachmentProfiles(built, []).profiles.length, 1);
});
