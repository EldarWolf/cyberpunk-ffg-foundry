import assert from "node:assert/strict";
import test from "node:test";
import { planReload } from "../modules/cyberpunk-ffg-armory/scripts/ammo.mjs";
import { backpackDespair, backpackPending, backpackRule, loadedSources } from "../modules/cyberpunk-ffg-armory/scripts/ammo-reserve.mjs";
import { attachmentProfiles, planBuild } from "../modules/cyberpunk-ffg-armory/scripts/attachments.mjs";
import { planReminderRepair, planUse } from "../modules/cyberpunk-ffg-armory/scripts/consumables.mjs";
import { combatSources, planEquip, primaryLoadout, validatePlatformChange } from "../modules/cyberpunk-ffg-armory/scripts/equipment.mjs";
import { planLibraryImport } from "../modules/cyberpunk-ffg-armory/scripts/intake.mjs";
import { placeAsUser } from "../modules/cyberpunk-ffg-armory/scripts/grid-placement.mjs";
import { firstFit, itemTransferOperations, moveItemNow, placementFor, requireInventoryAccess, snapshot } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { qualityProjection } from "../modules/cyberpunk-ffg-armory/scripts/native-projection.mjs";
import { moduleId, spendShot, activeProfile } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { appendProfileTemplate, saveProfiles } from "../modules/cyberpunk-ffg-armory/scripts/profile-authoring.mjs";
import { protectionChanges } from "../modules/cyberpunk-ffg-armory/scripts/protection-effects.mjs";
import { fixtureList, installFixtures, removeFixtures } from "../modules/cyberpunk-ffg-armory/scripts/qa-fixtures.mjs";
import { mergeQualities, qualityEffects } from "../modules/cyberpunk-ffg-armory/scripts/qualities.mjs";
import { planMerge, planSplit } from "../modules/cyberpunk-ffg-armory/scripts/stacks.mjs";
import { rangeDifficulty } from "../modules/cyberpunk-ffg-armory/scripts/attack.mjs";

const itemFlags = key => `flags.${moduleId}.${key}`;
const location = (surface, x = 0, y = 0) => ({ surface, x, y, rotated: false });
const pocket = (number, claim) => ({ ...location(`pocket-${number}`), ...(claim ? { claim } : {}) });

function makeActor(id = "qa") {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  items.some = fn => Array.from(items.values()).some(fn);
  return { uuid: `Actor.${id}`, isOwner: true, type: "character", items, effects: [] };
}

function item(actor, id, type, flags, quantity = 1, system = {}) {
  const data = { _id: id, name: type === "ammo" ? "Ammo" : id, type: type === "ammo" ? "gear" : type,
    img: "fake.png", flags: { [moduleId]: flags }, system: { quantity: { value: quantity }, ...system } };
  const doc = { ...data, id, uuid: `${actor?.uuid ?? "World"}.Item.${id}`, actor, isOwner: true,
    documentName: "Item", getFlag: (_scope, key) => flags[key], toObject: () => structuredClone(data) };
  actor?.items.set(id, doc);
  return doc;
}

const gear = (actor, id, inventory) => item(actor, id, "gear", { inventory });
const config = (id, kind, accessTier, open) => ({ id, kind, accessTier, open, sections: [{ id: "main", w: 4, h: 4 }] });

test("old residents win collision order and carried personal cells are available for intake", () => {
  const actor = makeActor();
  const newer = gear(actor, "a-new", { w: 1, h: 1, placement: pocket(1, { id: "claim-a", at: 9 }) });
  const old = gear(actor, "z-resident", { w: 1, h: 1, placement: pocket(1) });
  const state = snapshot(actor);
  assert.deepEqual(state.bySurface.get("pocket-1").occupants.map(row => row.item), [old]);
  assert.deepEqual(state.displaced, [newer]);
  const large = gear(actor, "large", { w: 2, h: 2 });
  assert.equal(firstFit(large, state, { personal: true }).surface, "personal");
});

test("the grid authority checks ownership and keeps the losing claim at its previous position", async () => {
  const actor = makeActor();
  actor.documentName = "Actor";
  actor.testUserPermission = user => user.isGM || user.id === "owner";
  const gm = { id: "gm", isGM: true };
  const player = { id: "owner", isGM: false };
  const first = gear(actor, "0000000000000001", { placement: pocket(2) });
  const second = gear(actor, "0000000000000002", { placement: pocket(3) });
  for (const piece of [first, second]) {
    piece.testUserPermission = actor.testUserPermission;
    piece.setFlag = async (scope, key, value) => {
      await Promise.resolve();
      piece.flags[scope][key] = value;
      return piece;
    };
  }
  const request = item => ({ actorUuid: actor.uuid, itemId: item.id, ...location("pocket-1") });
  await assert.rejects(placeAsUser({ id: "observer" }, actor, request(first)), /нет прав/);
  const [accepted, rejected] = await Promise.allSettled([
    placeAsUser(gm, actor, request(first)),
    placeAsUser(player, actor, request(second)),
  ]);
  assert.equal(accepted.status, "fulfilled");
  assert.match(rejected.reason.message, /не помещается/);
  assert.equal(first.getFlag(moduleId, "inventory").placement.surface, "pocket-1");
  assert.deepEqual(second.getFlag(moduleId, "inventory").placement, pocket(3));
});

test("a stale workshop draft cannot replace a profile selected by another owner", async t => {
  const actor = makeActor();
  const profile = { id: "main", label: "Main", skill: "Ranged: Light", damage: 5, critical: 3 };
  const profiles = [profile, { ...profile, id: "secondary", label: "Secondary" }];
  const before = { activeId: "main", profiles };
  const state = { ...before, activeId: "secondary" };
  const weapon = item(actor, "rifle", "weapon", { weapon: state });
  let updates = 0;
  weapon.update = async () => { updates++; };
  globalThis.game = { user: { isGM: true } };
  t.after(() => delete globalThis.game);
  const draft = { ...before, profiles: [{ ...profile, label: "Stale edit" }, profiles[1]] };
  await assert.rejects(saveProfiles(weapon, draft, JSON.stringify(before)), /Профили изменились/);
  assert.equal(updates, 0);
  assert.deepEqual(weapon.getFlag(moduleId, "weapon"), state);
});

test("workshop adds a template without replacing edited profiles or their active selection", () => {
  const tool = item(undefined, "tool", "gear", {});
  const prior = { id: "melee", label: "Edited", damage: 1 };
  const next = appendProfileTemplate(tool, { activeId: prior.id, profiles: [prior] }, "melee");
  assert.equal(next.activeId, prior.id);
  assert.equal(next.profiles[0], prior);
  assert.deepEqual(next.profiles[1], { id: "melee-2", label: "Ближний бой", skill: "Melee", damage: 0,
    critical: 0, range: "Engaged", qualities: [] });
});

test("the SWTEST kit installs by its fixture roles and removes only its stamped Items", async t => {
  const actor = makeActor();
  actor.getFlag = (_scope, key) => key === "qaHarness" ? "armory-c" : null;
  const existing = gear(actor, "unrelated", {});
  existing.name = fixtureList()[0].name;
  actor.createEmbeddedDocuments = async (_type, records) => records.map((entry, index) =>
    item(actor, `seed-${index}`, entry.type, entry.flags[moduleId]));
  actor.deleteEmbeddedDocuments = async (_type, ids) => ids.map(id => {
    const doc = actor.items.get(id);
    actor.items.delete(id);
    return doc;
  });
  globalThis.game = { world: { id: "swtest" }, user: { isGM: true } };
  t.after(() => delete globalThis.game);
  assert.equal((await installFixtures(actor)).created, fixtureList().length);
  assert.equal((await installFixtures(actor)).created, 0);
  assert.equal(await removeFixtures(actor), fixtureList().length);
  assert.equal(await removeFixtures(actor), 0);
  assert.equal(actor.items.get(existing.id), existing);
  globalThis.game.user.isGM = false;
  await assert.rejects(installFixtures(actor), /тестового актёра/);
});

test("native protection fills the armour projection while preserving native contributions and readiness", () => {
  const actor = makeActor();
  const weapon = { activeId: "main", profiles: [{ id: "main" }] };
  const projection = attributes => ({ flags: { [moduleId]: { qualityMirror: "stats" } }, system: { attributes } });
  const vest = item(actor, "vest", "armour", { weapon, inventory: { equippedSlot: "armour" } }, 1,
    { equippable: { equipped: true }, soak: { value: 2 }, defence: { value: 0 },
      itemmodifier: [projection({ soak: { value: 2 }, defence: { value: 1 } })] });
  vest.effects = [{ name: "(inherent)", transfer: true, disabled: false,
    changes: [{ key: "system.stats.soak.value", value: 2 }] }];
  assert.deepEqual(protectionChanges(vest), [["system.stats.soak.value", 2], ["system.stats.defence.melee", 1],
    ["system.stats.defence.ranged", 1]]);
  const guarded = item(actor, "guarded", "weapon", { weapon, inventory: { equippedSlot: "holster" } }, 1,
    { equippable: { equipped: true }, itemmodifier: [projection({ melee: { value: 1 }, ranged: { value: 2 } })] });
  assert.deepEqual(protectionChanges(guarded), []);
  guarded.flags[moduleId].inventory.equippedSlot = "primary";
  assert.deepEqual(protectionChanges(guarded), [["system.stats.defence.melee", 1], ["system.stats.defence.ranged", 2]]);
});

test("nested case inherits its ancestor lock and refuses a third container", () => {
  const actor = makeActor();
  const outer = gear(actor, "outer", { container: config("pack", "backpack", "closed", false) });
  const pouch = gear(actor, "pouch", { container: config("pouch", "pouch", "quick", true), placement: location("pack/main") });
  const target = gear(actor, "target", { placement: location("pouch/main") });
  const third = gear(actor, "third", { container: config("third", "case", "quick", true) });
  assert.throws(() => requireInventoryAccess(target), /открой/);
  outer.getFlag(moduleId, "inventory").container.open = true;
  assert.doesNotThrow(() => requireInventoryAccess(target));
  assert.throws(() => placementFor(third, snapshot(actor), { kind: "grid", ...location("pouch/main", 2) }), /один уровень/);
  assert.throws(() => placementFor(outer, snapshot(actor), { kind: "grid", ...location("pouch/main", 2) }), /уровень|себя/);
  assert.equal(pouch.getFlag(moduleId, "inventory").placement.surface, "pack/main");
});

test("a transfer moves the entire subtree and refuses an occupied container ID", t => {
  const origin = makeActor("source");
  const target = makeActor("target");
  const pack = gear(origin, "pack", { container: config("bag", "backpack", "deep", true) });
  const pouch = gear(origin, "pouch", { container: config("pouch", "case", "quick", true), placement: location("bag/main", 2) });
  const trophy = gear(origin, "trophy", { placement: location("pouch/main", 1) });
  globalThis.foundry = { utils: { setProperty(data, _path, value) { data.flags[moduleId].inventory = value; } } };
  t.after(() => delete globalThis.foundry);
  const [create, remove] = itemTransferOperations(pack, target, { kind: "loose" });
  assert.deepEqual(remove.ids, [pack.id, pouch.id, trophy.id]);
  assert.deepEqual(create.data[2].flags[moduleId].inventory.placement, location("pouch/main", 1));
  assert.equal(remove.cpInventoryTransfer, true);
  gear(target, "other", { container: config("pouch", "case", "quick", true) });
  assert.throws(() => itemTransferOperations(pack, target, { kind: "loose" }), /уже есть/);
});

test("equipment swap plans both native flags, and a two-handed weapon rejects an occupied offhand", () => {
  const actor = makeActor();
  const twoHanded = item(actor, "big", "weapon", { inventory: { twoHanded: true } }, 1, { equippable: { equipped: false } });
  const first = item(actor, "first", "weapon", { inventory: { equippedSlot: "primary" } }, 1, { equippable: { equipped: true } });
  const second = item(actor, "second", "weapon", { inventory: { equippedSlot: "offhand" } }, 1, { equippable: { equipped: true } });
  assert.throws(() => planEquip(actor, twoHanded, "primary"), /Primary 3\/2/);
  const swapped = planEquip(actor, first, "offhand");
  assert.deepEqual(swapped.map(update => [update._id, update[itemFlags("inventory")].equippedSlot, update["system.equippable.equipped"]]),
    [[first.id, "offhand", true], [second.id, "primary", true]]);
  assert.equal(planEquip(actor, first, "primary").length, 0);
});

test("Primary preserves legacy capacity modifiers and orders the two hands and carried weapons", () => {
  const actor = makeActor();
  actor.flags = { "cm-core": { equipmentModifiers: { primaryCapacity: [1, 1] } } };
  const main = item(actor, "main", "weapon", { inventory: { equippedSlot: "primary" } });
  const hand = item(actor, "hand", "weapon", { inventory: { equippedSlot: "offhand" } });
  const large = item(actor, "rifle", "weapon", { inventory: { twoHanded: true } });
  const extra = planEquip(actor, large, "primary", { append: true });
  assert.equal(extra[0][itemFlags("inventory")].equippedSlot, "primary-3");
  large.flags[moduleId].inventory = extra[0][itemFlags("inventory")];
  assert.deepEqual(primaryLoadout(actor).itemIds, [main.id, hand.id, large.id]);
  assert.equal(primaryLoadout(actor).used, 4);
  assert.equal(primaryLoadout(actor).offhand, hand);
  const readied = planEquip(actor, large, "primary", { ready: true });
  for (const update of readied) actor.items.get(update._id).flags[moduleId].inventory = update[itemFlags("inventory")];
  assert.deepEqual(primaryLoadout(actor).itemIds, [large.id, main.id, hand.id]);
  assert.equal(primaryLoadout(actor).offhand, null);
  assert.throws(() => planEquip(actor, large, "holster"), /не подходит/);
});

test("an over-capacity profile switch is refused and combat rank starts with prepared equipment", () => {
  const actor = makeActor();
  const profile = { id: "p", skill: "Ranged: Light", hands: 1 };
  const weapon = { activeId: "p", profiles: [profile, { ...profile, id: "heavy", hands: 2 }] };
  const main = item(actor, "main", "weapon", { inventory: { equippedSlot: "primary" }, weapon });
  const offhand = item(actor, "off", "weapon", { inventory: { equippedSlot: "offhand" }, weapon });
  const sidearm = item(actor, "sidearm", "weapon", { inventory: { equippedSlot: "holster" }, weapon });
  const melee = item(actor, "knife", "weapon", { inventory: { equippedSlot: "melee" }, weapon: {
    activeId: "p", profiles: [{ ...profile, skill: "Melee" }],
  } });
  const integrated = item(actor, "vest", "armour", { inventory: { equippedSlot: "armour" }, weapon });
  const quick = item(actor, "pocket", "weapon", { inventory: { placement: pocket(1) }, weapon });
  assert.throws(() => validatePlatformChange(main, { ...weapon, activeId: "heavy" }), /Primary/);
  assert.throws(() => validatePlatformChange(sidearm, { ...weapon, activeId: "heavy" }), /слота/);
  assert.deepEqual(combatSources(actor).map(({ item, channel }) => [item.id, channel]),
    [[main.id, "primary"], [offhand.id, "offhand"], [sidearm.id, "sidearm"], [melee.id, "melee"],
      [integrated.id, "integrated"], [quick.id, "quick"]]);
});

test("a descendant veto rejects the transfer during Foundry preflight with no copies", async t => {
  const origin = makeActor("source");
  const target = makeActor("target");
  const box = gear(origin, "box", { container: config("box", "backpack", "deep", true) });
  gear(origin, "battery", { placement: location("box/main") });
  let attemptedWrite = false;
  globalThis.foundry = { utils: { setProperty(data, _path, value) { data.flags[moduleId].inventory = value; } },
    documents: { async modifyBatch(ops) {
      attemptedWrite ||= !ops.every(op => op.dryRun);
      ops[1].ids = ["box"];
      return [];
    } },
  };
  t.after(() => delete globalThis.foundry);
  await assert.rejects(moveItemNow(box, target, { kind: "loose" }), /до записи/);
  assert.equal(attemptedWrite, false);
  assert.equal(origin.items.size, 2);
  assert.equal(target.items.size, 0);
});

test("partial merges respect limits; splitting refuses the source cell and stale retries", t => {
  const actor = makeActor();
  const stack = { key: "qa-cells", max: 8 };
  const a = item(actor, "s1", "ammo", { inventory: { stack, placement: pocket(1) } }, 6);
  const b = item(actor, "s2", "ammo", { inventory: { stack, placement: pocket(2) } }, 5);
  globalThis.foundry = { utils: { setProperty(data, _path, value) { data.flags[moduleId].inventory = value; } } };
  t.after(() => delete globalThis.foundry);
  assert.deepEqual(planMerge(a, b, 6, 5)[0].updates, [
    { _id: b.id, "system.quantity.value": 8 }, { _id: a.id, "system.quantity.value": 3 },
  ]);
  assert.throws(() => planSplit(a, 2, 6, { kind: "grid", ...pocket(1) }), /не помещается/);
  assert.throws(() => planSplit(a, 2, 5, { kind: "loose" }), /Количество изменилось/);
  assert.equal(planSplit(a, 2, 6, { kind: "loose" })[1].data[0].system.quantity.value, 2);
});

test("same ammunition from two sources consumes FIFO and returns exact unspent quantities", () => {
  const actor = makeActor();
  const ammo = { family: "cell", ammoKey: "std", damageBonus: 0 };
  const a = item(actor, "p1", "ammo", { ammo }, 3);
  const b = item(actor, "p2", "ammo", { ammo }, 4);
  const hot = item(actor, "hot", "ammo", { ammo: { family: "cell", ammoKey: "hot", damageBonus: 3 } }, 8);
  const profile = { id: "p", magazine: { family: "cell", capacity: 6 }, damage: 5, critical: 3 };
  const initial = { profiles: [profile], activeId: "p" };
  const weapon = item(actor, "w", "weapon", { weapon: initial });
  const plan = planReload(weapon, initial, [a, b]);
  const loaded = plan.updates.at(-1)[itemFlags("weapon")];
  assert.deepEqual(activeProfile(loaded).loaded.sources.map(source => source.rounds), [3, 3]);
  a.system.quantity.value = 0;
  b.system.quantity.value = 1;
  const fired = spendShot(loaded, activeProfile(loaded), "shot");
  assert.deepEqual(activeProfile(fired).loaded.sources.map(source => source.rounds), [2, 3]);
  const switched = planReload(weapon, fired, hot);
  assert.deepEqual(switched.updates.slice(0, 3), [["_", hot.id, 2], ["_", a.id, 2], ["_", b.id, 4]]
    .map(([, _id, count]) => ({ _id, "system.quantity.value": count })));
  assert.throws(() => planReload(weapon, fired, [b, hot]), /смешаны/);
  assert.equal(spendShot(loaded, { ...activeProfile(loaded), magazine: { tracking: "narrative" } }, "narrative"), loaded);
});

test("Backpack is dormant by default and an opted-in ammo quality reserves three physical Items", () => {
  const actor = makeActor();
  const ammo = { family: "cell", ammoKey: "charge", damageBonus: 0, effects: { addQualities: ["Backpack"] } };
  const supplies = ["a", "b", "c"].map(name => item(actor, name, "ammo", { ammo }, 1));
  const original = { id: "p", magazine: { family: "cell", capacity: 6 }, damage: 5, critical: 3 };
  const weapon = item(actor, "gun", "weapon", {});
  const state = { activeId: "p", profiles: [original] };
  assert.equal(backpackRule(original, [], ammo), false);
  assert.deepEqual(planReload(weapon, state, supplies[0]).deletions, []);
  const profile = { ...original, houseRules: { backpack: true } };
  const optIn = { ...state, profiles: [profile] };
  assert.equal(backpackRule(profile, [{ definition: { removeQualities: ["Backpack"] } }], ammo), true);
  assert.equal(backpackRule({ ...profile, qualities: ["Backpack"] }, [{ definition: { removeQualities: ["Backpack"] } }], {}), false);
  actor.items.delete("c");
  assert.throws(() => planReload(weapon, optIn, supplies[0]), /нужно 3/);
  actor.items.set("c", supplies[2]);
  const plan = planReload(weapon, optIn, supplies[0], { time: 160, loadId: "fresh-test" });
  assert.deepEqual(plan.deletions, ["a", "b", "c"]);
  const loaded = plan.updates.at(-1)[itemFlags("weapon")];
  assert.equal(activeProfile(loaded).loaded.rounds, 6);
  assert.equal(backpackPending(activeProfile(loaded).loaded, 459), true);
  assert.equal(backpackPending(activeProfile(loaded).loaded, 460), false);
  assert.deepEqual(planReload(weapon, loaded, supplies[0]).updates, []);
  const fired = spendShot(loaded, activeProfile(loaded), "shot");
  assert.equal(activeProfile(fired).loaded.rounds, 5);
  assert.deepEqual(loadedSources(activeProfile(fired).loaded), []);
  const message = (load, despair) => ({ getFlag: () => ({ itemUuid: weapon.uuid, profileId: "p", backpackLoadId: load, despair }) });
  assert.equal(backpackDespair(weapon, activeProfile(fired), message("old-charge", 1)), false);
  assert.equal(backpackDespair(weapon, activeProfile(fired), message("fresh-test", 0)), false);
  assert.equal(backpackDespair(weapon, activeProfile(fired), message("fresh-test", 1)), true);
});

test("attachment HP, integrated profiles, FFG range and native display preserve underlying data", t => {
  const actor = makeActor();
  const profile = { id: "base", label: "Base", skill: "Ranged: Light", damage: 5, critical: 3 };
  const state = { activeId: "base", profiles: [profile] };
  const gun = item(actor, "rifle", "weapon", { weapon: state }, 1, { hardpoints: { value: 1 } });
  const mount = item(actor, "mount", "itemattachment", { attachment: {
    slot: "sight", hardpoints: 2, profiles: [{ ...profile, id: "aux" }],
  } });
  globalThis.foundry = { utils: { randomID: () => "projection-test",
    setProperty(data, _path, value) { data.flags[moduleId].inventory = value; } } };
  t.after(() => delete globalThis.foundry);
  assert.throws(() => planBuild(gun, state, { sight: mount.id }), /очков крепления/);
  mount.getFlag(moduleId, "attachment").hardpoints = 1;
  const planned = planBuild(gun, state, { sight: mount.id });
  const withAttachment = attachmentProfiles(state, planned.installed);
  assert.equal(withAttachment.profiles[1].id, "attachment-sight-aux");
  assert.equal(attachmentProfiles(withAttachment, []).profiles.length, 1);
  assert.equal(rangeDifficulty("Ranged: Heavy", "Engaged"), 3);
  assert.equal(rangeDifficulty("Ranged: Light", "Short"), 1);
  assert.throws(() => rangeDifficulty("Brawl", "Short"), /Engaged/);
  const armour = item(actor, "vest", "armour", {}, 1, { itemmodifier: [{ name: "Original", system: { attributes: {} } }] });
  const mirrored = qualityProjection(armour, { ...state, armourQualities: ["Superior"], workbench: {
    installed: [{ definition: { soak: 2, defence: 1 } }],
  } });
  assert.equal(mirrored[0].name, "Original");
  const projection = mirrored.find(entry => entry.flags?.[moduleId]?.qualityMirror === "stats");
  assert.equal(projection.system.attributes.soak.value, 3);
  assert.equal(projection.system.rank, 1);
  const qualities = mergeQualities(["accurate 1", "Unknown X 3"], [{ addQualities: ["accurate 3"], removeQualities: ["Unknown X"] }]);
  assert.equal(qualityEffects(qualities).boost, 3);
});

test("legacy reminder repair restores the original timing and never reactivates a disabled effect", () => {
  const actor = makeActor();
  const supply = item(actor, "stim", "gear", { consumable: { mode: "effect", units: 1, key: "stim" } }, 2);
  const legacy = { sourceItemId: supply.id, sourceItemUuid: supply.uuid, sourceKey: "Stim Pack" };
  const flags = { "cm-core": { consumableReminder: legacy } };
  const data = { disabled: true, transfer: true, statuses: ["existing"],
    duration: { rounds: 2, startTime: 123, startRound: 4, startTurn: 1 }, flags };
  const effect = { id: "effect", getFlag: (scope, key) => flags[scope]?.[key], toObject: () => structuredClone(data) };
  actor.effects.push(effect);
  const [updates] = planReminderRepair(actor);
  assert.deepEqual(updates, {
    _id: effect.id, transfer: false, showIcon: 2, statuses: ["existing", "cm-consumable-reminder-stim-pack"],
    duration: { value: 2, units: "rounds", expiry: null }, "start.time": 123, "start.round": 4, "start.turn": 1,
    [itemFlags("consumableEffect")]: "cp-consumable-stim",
  });
  Object.assign(data, { transfer: false, showIcon: 2, statuses: updates.statuses, duration: updates.duration,
    start: { time: 123, round: 4, turn: 1 } });
  flags[moduleId] = { consumableEffect: "cp-consumable-stim" };
  assert.deepEqual(planReminderRepair(actor), []);
  assert.equal(data.disabled, true);
  assert.equal(supply.system.quantity.value, 2);
});

test("effect refresh and denial plan a single use; library rejects mixed invalid input and detects duplicates", t => {
  const actor = makeActor();
  const gearItem = item(actor, "drug", "gear", { consumable: {
    mode: "effect", units: 1, key: "stimulant", stacking: "deny", duration: { value: 2, unit: "rounds" },
  } }, 3);
  actor.effects.push({ id: "native-id", getFlag: () => "cp-consumable-stimulant" });
  const request = { id: "use-1", mode: "effect", expected: 3 };
  assert.throws(() => planUse(gearItem, request), /уже действует/);
  gearItem.getFlag(moduleId, "consumable").stacking = "refresh";
  globalThis.game = { time: { worldTime: 50 }, combat: { id: "combat", turn: 1, round: 2 } };
  t.after(() => delete globalThis.game);
  const [, refresh] = planUse(gearItem, request);
  assert.equal(refresh.action, "update");
  assert.deepEqual(refresh.updates[0].duration, { value: 2, units: "rounds" });
  assert.equal(refresh.updates[0]._id, "native-id");
  assert.equal(gearItem.system.quantity.value, 3);
  const row = { sourceId: "qa_item", item: { name: "World item", type: "gear" } };
  assert.throws(() => planLibraryImport([row, { name: "bad", type: "vehicle" }], []), /некорректный/);
  assert.equal(planLibraryImport([row, row], []).records.length, 1);
  assert.deepEqual(planLibraryImport([row], [{ getFlag: () => "qa_item" }]).duplicates, ["qa_item"]);
});
