import assert from "node:assert/strict";
import test from "node:test";
import { cmMigration, planCmData, readLegacy } from "../modules/cyberpunk-ffg-armory/scripts/cm-migration.mjs";
import { createArmouryApi } from "../modules/cyberpunk-ffg-armory/scripts/public-api.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { schemaApi } from "../modules/cyberpunk-ffg-armory/scripts/schema.mjs";

const cp = key => `flags.${moduleId}.${key}`;
const old = "cm-core";
const pocket = { parent: { kind: "root", id: "pockets" }, sectionId: "p1", x: 0, y: 0 };

function actor() {
  const items = new Map();
  items[Symbol.iterator] = items.values;
  return { documentName: "Actor", uuid: "Actor.qa", isOwner: true, items, flags: {},
    system: { skills: { rangedlight: { name: "Ranged: Light" } } } };
}

function addItem(owner, id, type, legacy, current = undefined) {
  const flags = { [old]: legacy, [moduleId]: current };
  const item = { id, uuid: owner ? `${owner.uuid}.Item.${id}` : `Item.${id}`,
    documentName: "Item", type, actor: owner, isOwner: true, flags, system: { quantity: { value: 1 } }, effects: [],
    getFlag(scope, field) { return this.flags[scope]?.[field]; } };
  owner?.items.set(id, item);
  return item;
}

function passport(version, width, height, placement, container) {
  return { schemaVersion: { inventory: version }, inventory: { physical: { width, height }, placement, container } };
}

function applyFlags(owner, updates) {
  return updates.map(({ _id, ...changes }) => {
    const item = owner.items.get(_id);
    item.flags[moduleId] ??= {};
    for (const [path, value] of Object.entries(changes)) {
      if (path.startsWith(`flags.${moduleId}.`)) item.flags[moduleId][path.split(".").at(-1)] = structuredClone(value);
    }
    return item;
  });
}

test("migrates inventory v3-v5 with rotated coordinates, existing occupants and claim order", () => {
  const owner = actor();
  const legacyBag = { kind: "backpack", sections: [{ id: "main", w: 5, h: 4 }], instanceId: "bag-a" };
  owner.flags[old] = { schemaVersion: { equipment: 2 }, equipment: { slots: { back: "bag", weaponSlot1: "original" } } };
  addItem(owner, "bag", "gear", passport(3, 2, 2, null, legacyBag));
  addItem(owner, "weapon", "weapon", passport(5, 2, 1,
    { parent: { kind: "container", id: "bag-a" }, sectionId: "main", x: 4, y: 1, rotated: true }));
  addItem(owner, "young", "gear", passport(5, 1, 1, { ...pocket, claim: { id: "new", at: 20 } }));
  addItem(owner, "resident", "gear", passport(4, 1, 1, pocket));
  addItem(owner, "conflict", "gear", passport(4, 1, 1, { ...pocket, sectionId: "p2" }));
  const current = { inventory: { w: 1, h: 1, placement: { surface: "pocket-2", x: 0, y: 0, rotated: false } } };
  const placed = addItem(owner, "existing", "gear", passport(5, 1, 1, pocket), current);
  addItem(owner, "rig", "gear", passport(5, 2, 2, null, { kind: "rig", sections: [{ id: "part", w: 2, h: 2 }] }));
  addItem(owner, "new-version", "gear", passport(6, 1, 1, null));
  const original = JSON.stringify(Array.from(owner.items).map(item => item.flags[old]));
  const plan = planCmData(owner);
  assert.deepEqual(plan.issues.map(issue => [issue.uuid.split(".").at(-1), issue.area]).sort(),
    [["conflict", "placement"], ["new-version", "inventory"], ["qa", "equipment"], ["young", "placement"]]);
  applyFlags(owner, plan.itemUpdates);
  assert.deepEqual(owner.items.get("bag").getFlag(moduleId, "inventory").backpack, { id: "bag-a", w: 5, h: 4 });
  assert.equal(owner.items.get("bag").getFlag(moduleId, "inventory").worn, true);
  assert.equal(owner.items.get("rig").getFlag(moduleId, "inventory").container.kind, "rig");
  assert.deepEqual(owner.items.get("weapon").getFlag(moduleId, "inventory").placement,
    { surface: "bag-a", x: 4, y: 1, rotated: true });
  assert.equal(owner.items.get("resident").getFlag(moduleId, "inventory").placement.surface, "pocket-1");
  assert.equal(owner.items.get("young").getFlag(moduleId, "inventory").placement, null);
  assert.equal(owner.items.get("conflict").getFlag(moduleId, "inventory").placement, null);
  assert.deepEqual(placed.flags[moduleId], current);
  assert.deepEqual(readLegacy(owner).equipment.primary.itemIds, ["original"]);
  assert.equal(JSON.stringify(Array.from(owner.items).map(item => item.flags[old])), original);
  assert.equal(planCmData(owner).itemUpdates.length, 0);
});

test("migrates existing magazine and preserves unsupported reserve rules without minting ammo", () => {
  const owner = actor();
  const ammoItem = addItem(owner, "cells", "gear", {
    armoury: { ammoDefinition: { ammoKey: "cells", ammoType: "Cell", reloadUnits: 1, effects: { damage: 3 } } },
  });
  const oldProfile = {
    id: "primary", skill: "Ranged: Light", crit: 3, damage: 5,
    ammo: { tracking: "perShot", capacity: 6, current: 4, ammoType: "Cell",
      loadedAmmo: { label: "CM cells", snapshot: { effects: { damage: 3 } } } },
  };
  addItem(owner, "loaded", "weapon", { armoury: { activeProfileId: "primary", profiles: [oldProfile] } });
  const legacy = structuredClone(oldProfile);
  legacy.ammo.loadedAmmo.reservation = { returnableUnits: 4, sources: [
    { sourceItemUuid: ammoItem.uuid, returnableUnits: 1 }, { sourceItemUuid: "Item.other", returnableUnits: 3 },
  ] };
  addItem(owner, "multi-source", "weapon", { armoury: { profiles: [legacy] } });
  const narrative = structuredClone(oldProfile);
  narrative.ammo.tracking = "narrative";
  addItem(owner, "narrative", "weapon", { armoury: { profiles: [narrative] } });
  addItem(owner, "quality", "weapon",
    { armoury: { profiles: [{ ...oldProfile, qualities: [{ id: "backpack" }] }] } });
  const { itemUpdates, issues } = planCmData(owner);
  const migrated = itemUpdates.find(row => row._id === "loaded")[cp("weapon")].profiles[0];
  assert.deepEqual(migrated.magazine, { family: "cell", capacity: 6 });
  assert.deepEqual(migrated.loaded, { rounds: 4, label: "CM cells", damageBonus: 3 });
  assert.equal(migrated.skill, "rangedlight");
  assert.deepEqual(itemUpdates.find(row => row._id === "cells")[cp("ammo")], { family: "cell", damageBonus: 3 });
  assert.deepEqual(issues, []);
  const converted = name => itemUpdates.find(row => row._id === name)[cp("weapon")].profiles[0];
  assert.deepEqual(converted("multi-source").loaded.sources.map(source => source.rounds), [1, 3]);
  assert.equal(converted("narrative").magazine.tracking, "narrative");
  assert.equal(converted("quality").qualities[0].id, "backpack");
  assert.equal(ammoItem.system.quantity.value, 1);
});

test("uses a single native Item/ActiveEffect batch for an installed implant", async t => {
  const owner = actor();
  owner.flags[old] = { augmetics: { slots: { neural: ["implant"] } } };
  const implant = addItem(owner, "implant", "gear", {
    ...passport(5, 1, 1, pocket), augmetics: { itemKind: "implant", allowedSlots: ["neural"] },
  });
  implant.effects = [{ id: "native", disabled: true, transfer: true, changes: [{ key: "agility" }] },
    { id: "reminder", disabled: true, transfer: false, changes: [{ key: "agility" }] }];
  const expected = planCmData(owner);
  assert.deepEqual(expected.itemUpdates[0][cp("augment")], {
    slot: "neural", installed: true, returnPlacement: { surface: "pocket-1", x: 0, y: 0, rotated: false },
  });
  assert.equal(expected.itemUpdates[0][cp("inventory")].placement, null);
  assert.deepEqual(expected.effectUpdates, [{ itemId: "implant", updates: [{ _id: "native", disabled: false }] }]);
  globalThis.foundry = { documents: { async modifyBatch(ops) {
    assert.equal(ops[0].parent, owner);
    assert.equal(ops[1].parent, implant);
    assert.deepEqual(ops[1].updates, expected.effectUpdates[0].updates);
    return [applyFlags(owner, ops[0].updates), [implant.effects[0]]];
  } } };
  t.after(() => delete globalThis.foundry);
  assert.equal(await cmMigration.apply(owner, expected), 1);
  assert.equal(await cmMigration.apply(owner, expected), 0);
});

test("supports world Item templates and limits public reads to owners", async () => {
  const data = addItem(null, "template", "gear", passport(4, 2, 1, null));
  let written;
  data.update = async patch => { written = patch; return data; };
  const plan = planCmData(data);
  assert.equal(await cmMigration.apply(data, plan), 1);
  assert.deepEqual(written, { [cp("inventory")]: { w: 2, h: 1, placement: null } });
  assert.throws(() => planCmData(addItem(actor(), "embedded", "gear", {})), /Actor/);
  const api = createArmouryApi({ version: "0.7.0", core: { version: "0.7.0" }, runtime: () => ({}) });
  assert.ok(api.legacy.read(data).inventory);
  data.isOwner = false;
  assert.equal(api.legacy.read(data), null);
  assert.equal(api.inventory.physical.get(data), null);
});

test("validates the public v1 schema with legacy zero-profile and unreserved magazine states", () => {
  const profile = { id: "p", label: "QA", skill: "Ranged: Light", damage: 5, critical: 3,
    magazine: { family: "cell", capacity: 6 }, loaded: { rounds: 4 } };
  assert.equal(schemaApi.validWeaponState({ profiles: [], activeId: null }), true);
  assert.equal(schemaApi.validWeaponState({ profiles: [profile], activeId: "p" }), true);
  assert.equal(schemaApi.validWeaponState({ profiles: [profile, profile], activeId: "p" }), false);
  assert.equal(schemaApi.validWeaponState({ profiles: [profile], activeId: "missing" }), false);
  assert.equal(schemaApi.validInventory({ w: 1, h: 1, backpack: { id: "pack", w: 5, h: 4 }, worn: true }), true);
  assert.equal(schemaApi.validInventory({ w: 1, h: 1, worn: true }), false);
  assert.equal(schemaApi.validAmmoDefinition({ family: "cell", damageBonus: -1 }), true);
  assert.equal(schemaApi.validAmmoDefinition({ family: "  ", damageBonus: 0 }), false);
});

test("legacy loadout migrates a sectional backpack and leaves an explicit later unequip intact", () => {
  const owner = actor();
  owner.flags[old] = { equipment: { slots: { back: "pack", body: "vest" } } };
  const pack = addItem(owner, "pack", "gear", passport(5, 2, 2, null, {
    instanceId: "box", kind: "backpack", sections: [{ id: "interior", w: 4, h: 2 }, { id: "pocket", w: 1, h: 1 }],
  }));
  const vest = addItem(owner, "vest", "armour", passport(5, 1, 1, null));
  for (const item of [pack, vest]) item.system.equippable = { equipped: false };
  const { itemUpdates } = planCmData(owner);
  assert.equal(itemUpdates.find(row => row._id === "pack")[cp("inventory")].worn, true);
  assert.equal(itemUpdates.find(row => row._id === "vest")[cp("inventory")].equippedSlot, "armour");
  assert.equal(itemUpdates.find(row => row._id === "vest")["system.equippable.equipped"], true);
  applyFlags(owner, itemUpdates);
  pack.flags[moduleId].inventory.equippedSlot = null;
  pack.flags[moduleId].inventory.worn = false;
  assert.equal(planCmData(owner).itemUpdates.length, 0);
});

test("legacy Primary keeps the third carried weapon and all named slots without minting capacity", () => {
  const owner = actor();
  owner.flags[old] = { equipmentModifiers: { primaryCapacity: 1 }, equipment: {
    primary: { itemIds: ["main", "off", "third", "overflow"] },
    slots: { holster: "pistol", head: "helmet", body: "vest", accessory1: "scanner" },
  } };
  for (const id of ["main", "off", "third", "overflow", "pistol"]) addItem(owner, id, "weapon", undefined);
  for (const [id, type] of [["helmet", "gear"], ["vest", "armour"], ["scanner", "itemattachment"]]) {
    addItem(owner, id, type, undefined);
  }
  const { itemUpdates, issues } = planCmData(owner);
  assert.deepEqual(itemUpdates.map(row => [row._id, row[cp("inventory")].equippedSlot]), [
    ["main", "primary"], ["off", "offhand"], ["third", "primary-3"], ["pistol", "holster"],
    ["helmet", "head"], ["vest", "armour"], ["scanner", "accessory1"],
  ]);
  assert.match(issues.find(entry => entry.uuid.endsWith("overflow")).message, /лимит Primary 3/);
  applyFlags(owner, itemUpdates);
  assert.equal(planCmData(owner).itemUpdates.length, 0);
});
