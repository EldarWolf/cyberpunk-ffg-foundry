import { coreId, createEvents, createSettings, Logger, publishCore, registerSettings } from "./contracts.mjs";
import { computeDockedLayout, DockedPanel } from "./docked-panel.mjs";
import { coreFlags, createFlags } from "./flags.mjs";
import { createMigrations } from "./migrations.mjs";
import { createRegistry } from "./registry.mjs";

Hooks.once("init", () => {
  const module = game.modules.get(coreId);
  const settings = createSettings(game.settings);
  const logger = new Logger(settings);
  const ownsNamespace = !game.cm && !game.modules.get("cm-core")?.active;
  const events = createEvents(Hooks, logger, ownsNamespace ? "cm" : coreId);
  registerSettings(settings);

  module.api = publishCore({
    moduleId: coreId,
    version: module.version,
    settings,
    flags: createFlags(),
    coreFlags,
    events,
    logger,
    registry: createRegistry(() => game.user, logger),
    apps: Object.freeze({ DockedPanel, computeDockedLayout }),
    DockedPanel,
    migrations: createMigrations(() => game.user, events),
    dev: null,
  }, events);
  if (ownsNamespace) game.cm = module.api;
  events.emit("registryReady", { api: module.api, version: module.api.version });
});

Hooks.once("ready", () => {
  const api = game.modules.get(coreId)?.api;
  api?.events.emit("ready", { version: api.version });
});
