import assert from "node:assert/strict";
import test from "node:test";
import { applyBuild, attachmentOptions, effectiveProfile, installedAssignments, planBuild, saveAttachment, weaponSprite, weaponVisual } from "../modules/cyberpunk-ffg-armory/scripts/attachments.mjs";
import { geometryForBuild } from "../modules/cyberpunk-ffg-armory/scripts/attachment-geometry.mjs";
import { planEquip } from "../modules/cyberpunk-ffg-armory/scripts/equipment.mjs";
import { physical, placementFor, snapshot, transferredData } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { makeShot, moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { planAttachmentDrop, WorkbenchDraft } from "../modules/cyberpunk-ffg-armory/scripts/workbench.mjs";
import { attachmentCategories, attachmentCategory, attachmentPlatformKind } from "../modules/cyberpunk-ffg-armory/scripts/attachment-categories.mjs";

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

test("the category registry is complete and the selected alternate attack never changes a base", () => {
  assert.deepEqual(["ranged", "melee", "armour"].map(kind => attachmentCategories.filter(entry => entry.kind === kind).length), [8, 4, 4]);
  assert.equal(new Set(attachmentCategories.map(entry => entry.key)).size, 16);
  const weapon = { type: "weapon", name: "Нож", system: { skill: { value: "Melee" } } };
  const mixed = { profiles: [profile, { id: "bayonet", skill: "Melee" }], activeId: "bayonet" };
  assert.equal(attachmentPlatformKind(weapon, mixed, {}), "ranged");
  assert.equal(attachmentPlatformKind(weapon, { ...mixed, workbench: { kind: "melee" } }, {}), "melee");
  assert.equal(attachmentPlatformKind({ type: "weapon", name: "Винтовка" }, { profiles: [{ skill: "Invented" }] }, {}), null);
  assert.equal(attachmentPlatformKind({ type: "gear" }, null, { allowedSlots: ["underlay"] }), "armour");
  assert.equal(attachmentCategory({ slot: "lining" }), undefined);
  assert.equal(attachmentCategory({ slot: "muzzle" }).key, "muzzle");
});

test("platform kind and family limit new assemblies independently of hardpoints", t => {
  stubFoundry(t);
  const actor = makeActor();
  const melee = { profiles: [{ ...profile, skill: "Melee" }], activeId: "primary" };
  const ranged = { ...state, workbench: { ...state.workbench, slots: ["muzzle"] } };
  const weapon = addItem(actor, "ranged", "weapon", { weapon: ranged });
  const sword = addItem(actor, "melee", "weapon", { weapon: melee });
  const armour = addItem(actor, "armour", "armour", { weapon: { profiles: [], activeId: null } });
  const clothing = addItem(actor, "clothing", "gear", { inventory: { w: 1, h: 1, allowedSlots: ["underlay"] },
    weapon: { profiles: [], activeId: null, workbench: { kind: "armour", hardpoints: 3 } } });
  for (const [id, typed] of [["muzzle", "muzzle"], ["grip", "foregrip"], ["edge", "blade"], ["plate", "plate"], ["coat", "coating"]]) {
    addItem(actor, id, "gear", { attachment: { category: typed, slot: typed, hardpoints: 1 } });
  }
  addItem(actor, "wrong", "gear", { attachment: { category: "foregrip", slot: "foregrip", family: "another" } });
  assert.deepEqual([weapon, sword, armour, clothing].map(item => attachmentOptions(item, weaponVisual(item)).map(entry => entry.item.id)),
    [["muzzle", "grip"], ["edge"], ["plate", "coat"], ["plate", "coat"]]);
  assert.equal(weaponVisual(clothing).hardpoints, 3);
  assert.throws(() => planBuild(weapon, ranged, { foregrip: "grip" }), /Не хватает 1 HP/);
  weapon.system.hardpoints = { value: 3 };
  assert.throws(() => planBuild(weapon, ranged, { blade: "edge" }), /несовместима/);
  assert.throws(() => planBuild(weapon, ranged, { foregrip: "wrong" }), /недоступен/);
  assert.deepEqual(planBuild(weapon, ranged, { muzzle: "muzzle", foregrip: "grip" }).consumed, ["muzzle", "grip"]);
});

test("legacy entries stay visible and return separately while a duplicate fails before any batch write", async t => {
  stubFoundry(t);
  globalThis.game = { user: { isGM: false } };
  t.after(() => delete globalThis.game);
  const actor = makeActor();
  const old = (name, slot) => ({ name, actorUuid: actor.uuid, definition: { slot }, data: { name, type: "gear" } });
  const installed = [old("Первый", "muzzle"), old("Второй", "muzzle"), old("Старый", "lining")];
  const saved = { ...state, workbench: { ...state.workbench, installed } };
  const weapon = addItem(actor, "weapon", "weapon", { weapon: saved });
  addItem(actor, "replacement", "gear", { attachment: { ...definition } });
  const draft = new WorkbenchDraft(weapon);
  assert.deepEqual([...installedAssignments(weaponVisual(weapon)).keys()], ["muzzle", "legacy-1", "legacy-2"]);
  const view = draft.view({ editable: true });
  assert.deepEqual(view.parts.map(entry => entry.category), ["Дульное устройство", "Дульное устройство", "Без категории"]);
  assert.equal(view.parts[2].legacyKey, "lining");
  assert.match(view.problem, /уже есть обвес/);
  globalThis.foundry.documents = { modifyBatch() { assert.fail("duplicate must fail before preflight"); } };
  const change = planAttachmentDrop(draft, "replacement");
  await assert.rejects(applyBuild(weapon, change.selections, draft.original), /уже есть обвес/);
  assert.ok(actor.items.has("replacement"));
  assert.equal(weapon.getFlag(moduleId, "weapon").workbench.installed.length, 3);
  const repaired = planBuild(weapon, saved, { ...draft.selections, "legacy-1": "" });
  assert.deepEqual(repaired.installed.map(entry => entry.name), ["Первый", "Старый"]);
  assert.deepEqual(repaired.restored.map(entry => entry.name), ["Второй"]);
  const explicit = planBuild(weapon, saved, { muzzle: "installed", "legacy-1": "", "legacy-2": "" });
  assert.deepEqual(explicit.restored.map(entry => entry.name), ["Второй", "Старый"]);
  const legacyImplicit = planBuild(weapon, saved, { muzzle: "installed", "legacy-1": "" });
  assert.equal(legacyImplicit.installed.at(-1), installed[2]);
});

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

test("rotated growth consumes a singleton inside the new footprint and leaves a stack as an obstacle", async t => {
  stubFoundry(t);
  const actor = makeActor();
  addItem(actor, "bag", "gear", { inventory: { w: 1, h: 1, worn: true, backpack: { id: "bag-grid", w: 8, h: 8 } } });
  const at = { surface: "bag-grid", x: 1, y: 1, rotated: true };
  const raw = { w: 4, h: 2, placement: at };
  const flags = { weapon: state, inventory: raw };
  const weapon = addItem(actor, "weapon", "weapon", flags);
  const part = addItem(actor, "long", "gear", { inventory: { w: 1, h: 1, placement: { ...at, y: 5 } },
    attachment: { ...definition, widthDelta: 1 } }, 2);
  const selections = { muzzle: part.id };
  globalThis.foundry.documents = { modifyBatch() { assert.fail("blocked build reached preflight"); } };
  await assert.rejects(applyBuild(weapon, selections, JSON.stringify(weaponVisual(weapon))), /2×5.*Соседние клетки/);
  assert.equal(part.system.quantity.value, 2);
  assert.equal(physical(weapon).w, 4);
  part.system.quantity.value = 1;
  const plan = planBuild(weapon, state, selections);
  assert.deepEqual(plan.placement, { before: { w: 2, h: 4 }, after: { w: 2, h: 5 }, placement: at, equippedSlot: null });
  assert.deepEqual(plan.consumed, [part.id]);
  flags.weapon = { ...state, workbench: { ...state.workbench, installed: plan.installed } };
  actor.items.delete(part.id);
  assert.equal(physical(weapon).w, 5);
  const [equip] = planEquip(actor, weapon, "primary");
  assert.equal(equip[`flags.${moduleId}.inventory`].w, 4);
  flags.inventory = equip[`flags.${moduleId}.inventory`];
  assert.equal(physical(weapon).w, 5);
  assert.throws(() => placementFor(weapon, snapshot(actor), { kind: "grid", surface: "bag-grid", x: 0, y: 4, rotated: true }), /за границы/);
  const moved = placementFor(weapon, snapshot(actor), { kind: "grid", ...at });
  assert.equal(moved.w, 4);
  assert.equal(transferredData(weapon, moved).flags[moduleId].inventory.w, 4);
});

test("removing a shortening part reserves the expanded weapon before returning the module", t => {
  stubFoundry(t);
  const actor = makeActor();
  addItem(actor, "bag", "gear", { inventory: { w: 1, h: 1, backpack: { id: "b", w: 8, h: 4 }, worn: true } });
  const at = { surface: "b", x: 0, y: 0, rotated: false };
  const source = { ...at, x: 5 };
  const flags = { weapon: state, inventory: { w: 5, h: 2, placement: at } };
  const weapon = addItem(actor, "weapon", "weapon", flags);
  const part = addItem(actor, "short", "gear", { inventory: { w: 1, h: 1, placement: source },
    attachment: { ...definition, widthDelta: -1 } });
  const install = planBuild(weapon, state, { muzzle: part.id });
  assert.equal(install.placement.after.w, 4);
  const [entry] = install.installed;
  entry.data.flags[moduleId].inventory.placement = { ...at, x: 4 };
  flags.weapon = { ...state, workbench: { ...state.workbench, installed: install.installed } };
  actor.items.delete(part.id);
  const blocker = addItem(actor, "neighbour", "gear", { inventory: { w: 1, h: 1, placement: { ...at, x: 4, y: 1 } } });
  assert.throws(() => planBuild(weapon, flags.weapon, {}), /5×2.*заняты/);
  assert.equal(physical(weapon).w, 4);
  actor.items.delete(blocker.id);
  const remove = planBuild(weapon, flags.weapon, {});
  assert.equal(remove.placement.after.w, 5);
  assert.equal(remove.returns[0].destination, "Вне сетки");
  assert.equal(entry.data.flags[moduleId].inventory.placement.x, 4);
});

test("geometry respects legacy definitions, signed limits and authored masks", () => {
  const base = { w: 4, h: 2, mask: ["1111", "0011"] };
  const layer = (widthDelta, heightDelta) => ({ definition: { widthDelta, heightDelta } });
  assert.deepEqual(geometryForBuild(base, [{ definition }]), base);
  assert.deepEqual(geometryForBuild(base, [layer(1, -1), layer(-1, 1)]), base);
  assert.throws(() => geometryForBuild(base, [layer(1, 0)]), /фигурного предмета/);
  assert.deepEqual(base.mask, ["1111", "0011"]);
  assert.throws(() => geometryForBuild({ w: 4, h: 2 }, [layer(0, -2)]), /от 1 до 16/);
  assert.throws(() => geometryForBuild({ w: 16, h: 2 }, [layer(1, 0)]), /от 1 до 16/);
  assert.throws(() => geometryForBuild({ w: 4, h: 2 }, [layer(0.5, 0)]), /целыми/);
});

test("growth cannot claim a disabled cell in a container mask", t => {
  stubFoundry(t);
  const actor = makeActor();
  const mask = ["11111111", "11111011", "11111111", "11111111"];
  addItem(actor, "bag", "gear", { inventory: { w: 1, h: 1, backpack: { id: "b", w: 8, h: 4, mask }, worn: true } });
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state,
    inventory: { w: 4, h: 2, placement: { surface: "b", x: 1, y: 1, rotated: false } } });
  const part = addItem(actor, "long", "gear", { attachment: { ...definition, widthDelta: 1 } });
  assert.throws(() => planBuild(weapon, state, { muzzle: part.id }), /5×2.*закрытая клетка/);
  assert.deepEqual(snapshot(actor).bySurface.get("b").mask, mask);
  assert.equal(physical(weapon).w, 4);
});

test("after preflight an occupied extension prevents the entire document batch", async t => {
  stubFoundry(t);
  const actor = makeActor();
  addItem(actor, "bag", "gear", { inventory: { w: 1, h: 1, backpack: { id: "b", w: 8, h: 4 }, worn: true } });
  const at = { surface: "b", x: 1, y: 1, rotated: false };
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state, inventory: { w: 4, h: 2, placement: at } });
  const part = addItem(actor, "long", "gear", { attachment: { ...definition, widthDelta: 1 } });
  let preflights = 0;
  globalThis.foundry.documents = { async modifyBatch(operations) {
    assert.ok(operations.every(op => op.dryRun), "no writes after a neighbour moved");
    preflights++;
    addItem(actor, "blocker", "gear", { inventory: { w: 1, h: 1, placement: { ...at, x: 5 } } });
  } };
  await assert.rejects(applyBuild(weapon, { muzzle: part.id }, JSON.stringify(weaponVisual(weapon))), /Соседние клетки/);
  assert.equal(preflights, 1);
  assert.equal(physical(weapon).w, 4);
  assert.ok(actor.items.has(part.id));
});

test("the GM attachment editor saves signed dimensions and rejects fractions", async t => {
  globalThis.game = { user: { isGM: true } };
  t.after(() => delete globalThis.game);
  const part = addItem(makeActor(), "part", "gear", {});
  let saved;
  part.setFlag = (scope, key, value) => { assert.equal(key, "attachment"); saved = value; };
  await saveAttachment(part, new Map([["slot", "muzzle"], ["widthDelta", "-1"], ["heightDelta", "2"]]));
  assert.equal(saved.widthDelta, -1);
  assert.equal(saved.heightDelta, 2);
  await assert.rejects(saveAttachment(part, new Map([["slot", "muzzle"], ["widthDelta", "1.5"]])), /целыми/);
  assert.equal(saved.widthDelta, -1);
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

test("a direct fit keeps other draft choices and a stale return never writes", async t => {
  stubFoundry(t);
  const actor = makeActor();
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state });
  addItem(actor, "original", "gear", { attachment: definition, inventory: { w: 1, h: 1, placement } });
  const { installed } = planBuild(weapon, state, { muzzle: "original" });
  actor.items.delete("original");
  weapon.getFlag = (_module, key) => key === "weapon" && { ...state, workbench: { ...state.workbench, installed } };
  addItem(actor, "replacement", "gear", { attachment: { ...definition, damage: 4 } });
  addItem(actor, "sight", "gear", { attachment: { ...definition, slot: "sight", boost: 1 } });
  addItem(actor, "wrong-family", "gear", { attachment: { ...definition, family: "other" } });
  const draft = new WorkbenchDraft(weapon);
  draft.selections.sight = "sight";
  assert.throws(() => planAttachmentDrop(draft, "wrong-family"), /несовместим/);
  const drop = planAttachmentDrop(draft, "replacement");
  assert.equal(drop.selections.sight, "sight");
  assert.equal(drop.selections.muzzle, "replacement");
  assert.match(drop.text, /Снимется original/);
  assert.match(drop.returns[0].destination, /столбец 1, строка 1/);
  assert.deepEqual(drop.returns[0].placement, placement);
  addItem(actor, "blocker", "gear", { inventory: { w: 1, h: 1, placement } });
  globalThis.foundry.documents = { modifyBatch() { assert.fail("stale forecast must fail before preflight"); } };
  await assert.rejects(applyBuild(weapon, drop.selections, draft.original, drop.returns), /Место возврата/);
  assert.ok(actor.items.has("replacement"));
  assert.deepEqual(weapon.getFlag(moduleId, "weapon").workbench.installed, installed);
  assert.equal(planAttachmentDrop(draft, "replacement").returns[0].destination, "Вне сетки");
});

test("the modification draft previews full budget, blocks overflow and credits replacements", async t => {
  stubFoundry(t);
  globalThis.game = { user: { isGM: false } };
  t.after(() => delete globalThis.game);
  const actor = makeActor();
  const weapon = addItem(actor, "weapon", "weapon", { weapon: state });
  weapon.system.hardpoints = { value: 5 };
  addItem(actor, "original", "gear", { attachment: { ...definition, slot: "stock", hardpoints: 3 } });
  const { installed } = planBuild(weapon, state, { stock: "original" });
  actor.items.delete("original");
  const equipped = { ...state, workbench: { ...state.workbench, installed } };
  weapon.getFlag = (_module, key) => key === "weapon" && equipped;
  addItem(actor, "two", "gear", { attachment: { ...definition, hardpoints: 2 } });
  addItem(actor, "three", "gear", { attachment: { ...definition, hardpoints: 3, damage: 3 } });
  addItem(actor, "replacement", "gear", { attachment: { ...definition, slot: "stock", hardpoints: 3 } });
  const draft = new WorkbenchDraft(weapon);
  const read = () => draft.view({ editable: true });

  assert.deepEqual(read().effects, []);
  assert.deepEqual(read().parts.map(part => part.name), ["original"]);
  draft.selections = planAttachmentDrop(draft, "two").selections;
  assert.equal(read().budget.used, 5);
  assert.equal(read().canApply, true);
  assert.equal(read().fill, 100);
  assert.ok(read().effects.includes("Основной: +2 к урону"));
  draft.selections = planAttachmentDrop(draft, "three").selections;
  assert.equal(read().budget.used, 6);
  assert.equal(read().problem, "Не хватает 1 HP");
  assert.equal(read().canApply, false);
  assert.ok(read().effects.includes("Основной: +3 к урону"));
  assert.equal(read().sprite.layers.length, 2);
  globalThis.foundry.documents = { modifyBatch() { assert.fail("overflow must fail before preflight"); } };
  await assert.rejects(applyBuild(weapon, draft.selections, draft.original), /Не хватает 1 HP/);
  assert.ok(actor.items.has("three"));
  assert.equal(weapon.getFlag(moduleId, "weapon").workbench.installed[0].name, "original");

  draft.selections.stock = "";
  assert.equal(read().budget.used, 3);
  assert.equal(read().canApply, true);
  draft.reset();
  draft.selections = planAttachmentDrop(draft, "two").selections;
  draft.selections = planAttachmentDrop(draft, "replacement").selections;
  assert.equal(read().budget.used, 5);
  assert.equal(read().parts.find(part => part.name === "replacement").replaces, "original");
  assert.equal(read().canApply, true);
  weapon.system.hardpoints.value = 4;
  assert.equal(read().canApply, false);
  await assert.rejects(applyBuild(weapon, draft.selections, draft.original), /Сборка изменилась/);
  weapon.system.hardpoints.value = 5;
  draft.reset();
  assert.equal(read().budget.used, 3);
  assert.equal(read().dirty, false);
});
