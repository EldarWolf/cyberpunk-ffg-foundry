import assert from "node:assert/strict";
import test from "node:test";
import { registerItemIntake } from "../modules/cyberpunk-ffg-armory/scripts/intake.mjs";

test("Compendium drag captures the payload on the row after Foundry handles a thumbnail gesture", t => {
  const documentHandlers = new Map();
  const resolved = [];
  const previous = { document: globalThis.document, Hooks: globalThis.Hooks, foundry: globalThis.foundry };
  globalThis.document = {
    addEventListener(type, handler, capture = false) { documentHandlers.set(`${type}:${capture}`, handler); },
  };
  globalThis.Hooks = { on() {} };
  globalThis.foundry = { utils: {
    randomID: () => "smoke-request",
    fromUuid(uuid) { resolved.push(uuid); return Promise.resolve(null); },
  } };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  registerItemIntake(uuid => uuid === "Actor.receiver" ? { isOwner: true } : null);

  const data = {};
  const transfer = {
    getData: type => data[type] ?? "",
    get types() { return Object.keys(data); },
    dropEffect: "none",
  };
  const uuid = "Compendium.world.smoke.Item.fixture";
  const rowHandlers = [() => { data["text/plain"] = JSON.stringify({ type: "Item", uuid }); }];
  const row = { addEventListener(_type, listener) { rowHandlers.push(listener); } };
  const thumbnail = {
    closest: selector => selector === "[draggable='true']" ? row : null,
    addEventListener() { assert.fail("Foundry handles this gesture on the ancestor row"); },
  };
  const start = { target: thumbnail, dataTransfer: transfer };
  documentHandlers.get("dragstart:true")(start);
  assert.deepEqual(resolved, []);
  // Foundry stops propagation on the row. The document's bubble listener never runs.
  rowHandlers.forEach(handler => handler(start));
  assert.deepEqual(resolved, [uuid]);

  const zone = { closest: () => ({ dataset: { inventoryActor: "Actor.receiver" } }) };
  let allowed;
  const approach = {
    target: { closest: () => zone }, dataTransfer: transfer, preventDefault() { allowed = true; },
  };
  for (const type of ["dragenter", "dragover"]) {
    allowed = false;
    transfer.dropEffect = "none";
    documentHandlers.get(`${type}:false`)(approach);
    assert.equal(allowed, true);
    assert.equal(transfer.dropEffect, "copy", "the browser can deliver drop while the source Item loads");
  }

  documentHandlers.get("dragend:false")();
  allowed = false;
  documentHandlers.get("dragover:false")(approach);
  assert.equal(allowed, false, "a completed gesture cannot reserve a later text drop");
});
