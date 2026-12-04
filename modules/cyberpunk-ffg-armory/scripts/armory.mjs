const moduleId = "cyberpunk-ffg-armory";
const coreId = "cyberpunk-ffg-core";

Hooks.once("ready", () => {
  const module = game.modules.get(moduleId);
  const core = game.modules.get(coreId);
  if (!core?.active || !core.api) {
    console.error("Cyberpunk FFG Armory requires the active Cyberpunk FFG Core module.");
    return;
  }

  module.api = Object.freeze({ version: module.version, coreVersion: core.api.version });
});
