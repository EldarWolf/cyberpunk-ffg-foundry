import { attackWeapon } from "./attack.mjs";
import { registerAugmentHooks } from "./augments.mjs";
import { registerAugmentWindow } from "./augment-window.mjs";
import { installAttackRoutes } from "./entrypoints.mjs";
import { registerLootDirectory, registerLootRequests } from "./loot.mjs";
import { lootDirectoryChanged, registerLootWindow } from "./loot-window.mjs";
import { moduleId } from "./profiles.mjs";
import { registerWeaponPanels } from "./weapon-panel.mjs";
import { registerWorkbench } from "./workbench.mjs";

const coreId = "cyberpunk-ffg-core";

Hooks.once("init", () => {
  if (game.system.id !== "starwarsffg") return;
  registerLootDirectory(() => Hooks.callAll(lootDirectoryChanged));
  if (game.modules.get(coreId)?.active) registerAugmentHooks();
  Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
    if (!sheet.actor?.isOwner || !game.modules.get(coreId)?.active) return;
    buttons.unshift({
      class: "cp-ffg-inventory-button",
      icon: "fas fa-table-cells-large",
      label: "Инвентарь",
      onclick: () => game.modules.get(moduleId).api?.openPanel(sheet),
    });
  });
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

  registerLootRequests();
  const { openPanel } = registerWeaponPanels(core.api.DockedPanel, registerWorkbench(), registerLootWindow(), registerAugmentWindow());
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
