import { attackWeapon } from "./attack.mjs";
import { installAttackRoutes } from "./entrypoints.mjs";
import { moduleId } from "./profiles.mjs";
import { registerWeaponPanels } from "./weapon-panel.mjs";
import { registerWorkbench } from "./workbench.mjs";

const coreId = "cyberpunk-ffg-core";

Hooks.once("init", () => {
  if (game.system.id !== "starwarsffg") return;
  Hooks.on("hotbarDrop", (_bar, data, slot) => game.modules.get(moduleId).api?.onHotbarDrop(data, slot));
});

Hooks.once("ready", () => {
  if (game.system.id !== "starwarsffg") return;
  const module = game.modules.get(moduleId);
  const core = game.modules.get(coreId);
  if (!core?.active || !core.api) {
    console.error("Cyberpunk FFG Armory requires the active Cyberpunk FFG Core module.");
    return;
  }

  const { openPanel } = registerWeaponPanels(core.api.DockedPanel, registerWorkbench());
  const { onHotbarDrop } = installAttackRoutes();
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = foundry.utils.getRoute(`modules/${moduleId}/styles/armory.css`);
  document.head.append(stylesheet);

  module.api = Object.freeze({
    version: module.version,
    coreVersion: core.api.version,
    openPanel,
    async attackByUuid(uuid) {
      return attackWeapon(await foundry.utils.fromUuid(uuid), { route: "macro" });
    },
    onHotbarDrop,
  });
});
