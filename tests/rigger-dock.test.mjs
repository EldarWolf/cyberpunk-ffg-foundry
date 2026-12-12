import test from "node:test";
import assert from "node:assert/strict";
import { registerRiggerConsole } from "../modules/cyberpunk-ffg-armory/scripts/rigger-window.mjs";
import { defaultInventoryDockWidth } from "../modules/cyberpunk-ffg-armory/scripts/sheet-rail.mjs";

test("rigger opens on the host's dock with the inventory default and honours a manual resize", async () => {
  const hostWindow = new EventTarget();
  const handle = new EventTarget();
  handle.ownerDocument = { defaultView: hostWindow };
  const opens = [];
  class DockedPanel {
    static async open(sheet) {
      const app = new this(sheet);
      opens.push(app);
      await app._onRender();
      return app;
    }

    constructor(sheet) {
      this.hostSheet = sheet;
      this.dockMode = "docked-right";
      this.rendered = true;
      this.position = { width: this.constructor.DEFAULT_OPTIONS.position.width };
      this.element = {
        querySelector: selector => selector === ".window-resize-handle" ? handle : null,
        querySelectorAll: () => [],
      };
    }

    get dockWidth() { return this.constructor.DEFAULT_OPTIONS.position.width; }
    requestDockLayout() { this.layoutRequested = true; }
    bringToFront() {}
    async _onRender() {}
    async _onClose() {}
  }
  globalThis.Hooks = { on() {} };
  globalThis.foundry = { utils: { randomID: () => "test" } };
  globalThis.game = { user: { isGM: false, can: () => false }, settings: { get: () => ({}) } };
  globalThis.ui = {};
  const rigger = registerRiggerConsole(DockedPanel);
  const sheet = { rendered: true, actor: { isOwner: true } };

  await rigger.open(sheet);
  await rigger.open(sheet);
  assert.equal(opens.length, 1);
  const [app] = opens;
  assert.equal(app.hostSheet, sheet);
  assert.equal(app.dockWidth, defaultInventoryDockWidth);
  assert.equal(app.constructor.DEFAULT_OPTIONS.dock.releaseOnDetach, true);

  app.position.width = 385;
  assert.equal(app.dockWidth, defaultInventoryDockWidth, "automatic fit does not become a manual resize");
  handle.dispatchEvent(Object.assign(new Event("pointerdown"), { button: 0, pointerId: 1 }));
  app.position.width = 670;
  hostWindow.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1 }));
  assert.equal(app.dockWidth, 670);
  assert.equal(app.layoutRequested, true);

  await app._onClose();
  await rigger.open(sheet);
  assert.equal(opens.length, 2);
  assert.equal(opens[1].dockWidth, defaultInventoryDockWidth);
});
