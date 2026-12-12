import assert from "node:assert/strict";
import test from "node:test";
import { augmentPath, equippedPath } from "../modules/cyberpunk-ffg-armory/scripts/augment-state.mjs";
import { augmentEffects, planAugmentInstallation, planAugmentTarget } from "../modules/cyberpunk-ffg-armory/scripts/augments.mjs";
import { augmentActions, augmentFitting, augmentItemActions, augmentView } from "../modules/cyberpunk-ffg-armory/scripts/augment-window.mjs";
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

test("click and drop stage the same augment preview, and only confirmation runs the native batch", async t => {
  const item = makeAugment(false);
  const actor = item.actor;
  actor.items = new Map([[item.id, item]]);
  actor.items[Symbol.iterator] = actor.items.values;
  actor.isOwner = item.isOwner = true;
  item.name = "Нейропривод";
  item.effects[0].name = "Нейропривод";
  item.effects[0].system.changes[0].value = 1;
  item.effects[0].system.changes[0].mode = 2;
  const globals = { game: globalThis.game, foundry: globalThis.foundry, CSS: globalThis.CSS };
  t.after(() => Object.assign(globalThis, globals));
  const batches = [];
  globalThis.game = { user: { isGM: false } };
  globalThis.foundry = { documents: { modifyBatch: async batch => (batches.push(batch), [[item]]) } };
  globalThis.CSS = { escape: value => value };
  const app = { actor, canEditActor: true, navigation: {}, render: async () => {}, element: { querySelector: () => null } };
  assert.throws(() => augmentFitting.preview.call(app, item.id, "eyes"), /Нейроинтерфейс.*Глаза/);
  assert.deepEqual(app.navigation, {});
  await augmentFitting.stage.call(app, item.id, "neural");
  const staged = app.navigation.augmentDraft;
  let view = augmentView(actor, true, "neural", item.id, staged);
  assert.equal(view.detail.preview, true);
  assert.equal(view.detail.canConfirm, true);
  assert.deepEqual(view.detail.effects[0].changes, [{ label: "Ловкость", value: "+1" }]);
  assert.deepEqual(batches, []);
  await augmentActions.cancelAugment.call(app);
  assert.equal(app.navigation.augmentDraft, null);
  assert.deepEqual(batches, []);
  await augmentActions.selectAugment.call(app, null, { dataset: { itemId: item.id } });
  assert.deepEqual(app.navigation.augmentDraft, staged);
  app.canEditActor = false;
  view = augmentView(actor, false, "neural", item.id, staged);
  assert.equal(Boolean(view.detail.canConfirm), false);
  assert.equal(view.available[0].draggable, false);
  assert.deepEqual(augmentItemActions.call(app, item), []);
  await augmentActions.confirmAugment.call(app, null, {});
  assert.deepEqual(batches, []);
  app.canEditActor = true;
  await augmentActions.confirmAugment.call(app, null, {});
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].map(operation => operation.documentName), ["Item", "ActiveEffect"]);
  assert.equal(batches[0][1].updates[0].disabled, false);
});

test("a selected zone includes every installed implant and leaves other zones visible", () => {
  const first = makeAugment(true);
  const actor = first.actor;
  const second = { ...makeAugment(true), id: "implant-2", name: "Датчик", actor };
  first.name = "Нейропривод";
  actor.items.push(second);
  const view = augmentView(actor, false, "neural");
  assert.deepEqual(view.installedInZone.map(entry => entry.name), ["Нейропривод", "Датчик"]);
  assert.equal(view.zones.find(zone => zone.id === "neural").count, 2);
  assert.equal(view.zones.length, 12);
});

for (const [count, columns, visible] of [[0, 1, 0], [1, 1, 1], [3, 3, 3], [4, 3, 4], [6, 3, 6], [8, 3, 6]]) {
  test(`an anatomy zone renders ${count} installed items across ${columns} columns without losing detail entries`, () => {
    const actor = makeAugment(false).actor;
    const items = Array.from({ length: count }, (_unused, index) => {
      const item = makeAugment(true);
      return { ...item, actor, id: `implant-${index}`, name: `Имплант ${index}` };
    });
    actor.items = new Map(items.map(item => [item.id, item]));
    actor.items[Symbol.iterator] = actor.items.values;
    const selected = items.at(-1)?.id;
    const view = augmentView(actor, false, "neural", selected);
    const zone = view.zones.find(zone => zone.id === "neural");
    assert.equal(zone.count, count);
    assert.equal(zone.columns, columns);
    assert.equal(zone.icons.length, visible);
    assert.equal(zone.overflow, count - visible);
    assert.deepEqual(zone.icons.map(entry => entry.id), items.slice(0, 6).map(item => item.id));
    assert.deepEqual(view.installedInZone.map(entry => entry.id), items.map(item => item.id));
    assert.equal(view.detail?.id, selected);
    assert.equal(Boolean(view.detail?.canConfirm), false);
  });
}
