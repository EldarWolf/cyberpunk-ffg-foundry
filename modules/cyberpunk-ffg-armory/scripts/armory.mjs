import { registerAugmentHooks } from "./augments.mjs";
import { registerSheetRail } from "./sheet-rail.mjs";
import { registerTapWindow } from "./tap-window.mjs";
import { registerTapNodeSettings } from "./tap-node-service.mjs";
import { cmMigration, cmMigrationId } from "./cm-migration.mjs";
import { installAttackRoutes } from "./entrypoints.mjs";
import { registerGridPlacement } from "./grid-placement.mjs";
import { registerProtectionEffects } from "./protection-effects.mjs";
import { registerStorageControls, registerStorageTokens } from "./storage-tokens.mjs";
import { registerLootDirectory, registerLootRequests } from "./loot.mjs";
import { lootDirectoryChanged, registerLootWindow } from "./loot-window.mjs";
import { moduleId } from "./profiles.mjs";
import { createArmouryApi } from "./public-api.mjs";
import { registerWeaponPanels } from "./weapon-panel.mjs";
import { registerWeaponSheetTab } from "./weapon-sheet-tab.mjs";
import { registerWorkbench } from "./workbench.mjs";
import { registerSpriteEditor } from "./sprite-editor.mjs";
import { canEditSprite, registerSpriteLibrary } from "./sprite-layout.mjs";
import { attackWeapon } from "./attack.mjs";
import { openConsumable } from "./inventory-controls.mjs";
import { canOpenItemWorkshop, registerItemWorkshop } from "./item-workshop.mjs";
import { consumable } from "./consumables.mjs";
import { containerData, descendants } from "./containers.mjs";
import { physical, snapshot } from "./inventory.mjs";
import { implantInstalled } from "./augment-state.mjs";
import { setAmmoState, spendOutOfAmmo } from "./ammo.mjs";
import { backpackDespair, canSpendOutOfAmmo } from "./ammo-reserve.mjs";
import { weaponState } from "./profiles.mjs";
import { registerRoller } from "./roller.mjs";
import { attachRollCard } from "./roller-card.mjs";
import { registerRiggerConsole, registerRiggerSetting } from "./rigger-window.mjs";

const coreId = "cyberpunk-ffg-core";
let registeredCore;
let runtime = {};

function registerDomain({ api } = {}) {
  const core = api ?? game.modules.get(coreId)?.api;
  const module = game.modules.get(moduleId);
  if (game.system.id !== "starwarsffg" || core?.moduleId !== coreId || !module?.active || registeredCore) return;
  core.migrations.register(cmMigrationId, cmMigration);
  module.api = core.domains.register("armoury", createArmouryApi({
    version: module.version, core, runtime: () => runtime,
  }), { moduleId });
  registeredCore = core;
}

Hooks.once("cm.registryReady", registerDomain);
Hooks.once(`${coreId}.registryReady`, registerDomain);

Hooks.once("init", () => {
  if (game.system.id !== "starwarsffg") return;
  registerDomain();
  registerLootDirectory(() => Hooks.callAll(lootDirectoryChanged));
  registerSpriteLibrary();
  registerStorageControls();
  registerRiggerSetting();
  registerTapNodeSettings();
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
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (!message.isContentVisible) return;
    const rollCard = attachRollCard(message, html);
    const result = message.getFlag(moduleId, "result");
    if (!game.user.isGM || (!rollCard && !html.querySelector(".cp-ffg-result"))) return;
    const backpack = result?.backpackLoadId && result.despair > 0;
    if (!backpack && !canSpendOutOfAmmo(result)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = backpack ? "Despair · исчерпать Backpack" : "Закончились боеприпасы";
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        if (!backpack) return await spendOutOfAmmo(message.id);
        const weapon = await foundry.utils.fromUuid(result.itemUuid);
        const profile = weaponState(weapon)?.profiles.find(entry => entry.id === result.profileId);
        if (!profile || !backpackDespair(weapon, profile, message)) throw new Error("Эта карточка относится к другому заряду.");
        await setAmmoState(weapon, profile.id, "depleted", { messageId: message.id });
      } catch (error) {
        ui.notifications.warn(error.message);
      }
    });
    // The FFG fork replaces .message-content asynchronously while drawing dice symbols.
    (rollCard ?? html).append(button);
  });
  Hooks.on("getItemSheetHeaderButtons", (sheet, buttons) => {
    const item = sheet.item ?? sheet.object;
    if (canEditSprite(item, game.user)) buttons.unshift({
      class: "cp-ffg-sprite-button", icon: "fa-solid fa-layer-group", label: "Спрайт",
      onclick: () => runtime.openSpriteEditor?.(item),
    });
    if (!canOpenItemWorkshop(item, game.user)) return;
    buttons.unshift({ class: "cp-ffg-item-workshop", icon: "fa-solid fa-wrench", label: "Мастерская",
      onclick: () => runtime.openItemWorkshop?.(item, sheet) });
  });
  Hooks.on("renderItemSheet", (sheet, html) => {
    const item = sheet.item ?? sheet.object;
    if (item?.type !== "weapon") return;
    const root = html?.[0] ?? html;
    const entry = root?.querySelector?.("a.cp-ffg-item-workshop:not([role])");
    if (!entry) return;
    entry.setAttribute("role", "button");
    entry.tabIndex = 0;
    entry.dataset.keyboardFocus = "true";
    entry.addEventListener("keydown", event => {
      if (!["Enter", " "].includes(event.key) || event.repeat) return;
      event.preventDefault();
      runtime.openItemWorkshop?.(item, sheet);
    });
  });
  Hooks.on("renderActorSheet", (sheet, html) => {
    if (!sheet.actor?.isOwner) return;
    const root = html?.querySelectorAll ? html : html?.[0];
    for (const row of root?.querySelectorAll("[data-item-id]") ?? []) {
      const item = sheet.actor.items.get(row.dataset.itemId);
      if (!consumable(item)) continue;
      const host = row.querySelector(".item-controls");
      if (!host || host.querySelector(".cp-native-use")) continue;
      const control = document.createElement("a");
      control.className = "cp-native-use";
      control.textContent = "Использовать";
      control.setAttribute("role", "button");
      control.tabIndex = 0;
      control.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        void openConsumable(item, attackWeapon);
      });
      control.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") control.click();
      });
      host.append(control);
    }
  });
  Hooks.on("preDeleteItem", (item, options) => {
    if (implantInstalled(item)) {
      ui.notifications.warn("Сначала сними аугмент.");
      return false;
    }
    if (!item.actor || options?.cpInventoryTransfer || !containerData(physical(item))) return;
    if (descendants(snapshot(item.actor), item).length) {
      ui.notifications.warn("Сначала освободи контейнер.");
      return false;
    }
  });
  game.keybindings.register(moduleId, "toggleInventory", {
    name: "Инвентарь назначенного персонажа",
    editable: [{ key: "KeyI" }],
    onDown() {
      if (!game.user.character?.isOwner || !runtime.toggleInventory) return false;
      void runtime.toggleInventory();
      return true;
    },
  });
  game.keybindings.register(moduleId, "toggleAssignedSheet", {
    name: "Лист назначенного персонажа",
    editable: [{ key: "KeyC" }],
    onDown() {
      const sheet = game.user.character?.isOwner && game.user.character.sheet;
      if (!sheet) return false;
      if (sheet.rendered) void sheet.close();
      else void sheet.render(true);
      return true;
    },
  });
  Hooks.on("getSceneControlButtons", controls => {
    if (!game.user.character?.isOwner || !controls.tokens?.tools) return;
    controls.tokens.tools.cpInventory = { name: "cpInventory", title: "Инвентарь", icon: "fa-solid fa-box-open",
      button: true, order: 50, onChange: () => runtime.toggleInventory?.() };
  });
});

Hooks.once("ready", () => {
  if (game.system.id !== "starwarsffg") return;
  registerDomain();
  if (!registeredCore) {
    console.error("Cyberpunk FFG Armory requires the active Cyberpunk FFG Core module.");
    return;
  }

  registerLootRequests();
  registerGridPlacement();
  registerProtectionEffects();
  registerRoller();
  const openWorkbench = registerWorkbench();
  const openSpriteEditor = registerSpriteEditor();
  const openItemWorkshop = registerItemWorkshop(registeredCore.registry);
  const openLootWindow = registerLootWindow();
  const tap = registerTapWindow(registeredCore.DockedPanel);
  const rigger = registerRiggerConsole(registeredCore.DockedPanel);
  registerStorageTokens(openLootWindow);
  const { openPanel, toggleInventory, openContainer, getPanel } = registerWeaponPanels(registeredCore.DockedPanel,
    openWorkbench, openLootWindow, openItemWorkshop, tap);
  registerWeaponSheetTab(registeredCore.registry);
  registerSheetRail(registeredCore.registry, openPanel, getPanel, tap, rigger);
  const { onHotbarDrop } = installAttackRoutes();
  runtime = { openPanel, onHotbarDrop, openWorkbench, toggleInventory, openContainer, openItemWorkshop, openLootWindow, openSpriteEditor };
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = foundry.utils.getRoute(`modules/${moduleId}/styles/armory.css`);
  document.head.append(stylesheet);

  const api = game.modules.get(moduleId).api;
  registeredCore.events.emit("armoury.ready", { version: api.version, api });
});
