import assert from "node:assert/strict";
import test from "node:test";
import { bindImmediateSheetClose, sheetAccess, sheetUsesActor } from "../modules/cyberpunk-ffg-armory/scripts/sheet-rail.mjs";
import { WorkbenchDraft, workbenchActions } from "../modules/cyberpunk-ffg-armory/scripts/workbench.mjs";

test("the navigation preserves owner/observer boundaries including a locked owned sheet", () => {
  const user = { id: "player" };
  const owned = { isOwner: true };
  const foreign = { isOwner: false, testUserPermission: (viewer, level) => viewer === user && level === "OBSERVER" };
  assert.equal(sheetAccess({ actor: owned, isEditable: true }, user), "edit");
  assert.equal(sheetAccess({ actor: owned, isEditable: false }, user), "read");
  assert.equal(sheetAccess({ actor: foreign, isEditable: false }, user), "read");
  assert.equal(sheetAccess({ actor: foreign }, { id: "unrelated" }), null);
  assert.equal(sheetAccess({ actor: { testUserPermission: (_user, level) => level === "LIMITED" } }, user), null);
});

test("an observer sees the saved build and has no apply or setup actions", async () => {
  const installed = { name: "Suppressor", definition: { slot: "muzzle", damage: 2, hardpoints: 1 } };
  const state = {
    activeId: "main",
    profiles: [{ id: "main", label: "Main", skill: "Ranged: Light", range: "Short", damage: 5, critical: 3 }],
    workbench: { slots: ["muzzle"], installed: [installed] },
  };
  const actor = { items: new Map() };
  const weapon = {
    id: "carbine", actor, type: "weapon", img: "carbine.png", isOwner: false,
    system: { hardpoints: { value: 2 } }, getFlag: (_module, key) => key === "weapon" && state,
  };
  actor.items.set(weapon.id, weapon);
  const draft = new WorkbenchDraft(weapon);
  draft.selections.muzzle = "";
  const view = draft.view({ editable: false, inline: true });
  assert.equal(view.slots[0].choices.find(choice => choice.selected).value, "installed");
  assert.equal(view.profiles[0].damage, 7);
  assert.equal(view.used, 1);
  assert.equal(view.disabled, true);
  assert.equal(view.canApply || view.canSetup || view.canMakeFixtures, false);
  await workbenchActions.applyWorkbench.call({ workbenchDraft: draft, canEditWorkbench: false });
  assert.deepEqual(state.workbench.installed, [installed]);
});

test("changing a base actor invalidates access for its unlinked token sheets", () => {
  const base = { id: "rival", uuid: "Actor.rival" };
  const tokenActor = {
    id: base.id,
    uuid: "Scene.test.Token.one.Actor.rival",
    isToken: true,
    token: { actorId: base.id },
  };
  const otherToken = { ...tokenActor, uuid: "Scene.test.Token.two.Actor.rival" };
  assert.equal(sheetUsesActor({ actor: tokenActor }, base), true);
  assert.equal(sheetUsesActor({ actor: tokenActor }, tokenActor), true);
  assert.equal(sheetUsesActor({ actor: tokenActor }, otherToken), false);
  assert.equal(sheetUsesActor({ actor: base }, tokenActor), false);
});

test("the native actor Close runs once even if clicked while the legacy sheet renders", () => {
  class CloseButton extends EventTarget { isConnected = true; }
  const button = new CloseButton();
  const states = { RENDERING: 1, RENDERED: 2, CLOSING: 3, CLOSED: 4 };
  let native = 0;
  const sheet = { _state: states.RENDERING, async close() { native++; this._state = states.CLOSING; } };
  const frames = [];
  const schedule = callback => frames.push(callback);
  bindImmediateSheetClose(sheet, button, states, schedule);
  bindImmediateSheetClose(sheet, button, states, schedule);
  button.addEventListener("click", () => assert.fail("duplicate Foundry listener"));
  const click = () => button.dispatchEvent(new Event("click", { cancelable: true }));
  assert.equal(click(), false);
  assert.equal(click(), false);
  assert.equal(native, 0);
  assert.equal(frames.length, 1);
  frames.shift()();
  sheet._state = states.RENDERED;
  frames.shift()();
  assert.equal(native, 1);
  assert.equal(click(), false);
  assert.equal(native, 1);
});
