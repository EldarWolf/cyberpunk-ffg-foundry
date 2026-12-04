import assert from "node:assert/strict";
import test from "node:test";
import { augmentPath, equippedPath } from "../modules/cyberpunk-ffg-armory/scripts/augment-state.mjs";
import { augmentEffects, planAugmentInstallation } from "../modules/cyberpunk-ffg-armory/scripts/augments.mjs";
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
