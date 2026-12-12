import assert from "node:assert/strict";
import test from "node:test";
import { coreId, createEvents, createSettings, Logger, publishCore, registerSettings } from "../modules/cyberpunk-ffg-core/scripts/contracts.mjs";
import { createFlags } from "../modules/cyberpunk-ffg-core/scripts/flags.mjs";
import { createMigrations } from "../modules/cyberpunk-ffg-core/scripts/migrations.mjs";
import { createRegistry } from "../modules/cyberpunk-ffg-core/scripts/registry.mjs";

function hookBus() {
  const handlers = new Map();
  let next = 1;
  function on(event, handler, once = false) {
    const id = next++;
    const entries = handlers.get(event) ?? [];
    entries.push({ id, handler, once });
    handlers.set(event, entries);
    return id;
  }
  function off(event, handle) {
    handlers.set(event, (handlers.get(event) ?? []).filter(entry => entry.id !== handle && entry.handler !== handle));
  }
  return {
    on, off, once: (name, handler) => on(name, handler, true),
    callAll(event, payload) {
      for (const { id, handler, once } of handlers.get(event) ?? []) {
        if (once) off(event, id);
        handler(payload);
      }
    },
  };
}

function settingsStore() {
  const definitions = new Map();
  const values = new Map();
  return {
    definitions,
    register: (scope, key, data) => definitions.set(`${scope}.${key}`, data),
    get: (scope, key) => values.get(`${scope}.${key}`) ?? definitions.get(`${scope}.${key}`)?.default,
    async set(scope, key, value) { values.set(`${scope}.${key}`, value); },
  };
}

const silent = { error() {}, warn() {} };

test("publishes the domain before notifications and keeps documented Core properties reserved", () => {
  const hooks = hookBus();
  const events = createEvents(hooks, silent);
  const api = publishCore({ version: "0.7.0", flags: {} }, events);
  const eventsSeen = [];
  hooks.on("cm.domainRegistered", ({ name, api: domain }) => {
    assert.equal(api[name], domain);
    eventsSeen.push(name);
  });
  const provider = api.domains.register("armoury", { roll() {} }, { moduleId: "test-provider" });
  api.domains.register("alpha", {});
  assert.deepEqual(eventsSeen, ["armoury", "alpha"]);
  assert.deepEqual(api.domains.list(), [{ name: "alpha", moduleId: "alpha" },
    { name: "armoury", moduleId: "test-provider" }]);
  assert.equal(api.domains.get("armoury"), provider);
  assert.equal(api.domains.get("missing"), null);
  assert.equal("armoury" in api, true);
  assert.equal(Object.keys(api).includes("armoury"), false);
  assert.ok(Object.isFrozen(api) && Object.isFrozen(provider));
  for (const id of ["armoury", "flags", "1bad", "contains.dot"]) assert.throws(() => api.domains.register(id, {}));
});

test("supports actor tabs, item panels, widgets and adapters with context, sort and removal", () => {
  const user = { id: "player" };
  const registry = createRegistry(() => user, silent);
  const actor = { type: "character" };
  const sheet = {};
  const definition = { moduleId: "external", label: "Test", render() {} };
  const input = {
    ...definition,
    id: "first", order: 20,
    actorTypes: ["character"],
    visible: context => context.actor === actor && context.sheet === sheet && context.user === user,
  };
  assert.equal(registry.registerActorSheetTab(input), true);
  assert.equal(registry.registerActorSheetTab(input), false);
  assert.equal(registry.registerActorSheetTab({ ...definition, id: "later" }), true);
  assert.equal(registry.registerActorSheetTab({ ...definition, id: "visible-error", visible() { throw new Error("UI"); } }), true);
  assert.equal(registry.registerActorSheetTab({ ...definition, id: "invalid.render" }), false);
  assert.deepEqual(registry.getActorSheetTabs(actor, sheet).map(({ id }) => id), ["first", "later"]);
  assert.deepEqual(registry.getActorSheetTabs({ type: "minion" }, sheet).map(({ id }) => id), ["later"]);
  registry.unregisterActorSheetTab("first");
  assert.deepEqual(registry.getActorSheetTabs(actor, sheet).map(({ id }) => id), ["later"]);
  registry.registerItemSheetPanel({ ...definition, id: "item", itemTypes: ["gear"] });
  assert.equal(registry.getItemSheetPanels({ type: "gear" }, sheet).length, 1);
  assert.equal(registry.getItemSheetPanels({ type: "weapon" }, sheet).length, 0);
  registry.unregisterItemSheetPanel("item");
  assert.equal(registry.getItemSheetPanels({ type: "gear" }, sheet).length, 0);
  registry.registerLandingWidget({ ...definition, id: "widget", visible: ({ context }) => Boolean(context.ready) });
  assert.equal(registry.getLandingWidgets().length, 0);
  assert.equal(registry.getLandingWidgets({ ready: true }).length, 1);
  assert.equal(registry.registerAdapter(" ", definition), false);
  assert.equal(registry.registerAdapter("ffg", definition), true);
  assert.equal(registry.getAdapter("ffg"), definition);
  assert.equal(registry.getAdapter("missing"), null);
});

test("Core settings preserve world and client scope, with lazy logger and once/off hooks", async () => {
  const native = settingsStore();
  const settings = createSettings(native);
  registerSettings(settings);
  assert.equal(native.definitions.get(`${coreId}.devMode`).scope, "world");
  assert.equal(native.definitions.get(`${coreId}.logLevel`).scope, "client");
  assert.equal(settings.get("cm-core", "devMode"), false);
  assert.equal(settings.get("cm-core", "logLevel"), "warn");
  const calls = [];
  const logger = new Logger(settings, coreId, { debug: (...args) => calls.push(args) }).scope("external");
  let evaluations = 0;
  logger.debug(() => ++evaluations);
  assert.equal(evaluations, 0);
  await settings.set("cm-core", "logLevel", "debug");
  logger.debug(() => ++evaluations);
  assert.deepEqual(calls, [["CM/external |", 1]]);
  const hooks = hookBus();
  const events = createEvents(hooks, silent);
  const payloads = [];
  events.once("ready", value => payloads.push(value));
  const other = events.on("ready", () => assert.fail("Detached subscriber called"));
  events.off("ready", other);
  events.emit("ready", []);
  events.emit("ready", { first: true });
  events.emit("ready", {});
  assert.deepEqual(payloads, [{ first: true }]);
});

test("flag API clones data, keeps the legacy scope, and sends a v14 deletion operator", async t => {
  class ForcedDeletion {}
  globalThis.foundry = { data: { operators: { ForcedDeletion } },
    utils: { mergeObject: (current, patch) => ({ ...current, ...patch }) } };
  t.after(() => delete globalThis.foundry);
  const writes = [];
  const document = { flags: { "cm-core": { domain: { test: { b: 2 } } } },
    update: async data => { writes.push(data); return document; } };
  const api = createFlags();
  const value = api.get(document, "domain", "test");
  value.b = 8;
  assert.equal(api.get(document, "domain", "test.b"), 2);
  assert.equal(await api.ensure(document, "domain", "test.b", 99), 2);
  await api.merge(document, "domain", "test", { b: 7, c: 4 });
  assert.deepEqual(writes[0], { "flags.cm-core.domain.test": { b: 7, c: 4 } });
  await api.setMany(document, [{ domain: "domain", path: "list", value: [1, 2] }, { domain: "meta", value: 3 }]);
  assert.deepEqual(writes[1], { "flags.cm-core.domain.list": [1, 2], "flags.cm-core.meta": 3 });
  await api.unset(document, "domain", "test.b");
  assert.ok(writes[2]["flags.cm-core.domain.test.b"] instanceof ForcedDeletion);
  for (const invalid of ["a..b", "constructor.prototype", "arr.0", "a b"]) {
    assert.throws(() => api.set(document, "domain", invalid, 123));
  }
});

test("initializes on Foundry init and emits ready, with a separate namespace if Original Core is active", async t => {
  t.after(() => { delete globalThis.foundry; delete globalThis.game; delete globalThis.Hooks; });
  globalThis.foundry = { applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: base => base } } };
  for (const coexist of [false, true]) {
    const existing = coexist ? { source: "legacy" } : undefined;
    const module = { version: "0.7.0" };
    const hooks = hookBus();
    globalThis.Hooks = hooks;
    const modules = new Map([[coreId, module], ["cm-core", { active: coexist }]]);
    globalThis.game = { cm: existing, modules, settings: settingsStore() };
    const lifecycle = [];
    const prefix = coexist ? coreId : "cm";
    hooks.on(`${prefix}.registryReady`, ({ api }) => {
      lifecycle.push("registry");
      assert.equal(module.api, api);
      assert.equal(game.cm, coexist ? existing : api);
      assert.equal(api.apps.DockedPanel, api.DockedPanel);
    });
    hooks.on(`${prefix}.ready`, () => lifecycle.push("ready"));
    await import(`../modules/cyberpunk-ffg-core/scripts/core.mjs?coexist=${coexist}`);
    hooks.callAll("init");
    hooks.callAll("ready");
    assert.deepEqual(lifecycle, ["registry", "ready"]);
  }
  const layout = game.modules.get(coreId).api.apps.computeDockedLayout;
  const hostRect = { left: 800, top: 50, width: 720, height: 625 };
  const wide = layout({ viewportWidth: 1500, viewportHeight: 900, hostRect, panelWidth: 380 });
  assert.equal(wide.mode, "docked-right");
  assert.equal(wide.panel.left - (wide.host.left + hostRect.width), 54);
  assert.equal(wide.panel.left + wide.panel.width, 1492);
  const narrow = layout({ viewportWidth: 980, viewportHeight: 900, hostRect, panelWidth: 380 });
  assert.equal(narrow.mode, "overlay");
  assert.ok(narrow.panel.left >= 8 && narrow.panel.left + narrow.panel.width <= 972);
  const contentHeight = layout({ viewportWidth: 1500, viewportHeight: 900, hostRect, panelWidth: 380,
    panelHeight: 360, matchHeight: false });
  assert.equal(contentHeight.panel.height, 360);
});

test("migration orchestrator denies Players, serializes and recovers after failure", async () => {
  const user = { isGM: false };
  const doc = { isOwner: true, uuid: "Actor.qa", changed: false };
  const observed = [];
  const service = createMigrations(() => user, { emit: (name, data) => observed.push([name, data.count]) });
  let fail = true;
  service.register("v1", {
    plan: document => ({ countPlanned: document.changed ? 0 : 1 }),
    async apply(document, { countPlanned }) {
      if (fail) { fail = false; throw new Error("Write failed"); }
      if (!countPlanned) return 0;
      document.changed = true;
      return 1;
    },
  });
  assert.throws(() => service.plan("v1", doc), /ГМ/);
  assert.throws(() => service.run("v1", doc), /ГМ/);
  user.isGM = true;
  assert.throws(() => service.run("v1", { ...doc, isOwner: false }), /ГМ/);
  await assert.rejects(service.run("v1", doc), /Write failed/);
  const results = await Promise.all([service.run("v1", doc), service.run("v1", doc)]);
  assert.deepEqual(results, [{ countPlanned: 1, count: 1 }, { countPlanned: 0, count: 0 }]);
  assert.deepEqual(observed, [["migrationApplied", 1]]);
});
