import assert from "node:assert/strict";
import test from "node:test";
import { augmentPath, equippedPath } from "../modules/cyberpunk-ffg-armory/scripts/augment-state.mjs";
import { augmentEffects, planAugmentInstallation, planAugmentTarget } from "../modules/cyberpunk-ffg-armory/scripts/augments.mjs";
import { augmentView } from "../modules/cyberpunk-ffg-armory/scripts/augment-window.mjs";
import { physicalItem, placementFor, snapshot, topLevelItems } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";

const inventoryPath = `flags.${moduleId}.inventory`;
const pocket = { surface: "pocket-1", x: 0, y: 0, rotated: false };

function makeAugment(installed) {
  const actor = { uuid: "Actor.fixture", items: [] };
  const flags = { augment: { slot: "neural", installed, returnPlacement: installed ? pocket : null },
    inventory: { w: 1, h: 1, placement: installed ? null : pocket },
  };
  const item = { id: "implant", type: "gear", actor, system: { quantity: { value: 1 } }, getFlag: (_module, key) => flags[key],
    effects: [
      { id: "agility", transfer: true, disabled: !installed, system: { changes: [{ key: "system.characteristics.Agility.value" }] } },
      { id: "empty", transfer: true, disabled: false, changes: [{ key: "(none)" }] },
      { id: "local", transfer: false, disabled: false, changes: [{ key: "system.characteristics.Agility.value" }] },
    ],
  };
  actor.items.push(item);
  return item;
}

test("installing updates the gear state and its existing native modifier in one batch plan", () => {
  const item = makeAugment(false);
  assert.deepEqual(augmentEffects(item).map(effect => effect.id), ["agility"]);
  const [inventory, effect] = planAugmentInstallation(item, true);
  assert.equal(inventory.parent, item.actor);
  assert.equal(inventory.updates[0][equippedPath], true);
  assert.deepEqual(inventory.updates[0][augmentPath], { slot: "neural", installed: true, returnPlacement: pocket });
  assert.equal(inventory.updates[0][inventoryPath].placement, null);
  assert.equal(effect.parent, item);
  assert.deepEqual(effect.updates, [{ _id: "agility", disabled: false }]);
  assert.deepEqual(planAugmentInstallation(makeAugment(true), true), []);
});

test("removing disables the modifier and restores the original cell if it is free", () => {
  const item = makeAugment(true);
  assert.equal(physicalItem(item), false);
  assert.deepEqual(topLevelItems(item.actor), []);
  assert.throws(() => placementFor(item, snapshot(item.actor), { kind: "loose" }), /сними аугмент/);
  const [inventory, effect] = planAugmentInstallation(item, false);
  assert.equal(inventory.updates[0][equippedPath], false);
  assert.deepEqual(inventory.updates[0][inventoryPath].placement, pocket);
  assert.deepEqual(effect.updates, [{ _id: "agility", disabled: true }]);
  item.actor.items.push({ id: "other", type: "gear", getFlag: (_module, key) => key === "inventory" ? { placement: pocket } : null });
  assert.equal(planAugmentInstallation(item, false)[0].updates[0][inventoryPath].placement, null);
});

test("anatomical installation checks side and Actor scope and keeps existing same-area implants", () => {
  const first = makeAugment(false);
  const second = makeAugment(true);
  const actor = first.actor;
  const implant = (item, id) => ({ ...item, id, actor, isOwner: true,
    getFlag: (scope, key) => key === "augment" ? { ...item.getFlag(scope, key), slot: "leftArm" } : item.getFlag(scope, key) });
  const source = implant(first, "source");
  const installed = implant(second, "installed");
  actor.items = new Map([[source.id, source], [installed.id, installed]]);
  actor.items[Symbol.iterator] = actor.items.values;
  actor.isOwner = true;
  assert.throws(() => planAugmentTarget(actor, source, "rightArm"), /Левая рука.*Правая рука/);
  assert.throws(() => planAugmentTarget({ ...actor, uuid: "Scene.test.Token.other.Actor.fixture" }, source, "leftArm"), /в чьём инвентаре/);
  const operations = planAugmentTarget(actor, source, "leftArm");
  assert.equal(operations[0].updates[0][augmentPath].installed, true);
  assert.equal(operations[0].updates[0][augmentPath].slot, "leftArm");
  assert.equal(operations[0].updates[0]._id, source.id);
  assert.equal(installed.getFlag(moduleId, "augment").installed, true);
  const { zones, available } = augmentView(actor, false, "leftArm");
  const left = zones.find(zone => zone.id === "leftArm");
  const right = zones.find(zone => zone.id === "rightArm");
  assert.ok(left.x > 50 && right.x < 50);
  assert.equal(left.count, 1);
  assert.equal(available[0].draggable, false);
  source.system.quantity.value = 2;
  assert.throws(() => planAugmentTarget(actor, source, "leftArm"), /отдельная единица/);
});
