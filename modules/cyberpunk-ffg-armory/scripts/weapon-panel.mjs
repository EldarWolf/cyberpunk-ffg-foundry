import { attackFromEquipment, attackWeapon } from "./attack.mjs";
import { ammunition, makeAmmoFixture, missingAmmoFixture } from "./ammo.mjs";
import { openAmmoEditor, openMagazineEditor, openReload } from "./ammo-dialogs.mjs";
import { augmentData } from "./augment-state.mjs";
import { augmentActions, augmentFitting, augmentView } from "./augment-window.mjs";
import { bindFittingDrag } from "./fitting-drag.mjs";
import { attachment, weaponSprite, weaponVisual } from "./attachments.mjs";
import { attachmentFitting, bindWorkbenchSelections, openAttachmentEditor, WorkbenchDraft, workbenchActions } from "./workbench.mjs";
import { activeProfile, fixtureAmmoFamily, magazineFor, makeFixture, moduleId, platformState, weaponState } from "./profiles.mjs";
import { displayTrack, pockets } from "./grid.mjs";
import { makeGridFixture, physical, setContainerOpen, snapshot } from "./inventory.mjs";
import { askForRecipient, openGridEditor, submitInventoryChange } from "./grid-editor.mjs";
import { registerInventoryDrag } from "./inventory-dnd.mjs";
import { availableSources, canBeLootSource, makeLootFixtures, requestLoot } from "./loot.mjs";
import { configureStorage, lootDirectoryChanged } from "./loot-window.mjs";
import { makeMerchantFixture } from "./merchant.mjs";
import { accessToSurface, containerData, personalSurface } from "./containers.mjs";
import { combatSources, equipItem, equipmentRows, primaryCost, primaryLoadout, readyWeapon, selectEquipmentProfile, slotOf } from "./equipment.mjs";
import { configurePrimary, openItemActions, openSourceBrowser } from "./inventory-controls.mjs";
import { registerItemIntake } from "./intake.mjs";
import { storageSurfaceId } from "./storage.mjs";
import { hasSheetRail, panelSections, refreshSheetRail, sheetAccess, sheetUsesActor } from "./sheet-rail.mjs";
import { confirmDrop, openMoveDialog, previewMove, submitMove } from "./inventory-move.mjs";

function itemView(item) {
  const data = physical(item);
  const box = containerData(data);
  const ammo = ammunition(item);
  const state = weaponState(item);
  const augment = augmentData(item);
  return {
    id: item.id, name: item.name, img: item.img, rotated: Boolean(data.placement?.rotated),
    isContainer: Boolean(box),
    canEditAmmo: game.user.isGM && item.type === "gear" && !box && !attachment(item) && !augment,
    canEditAttachment: game.user.isGM && ["gear", "itemattachment"].includes(item.type) && !box && !ammo && !augment,
    ammo: ammo ? { quantity: item.system.quantity?.value ?? 0 } : null,
    sprite: state && weaponSprite(weaponVisual(item, state)),
  };
}

function surfaceView(surface, state) {
  const bag = surface.item;
  const parent = bag && state.bySurface.get(state.physical.get(bag.id)?.placement?.surface);
  const reachable = !parent || accessToSurface(state, parent).allowed;
  const access = accessToSurface(state, surface);
  return {
    id: surface.id,
    label: surface.label,
    columns: surface.w,
    rows: surface.h,
    style: `--grid-w:${surface.w}; --grid-h:${surface.h}`,
    bag: bag ? { ...itemView(bag), worn: Boolean(physical(bag).worn) } : null,
    personal: surface.id === personalSurface.id,
    regularBag: surface.box?.frame,
    canToggle: reachable && surface.box?.accessTier === "closed",
    showControls: reachable && bag && state.containers.get(bag.id)?.[0] === surface,
    blocked: !access.allowed,
    accessTier: access.tier,
    items: surface.occupants.map(entry => ({ ...itemView(entry.item), style: displayTrack(entry) })),
  };
}

const accessLabels = { quick: "Быстрый доступ", deep: "Глубокое хранение", closed: "Контейнер закрыт" };
const slotLabels = { primary: "Primary · 1", offhand: "Primary · 2", holster: "Secondary", melee: "Ближнее",
  armour: "Броня", backpack: "Рюкзак" };
const inventoryWidth = 640;

function handView(item, label, channel) {
  const state = item && weaponState(item);
  return { label, channel, name: item?.name, profile: state ? activeProfile(state).label : item?.system?.skill?.value };
}

function gridScroll(root) {
  return Array.from(root?.querySelectorAll(".cp-grid-scroll") ?? []).flatMap(node => {
    const surface = node.querySelector("[data-surface]")?.dataset.surface;
    return surface ? [[surface, node]] : [];
  });
}

const workbenchKinds = [
  { id: "weapon", label: "Оружие" },
  { id: "armour", label: "Броня" },
];

const kindOf = item => item.type === "armour" ? "armour" : "weapon";

export function registerWeaponPanels(DockedPanel, openWorkbench, openLootWindow, openWorkshop) {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const templates = foundry.applications.handlebars.loadTemplates({
    cpArmorySprite: `modules/${moduleId}/templates/weapon-sprite.hbs`,
    cpArmorySurfaces: `modules/${moduleId}/templates/inventory-surfaces.hbs`,
    cpArmoryAugments: `modules/${moduleId}/templates/augment-window.hbs`,
    cpArmoryWorkbench: `modules/${moduleId}/templates/workbench.hbs`,
  });
  const openPanels = new Set();
  const containerWindows = new Map();
  const standalone = new WeakMap();
  const navigations = new WeakMap();
  const pending = new WeakMap();
  const actorFor = uuid => [...openPanels, ...containerWindows.values()].find(panel => panel.actor.uuid === uuid)?.actor;
  registerInventoryDrag(actorFor);
  registerItemIntake(actorFor);

  function inventoryAction(target, operation) {
    const item = this.actor.items.get(target.dataset.itemId);
    if (item) return submitInventoryChange(() => operation(item));
  }

  const gridActions = {
    openContainer(_event, target) {
      return inventoryAction.call(this, target, openContainer);
    },
    itemActions(_event, target) {
      return inventoryAction.call(this, target, item => openItemActions(item, openWorkbench, attackWeapon, openWorkshop, openContainer));
    },
    async moveItem(_event, target) {
      await inventoryAction.call(this, target, openMoveDialog);
      const source = [...this.element?.querySelectorAll('[data-action="moveItem"]') ?? []]
        .find(button => button.dataset.itemId === target.dataset.itemId);
      (source ?? this.element?.querySelector("[data-cp-panel-heading]"))?.focus({ preventScroll: true });
    },
    toggleContainer(_event, target) {
      return inventoryAction.call(this, target, item => setContainerOpen(item, !physical(item).container?.open));
    },
    editGrid(_event, target) {
      return inventoryAction.call(this, target, openGridEditor);
    },
    editAmmo(_event, target) {
      return inventoryAction.call(this, target, openAmmoEditor);
    },
    editAttachment(_event, target) {
      return inventoryAction.call(this, target, openAttachmentEditor);
    },
    equipBag(_event, target) {
      return inventoryAction.call(this, target, item => {
        const destination = { kind: "slot", slot: "backpack" };
        const plan = previewMove(item, this.actor, destination);
        return confirmDrop(plan, () => submitMove(item, this.actor, destination, plan.expected));
      });
    },
    transferBag(_event, target) {
      return inventoryAction.call(this, target, askForRecipient);
    },
  };

  class ContainerWindow extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-container"],
      position: { width: 360, height: 440 },
      window: { resizable: true },
      actions: gridActions,
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/container-window.hbs` } };

    constructor(item) {
      super({ window: { title: item.name } });
      this.actor = item.actor;
      this.item = item;
    }

    async _prepareContext(options) {
      await templates;
      const context = await super._prepareContext(options);
      const state = snapshot(this.actor);
      const surfaces = (state.containers.get(this.item.id) ?? []).map(surface => surfaceView(surface, state));
      const accessTier = surfaces[0]?.accessTier;
      return { ...context, actorUuid: this.actor.uuid, groups: [{ surfaces }], containerWindow: true, accessTier,
        accessLabel: accessLabels[accessTier] };
    }

    async close(options) {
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
        ...gridActions,
        ...augmentActions,
        ...workbenchActions,
        async panelSection(_event, target) {
          await this.showSection(target.dataset.section);
        },
        async workbenchKind(_event, target) {
          await this.showKind(target.dataset.kind);
        },
        async browseItems() {
          await openSourceBrowser(this.actor);
        },
        async clearSlot(_event, target) {
          await this.inventoryAction(target, item => equipItem(item, null));
        },
        async readyWeapon(_event, target) {
          await this.inventoryAction(target, readyWeapon);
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
        async makeLootFixtures() {
          await makeLootFixtures();
          await this.render();
        },
        async makeMerchantFixture() {
          await makeMerchantFixture();
          await this.render();
        },
        async makeGridFixture() {
          await makeGridFixture(this.actor);
        },
        async makeFixture() {
          await makeFixture(this.actor);
          await this.render();
        },
        async makeAmmoFixture() {
          await makeAmmoFixture(this.actor);
        },
        async workbench(_event, target) {
          await this.inventoryAction(target, item => this.showSection("attachments", item));
        },
        async editMagazine(_event, target) {
          await this.inventoryAction(target, openMagazineEditor);
        },
        async reload(_event, target) {
          await this.inventoryAction(target, openReload);
        },
        async selectProfile(_event, target) {
          await this.inventoryAction(target, item => selectEquipmentProfile(item, target.dataset.profileId));
        },
        async attack(_event, target) {
          await attackWeapon(this.actor.items.get(target.dataset.itemId));
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/weapon-panel.hbs` } };

    constructor(sheet, options) {
      super(sheet, options);
      this.actor = sheet.actor;
      this.sheet = sheet;
      this.navigation = navigations.get(sheet) ?? { section: "inventory", kind: "weapon", items: {} };
      navigations.set(sheet, this.navigation);
      this.drafts = new Map();
      this.scroll = new Map();
    }

    get canEditActor() { return sheetAccess(this.sheet, game.user) === "edit"; }
    get canEditWorkbench() { return this.canEditActor && this.workbenchDraft?.weapon.isOwner; }
    get title() { return panelSections.find(entry => entry.id === this.navigation?.section)?.label ?? super.title; }
    get dockWidth() { return this.navigation.section === "inventory" ? inventoryWidth : super.dockWidth; }

    async inventoryAction(target, operation) {
      if (this.canEditActor) return inventoryAction.call(this, target, operation);
    }

    async showSection(section, item) {
      if (!panelSections.some(entry => entry.id === section)) return;
      this.navigation.section = section;
      if (item) {
        this.navigation.kind = kindOf(item);
        this.navigation.items[this.navigation.kind] = item.id;
      }
      if (this.rendered) {
        await this.render();
        this.focusSection();
      }
    }

    async showKind(kind) {
      if (!workbenchKinds.some(entry => entry.id === kind)) return;
      this.navigation.kind = kind;
      await this.render();
      this.element.querySelector(`[data-action="workbenchKind"][data-kind="${kind}"]`)?.focus();
    }

    focusSection() {
      this.element?.querySelector("[data-cp-panel-heading]")?.focus({ preventScroll: true });
    }

    prepareWorkbench() {
      const { kind, items } = this.navigation;
      const candidates = [...this.actor.items].filter(item => kindOf(item) === kind && platformState(item));
      const item = candidates.find(entry => entry.id === items[kind]) ?? candidates[0];
      items[kind] = item?.id;
      if (item && this.drafts.get(item.id)?.weapon !== item) this.drafts.set(item.id, new WorkbenchDraft(item));
      this.workbenchDraft = item && this.drafts.get(item.id);
      return {
        kinds: workbenchKinds.map(entry => ({ ...entry, active: entry.id === kind })),
        platforms: candidates.map(entry => ({ id: entry.id, name: entry.name, selected: entry === item })),
        workbench: this.workbenchDraft?.view({ editable: this.canEditWorkbench, inline: true }),
      };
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
      if (section !== "attachments") this.workbenchDraft = undefined;
      if (section === "augments") return { ...context, augments: augmentView(this.actor, this.canEditActor, this.navigation.augmentSlot) };
      if (section === "attachments") return { ...context, ...this.prepareWorkbench() };
      if (!this.canEditActor) {
        return { ...context, readOnlyItems: [...this.actor.items]
          .filter(item => ["weapon", "armour", "gear", "itemattachment"].includes(item.type))
          .map(({ name, img }) => ({ name, img })) };
      }
      const combat = combatSources(this.actor);
      const priorities = new Map(combat.map(({ item }, priority) => [item.id, priority]));
      const weapons = Array.from(this.actor.items).flatMap(item => {
        const state = weaponState(item);
        if (!state) return [];
        const active = activeProfile(state);
        const magazine = magazineFor(state, active);
        return [{
          id: item.id,
          name: item.name,
          magazine: magazine && { ...magazine, rounds: active.loaded?.rounds ?? 0, label: active.loaded?.label,
            cooling: active.loaded?.backpack ? Math.max(0, Math.ceil(active.loaded.backpack.readyAt - game.time.worldTime)) : 0 },
          profiles: state.profiles.map(profile => ({
            ...profile,
            active: profile.id === state.activeId,
          })),
        }];
      }).sort((left, right) => (priorities.get(left.id) ?? Infinity) - (priorities.get(right.id) ?? Infinity));
      const inventory = snapshot(this.actor);
      const groups = [{ isPockets: true, surfaces: pockets.map(pocket => surfaceView(inventory.bySurface.get(pocket.id), inventory)) }];
      const storage = inventory.bySurface.get(storageSurfaceId);
      if (storage) groups.unshift({ surfaces: [surfaceView(storage, inventory)] });
      for (const [id, label] of [["rig", "Разгрузка"], ["backpack", "Рюкзак"], ["belt", "Пояс"]]) {
        const worn = [...inventory.containers.values()].find(([surface]) => slotOf(surface.item) === id && physical(surface.item).worn);
        if (worn) groups.push({ label, surfaces: worn.map(surface => surfaceView(surface, inventory)) });
      }
      const personal = inventory.bySurface.get(personalSurface.id);
      if (personal) groups.push({ surfaces: [surfaceView(personal, inventory)] });
      const looseBags = [...inventory.containers.values()].map(([{ item }]) => item)
        .filter(item => physical(item).backpack && !slotOf(item) && !physical(item).placement);
      const primary = primaryLoadout(this.actor);
      const primaryItems = new Set(primary.items);
      const source = availableSources().find(entry => entry.uuid === this.actor.uuid);
      return {
        ...context, weapons, groups,
        actorUuid: this.actor.uuid,
        equipment: equipmentRows(this.actor)
          .map(({ item, id, label }) => ({ id, label: slotLabels[id] ?? label, item: item && itemView(item),
            cost: primaryItems.has(item) ? primaryCost(item) : null,
            canReady: primaryItems.has(item) && primary.main !== item })),
        primary: { used: primary.used, capacity: primary.capacity },
        hands: primary.main && primaryCost(primary.main) === 2 ? [handView(primary.main, "Обе руки", "primary")]
          : [handView(primary.main, "Основная", "primary"), handView(primary.offhand, "Вторая", "offhand")],
        canConfigurePrimary: game.user.isGM,
        readySource: combat[0]?.item.name,
        hasMeleeSource: combat.some(entry => entry.channel === "melee"),
        canLoot: this.actor.type === "character",
        canManageLoot: game.user.isGM && canBeLootSource(this.actor),
        lootOpen: Boolean(source), tradeOpen: source?.kind === "merchant",
        canMakeMerchantFixture: game.user.isGM && this.actor.type === "character" && !game.actors.some(actor => actor.name === "QA — Торговец"),
        canMakeLootFixtures: game.user.isGM && this.actor.type === "character"
          && !["QA — Схрон", "QA — Караульный"].every(name => game.actors.some(actor => actor.name === name)),
        loose: [...inventory.loose, ...looseBags].map(itemView),
        canCreateGrid: game.user.isGM && !inventory.backpacks.length,
        canCreateFixture: game.user.isGM && !weapons.length,
        canEditMagazine: game.user.isGM,
        canCreateAmmoFixture: game.user.isGM && weapons.some(weapon => weapon.magazine?.family === fixtureAmmoFamily)
          && missingAmmoFixture(this.actor).length > 0,
      };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.cleanFitting?.();
      this.cleanFitting = undefined;
      const title = this.element.querySelector(".window-header .window-title");
      if (title) title.textContent = context.label;
      const fitting = context.section === "attachments" ? attachmentFitting : augmentFitting;
      const root = this.element.querySelector(".cp-augment-window, .cp-workbench");
      if (root?.querySelector("[data-cp-fit-source]")) {
        this.cleanFitting = bindFittingDrag(root, fitting.preview.bind(this), fitting.install.bind(this));
      }
      if (context.section === "attachments") {
        bindWorkbenchSelections(this);
        const select = this.element.querySelector("[data-cp-platform]");
        if (select) select.onchange = async () => {
          this.navigation.items[this.navigation.kind] = select.value;
          await this.render();
          this.element.querySelector("[data-cp-platform]")?.focus();
        };
      }
      refreshSheetRail(this.sheet, this);
    }

    async close(options) {
      const returnFocus = this.fromRail && this.navigation.section;
      this.cleanFitting?.();
      this.cleanFitting = undefined;
      openPanels.delete(this);
      if (standalone.get(this.actor) === this) standalone.delete(this.actor);
      const result = await super.close(options);
      refreshSheetRail(this.sheet, null, returnFocus);
      return result;
    }

    async render(options) {
      const before = this.element?.querySelector(".window-content");
      const previous = before?.querySelector("[data-cp-panel-section]")?.dataset.cpPanelSection;
      const focused = before?.ownerDocument.activeElement;
      const target = before?.contains(focused) && focused;
      if (before && previous) this.scroll.set(previous, before.scrollTop);
      const profiles = before?.querySelector(".cp-profile-list")?.open;
      if (profiles !== undefined) this.profilesOpen = profiles;
      const offsets = new Map(gridScroll(before).map(([id, element]) => [id, element.scrollLeft]));
      if (offsets.size) this.gridOffsets = offsets;
      const result = await super.render(options);
      const after = this.element?.querySelector(".window-content");
      if (after) {
        const details = after.querySelector(".cp-profile-list");
        if (details && this.profilesOpen !== undefined) details.open = this.profilesOpen;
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
        const navigation = navigations.get(sheet) ?? { kind: "weapon", items: {} };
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
    const panel = new WeaponPanel({ actor }, { id: `cp-inventory-${foundry.utils.randomID()}`, position: { width: inventoryWidth } });
    standalone.set(actor, panel);
    panel.detach();
    await panel.render({ force: true });
    openPanels.add(panel);
    return panel;
  }
  return { openPanel, toggleInventory, openContainer, getPanel };
}
