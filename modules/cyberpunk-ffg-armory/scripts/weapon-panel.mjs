import { attackFromEquipment, attackWeapon } from "./attack.mjs";
import { augmentData } from "./augment-state.mjs";
import { augmentActions, augmentFitting, augmentItemActions, augmentView, bindAugmentIcons } from "./augment-window.mjs";
import { bindFittingDrag } from "./fitting-drag.mjs";
import { fitEquipmentSprites } from "./inventory-art.mjs";
import { mountSprites } from "./sprite-renderer.mjs";
import { spriteLibraryChanged } from "./sprite-layout.mjs";
import { moduleId } from "./profiles.mjs";
import { physical, snapshot } from "./inventory.mjs";
import { submitInventoryChange } from "./grid-editor.mjs";
import { registerInventoryDrag } from "./inventory-dnd.mjs";
import { availableSources, canBeLootSource, requestLoot } from "./loot.mjs";
import { configureStorage, lootDirectoryChanged } from "./loot-window.mjs";
import { accessToSurface, containerData } from "./containers.mjs";
import { configurePrimary, itemActionChoices, openSourceBrowser } from "./inventory-controls.mjs";
import { bindInventoryPopovers } from "./inventory-popovers.mjs";
import { registerItemIntake } from "./intake.mjs";
import { inventoryBoardView, itemView, surfaceView } from "./inventory-board.mjs";
import { defaultInventoryDockWidth, hasSheetRail, panelSections, refreshSheetRail, sheetAccess, sheetUsesActor } from "./sheet-rail.mjs";

const accessLabels = { quick: "Быстрый доступ", deep: "Глубокое хранение", closed: "Контейнер закрыт" };
const augmentWidth = 700;
const inventorySizeSetting = "inventoryWindowSizes";

function gridScroll(root) {
  return Array.from(root?.querySelectorAll(".cp-grid-scroll") ?? []).flatMap(node => {
    const surface = node.querySelector("[data-surface]")?.dataset.surface;
    return surface ? [[surface, node]] : [];
  });
}

export function registerWeaponPanels(DockedPanel, openWorkbench, openLootWindow, openWorkshop, tap) {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  game.settings.register(moduleId, inventorySizeSetting, { scope: "client", config: false, type: Object, default: {} });
  const sizeKey = `${game.world.id}.${game.user.id}`;
  const inventorySizes = game.settings.get(moduleId, inventorySizeSetting)[sizeKey] ?? {};
  function rememberInventorySize(mode, position) {
    const { width, height } = position;
    inventorySizes[mode] = mode === "floating" ? { width, height } : { width };
    const savedSizes = game.settings.get(moduleId, inventorySizeSetting);
    void game.settings.set(moduleId, inventorySizeSetting, { ...savedSizes, [sizeKey]: inventorySizes })
      .catch(error => console.warn("Cyberpunk FFG | Could not save the inventory window size.", error));
  }
  const templates = foundry.applications.handlebars.loadTemplates({
    cpArmoryBoard: `modules/${moduleId}/templates/inventory-board.hbs`,
    cpArmorySprite: `modules/${moduleId}/templates/weapon-sprite.hbs`,
    cpArmorySurfaces: `modules/${moduleId}/templates/inventory-surfaces.hbs`,
    cpArmoryAugments: `modules/${moduleId}/templates/augment-window.hbs`,
  });
  const openPanels = new Set();
  const containerWindows = new Map();
  const standalone = new WeakMap();
  const navigations = new WeakMap();
  const pending = new WeakMap();
  const actorFor = uuid => [...openPanels, ...containerWindows.values()].find(panel => panel.actor.uuid === uuid)?.actor;
  registerInventoryDrag(uuid => actorFor(uuid) ?? tap.actorFor(uuid), tap);
  registerItemIntake(actorFor);

  function bindCards(app, root) {
    return bindInventoryPopovers(root, { actor: app.actor, canEdit: () => app.canEditActor, compact: root.matches(".cp-inventory-board"),
      choices: (item, restoreFocus) => itemActionChoices(item, { openWorkbench, attack: attackWeapon, openWorkshop, restoreFocus,
        openContainer: app.item?.id === item.id ? undefined : openContainer, inventory: true }) });
  }

  class ContainerWindow extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-container"],
      position: { width: 360, height: 440 },
      window: { resizable: true },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/container-window.hbs` } };

    constructor(item) {
      super({ window: { title: item.name } });
      this.actor = item.actor;
      this.item = item;
    }

    get canEditActor() { return this.actor.isOwner && this.item.isOwner; }

    async _prepareContext(options) {
      await templates;
      const context = await super._prepareContext(options);
      const state = snapshot(this.actor);
      const surfaces = (state.containers.get(this.item.id) ?? []).map(surface => surfaceView(surface, state));
      const accessTier = surfaces[0]?.accessTier;
      return { ...context, actorUuid: this.actor.uuid, groups: [{ surfaces }], editable: this.canEditActor,
        acceptDrops: this.canEditActor, containerWindow: true,
        containerCard: itemView(this.item), accessTier,
        accessLabel: accessLabels[accessTier] };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.cleanCards?.();
      const root = this.element.querySelector(".cp-container-inventory");
      mountSprites(root);
      this.cleanCards = bindCards(this, root);
    }

    async close(options) {
      this.cleanCards?.();
      containerWindows.delete(this.item.uuid);
      return super.close(options);
    }
  }

  async function openContainer(item) {
    if (!item?.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id)
      || !snapshot(item.actor).containers.has(item.id)) return;
    let app = containerWindows.get(item.uuid);
    if (!app) {
      app = new ContainerWindow(item);
      containerWindows.set(item.uuid, app);
    }
    try {
      if (!app.rendered) await app.render({ force: true });
      app.bringToFront();
      return app;
    } catch (error) {
      await app.close();
      throw error;
    }
  }

  class WeaponPanel extends DockedPanel {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-weapon-panel"],
      position: { width: 380, height: 600 },
      window: { title: "Инвентарь" },
      actions: {
        ...augmentActions,
        async panelSection(_event, target) {
          await this.showSection(target.dataset.section);
        },
        async browseItems() {
          if (this.canBrowseItems) await openSourceBrowser(this.actor);
        },
        async configurePrimary() {
          await submitInventoryChange(() => configurePrimary(this.actor));
        },
        async attackReady(_event, target) {
          await submitInventoryChange(() => attackFromEquipment(this.actor, target.dataset.channel));
        },
        async openLoot() {
          await openLootWindow(this.actor);
        },
        async openTrade() {
          await openLootWindow(this.actor, true);
        },
        async manageLoot(_event, button) {
          try {
            await requestLoot("manage", { source: this.actor.uuid, kind: button.dataset.kind || null });
          } catch (error) {
            ui.notifications.warn(error.message);
          }
        },
        async configureStorage() {
          await configureStorage(this.actor);
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/weapon-panel.hbs` } };

    constructor(sheet, options) {
      super(sheet, options);
      this.actor = sheet.actor;
      this.sheet = sheet;
      this.navigation = navigations.get(sheet) ?? { section: "inventory" };
      navigations.set(sheet, this.navigation);
      this.scroll = new Map();
    }

    get canEditActor() { return sheetAccess(this.sheet, game.user) === "edit"; }
    get canBrowseItems() { return this.navigation?.section === "inventory" && this.canEditActor && this.actor.type === "character"; }
    get title() { return panelSections.find(entry => entry.id === this.navigation?.section)?.label ?? super.title; }
    get dockWidth() {
      if (this.navigation.section === "inventory") return inventorySizes.docked?.width ?? defaultInventoryDockWidth;
      if (this.navigation.section === "augments") return augmentWidth;
      return super.dockWidth;
    }

    detach() {
      super.detach();
      if (this.rendered && this.navigation.section === "inventory" && inventorySizes.floating) {
        this.setPosition(inventorySizes.floating);
      }
    }

    bindInventoryResize() {
      if (this.inventoryResize) return;
      const handle = this.element.querySelector(".window-resize-handle");
      if (!handle) return;
      this.inventoryResize = new AbortController();
      const { signal } = this.inventoryResize;
      const ownerWindow = handle.ownerDocument.defaultView;
      let start;
      handle.addEventListener("pointerdown", event => {
        if (event.button === 0 && this.navigation.section === "inventory") {
          start = { pointer: event.pointerId, mode: this.dockMode, width: this.position.width, height: this.position.height };
        }
      }, { signal });
      ownerWindow.addEventListener("pointercancel", event => {
        if (start?.pointer === event.pointerId) start = undefined;
      }, { signal, capture: true });
      ownerWindow.addEventListener("pointerup", event => {
        if (start?.pointer !== event.pointerId) return;
        const { mode, width, height } = start;
        start = undefined;
        if (this.navigation.section !== "inventory" || this.dockMode !== mode) return;
        const position = this.position;
        if (position.width !== width || (mode === "floating" && position.height !== height)) {
          rememberInventorySize(mode === "floating" ? "floating" : "docked", position);
          this.requestDockLayout();
        }
      }, { signal, capture: true });
    }

    _getHeaderControls() {
      const controls = super._getHeaderControls();
      if (this.canBrowseItems) controls.push({ icon: "fa-solid fa-box-open", label: "Импорт предмета", action: "browseItems" });
      return controls;
    }

    async showSection(section) {
      if (!panelSections.some(entry => entry.id === section)) return;
      this.navigation.section = section;
      if (this.rendered) {
        await this.render();
        this.focusSection();
      }
    }

    focusSection() {
      this.element?.querySelector("[data-cp-panel-heading]")?.focus({ preventScroll: true });
    }

    async _prepareContext(options) {
      await templates;
      const base = await super._prepareContext(options);
      const { section } = this.navigation;
      const context = {
        ...base,
        section,
        inventorySection: section === "inventory",
        augmentSection: section === "augments",
        label: panelSections.find(entry => entry.id === section).label,
        localNavigation: !hasSheetRail(this.sheet),
        sections: panelSections.map(entry => ({ ...entry, active: entry.id === section })),
        editable: this.canEditActor,
        actorName: this.actor.name,
      };
      if (section === "augments") {
        const { augmentSlot, augmentItem, augmentDraft } = this.navigation;
        return { ...context, augments: augmentView(this.actor, this.canEditActor, augmentSlot, augmentItem, augmentDraft) };
      }
      const inventory = snapshot(this.actor);
      const source = availableSources().find(entry => entry.uuid === this.actor.uuid);
      return {
        ...context, ...inventoryBoardView(this.actor, { editable: this.canEditActor, state: inventory }),
        canLoot: this.actor.type === "character",
        canManageLoot: game.user.isGM && canBeLootSource(this.actor),
        lootOpen: Boolean(source), tradeOpen: source?.kind === "merchant",
      };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.bindInventoryResize();
      this.cleanAugmentIcons?.();
      this.cleanAugmentIcons = undefined;
      this.cleanFitting?.();
      this.cleanFitting = undefined;
      this.cleanCards?.();
      this.cleanCards = undefined;
      const title = this.element.querySelector(".window-header .window-title");
      if (title) title.textContent = context.label;
      const menu = this.element.querySelector('.window-header [data-action="toggleControls"]');
      if (menu) {
        const label = this.canBrowseItems ? "Меню инвентаря" : game.i18n.localize("APPLICATION.TOOLS.ToggleControls");
        menu.setAttribute("aria-label", label);
        menu.dataset.tooltip = label;
      }
      const root = this.element.querySelector(".cp-augment-window");
      if (root) this.cleanAugmentIcons = bindAugmentIcons(root);
      if (root && this.canEditActor) {
        this.cleanCards = bindInventoryPopovers(root, {
          actor: this.actor, canEdit: () => this.canEditActor, choices: augmentItemActions.bind(this),
        });
        if (root.querySelector("[data-cp-fit-source]")) {
          this.cleanFitting = bindFittingDrag(root, augmentFitting.preview.bind(this), augmentFitting.stage.bind(this));
        }
      }
      if (context.section === "inventory") {
        const board = this.element.querySelector(".cp-inventory-board");
        this.cleanCards = bindCards(this, board);
        mountSprites(board);
        fitEquipmentSprites(board);
      }
      refreshSheetRail(this.sheet, this);
    }

    async close(options) {
      const returnFocus = this.fromRail && this.navigation.section;
      this.inventoryResize?.abort();
      this.inventoryResize = undefined;
      this.cleanCards?.();
      this.cleanAugmentIcons?.();
      this.cleanAugmentIcons = undefined;
      this.cleanFitting?.();
      this.cleanFitting = undefined;
      openPanels.delete(this);
      if (standalone.get(this.actor) === this) standalone.delete(this.actor);
      const result = await super.close(options);
      refreshSheetRail(this.sheet, null, returnFocus);
      return result;
    }

    async render(options) {
      this.cleanCards?.(true);
      const before = this.element?.querySelector(".window-content");
      const previous = before?.querySelector("[data-cp-panel-section]")?.dataset.cpPanelSection;
      const focused = before?.ownerDocument.activeElement;
      const target = before?.contains(focused) && focused;
      if (before && previous) this.scroll.set(previous, before.scrollTop);
      const offsets = new Map(gridScroll(before).map(([id, element]) => [id, element.scrollLeft]));
      if (offsets.size) this.gridOffsets = offsets;
      const result = await super.render({ ...options, window: { ...options?.window, controls: true } });
      const after = this.element?.querySelector(".window-content");
      if (after) {
        after.scrollTop = this.scroll.get(this.navigation.section) ?? 0;
        for (const [id, element] of gridScroll(after)) element.scrollLeft = this.gridOffsets?.get(id) ?? 0;
        if (target && !target.isConnected && previous === this.navigation.section) {
          const current = after.ownerDocument.activeElement;
          if (current === after.ownerDocument.body || this.element.contains(current)) {
            const keys = Object.keys(target.dataset);
            const match = keys.length && [...after.querySelectorAll(target.localName)].find(element =>
              keys.every(key => element.dataset[key] === target.dataset[key]));
            match?.focus?.({ preventScroll: true });
          }
        }
      }
      return result;
    }
  }

  const getPanel = sheet => DockedPanel.listActive(sheet).find(panel => panel instanceof WeaponPanel);

  async function openPanel(sheet, { section, fromRail = false } = {}) {
    if (!sheet?.rendered || !sheetAccess(sheet, game.user)) return;
    const previous = pending.get(sheet) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      if (!sheet.rendered || !sheetAccess(sheet, game.user)) return;
      const floating = standalone.get(sheet.actor);
      if (floating) await floating.close();
      const current = getPanel(sheet);
      if (!current && panelSections.some(entry => entry.id === section)) {
        const navigation = navigations.get(sheet) ?? {};
        navigation.section = section;
        navigations.set(sheet, navigation);
      }
      const panel = await WeaponPanel.open(sheet);
      openPanels.add(panel);
      if (fromRail) panel.fromRail = true;
      if (section && section !== panel.navigation.section) await panel.showSection(section);
      if (fromRail) panel.focusSection();
      return panel;
    });
    pending.set(sheet, task);
    try {
      return await task;
    } finally {
      if (pending.get(sheet) === task) pending.delete(sheet);
    }
  }

  for (const hook of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, item => {
      for (const panel of openPanels) {
        if (panel.actor.uuid === item.actor?.uuid && panel.rendered) void panel.render();
      }
      for (const window of containerWindows.values()) {
        if (window.actor.uuid !== item.actor?.uuid || !window.rendered) continue;
        if (!window.actor.items.has(window.item.id) || !containerData(physical(window.item))) void window.close();
        else void window.render();
      }
    });
  }
  for (const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
    Hooks.on(hook, effect => {
      if (!augmentData(effect.parent)) return;
      for (const panel of openPanels) {
        if (panel.actor.uuid === effect.parent.actor?.uuid && panel.navigation.section === "augments") void panel.render();
      }
    });
  }
  Hooks.on("updateActor", actor => {
    for (const panel of openPanels) {
      if (!sheetUsesActor(panel.sheet, actor)) continue;
      if (!sheetAccess(panel.sheet, game.user)) void panel.close();
      else if (panel.rendered) void panel.render();
    }
    for (const window of containerWindows.values()) {
      if (window.actor.uuid === actor.uuid && !actor.isOwner) void window.close();
    }
  });
  Hooks.on(lootDirectoryChanged, () => {
    for (const panel of openPanels) if (panel.rendered) void panel.render();
  });
  Hooks.on(spriteLibraryChanged, () => {
    for (const app of [...openPanels, ...containerWindows.values()]) {
      if (app.rendered) void app.render();
    }
  });
  Hooks.on("updateWorldTime", () => {
    for (const panel of openPanels) {
      if (panel.rendered && panel.actor.items.some(item =>
        weaponState(item)?.profiles.some(profile => profile.loaded?.backpack))) void panel.render();
    }
  });
  async function toggleInventory(actor = game.user.character) {
    if (!actor?.isOwner) return;
    if (actor.sheet?.rendered) {
      const current = getPanel(actor.sheet);
      if (current) return current.close();
      return openPanel(actor.sheet, { section: "inventory" });
    }
    const current = standalone.get(actor);
    if (current?.rendered) return current.close();
    const panel = new WeaponPanel({ actor }, { id: `cp-inventory-${foundry.utils.randomID()}`,
      position: { width: defaultInventoryDockWidth, ...inventorySizes.floating } });
    standalone.set(actor, panel);
    panel.detach();
    await panel.render({ force: true });
    openPanels.add(panel);
    return panel;
  }
  return { openPanel, toggleInventory, openContainer, getPanel };
}
