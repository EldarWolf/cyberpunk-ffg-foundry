import { DockedPanel } from "./docked-panel.mjs";

const moduleId = "cyberpunk-ffg-core";

Hooks.once("init", () => {
  const module = game.modules.get(moduleId);
  module.api = Object.freeze({ version: module.version, DockedPanel });
});
