import { attackWeapon } from "./attack.mjs";
import { ammunition, makeAmmoFixture, missingAmmoFixture } from "./ammo.mjs";
import { openAmmoEditor, openMagazineEditor, openReload } from "./ammo-dialogs.mjs";
import { augmentData } from "./augment-state.mjs";
import { attachment, weaponSprite, weaponVisual } from "./attachments.mjs";
import { openAttachmentEditor } from "./workbench.mjs";
import { activeProfile, fixtureAmmoFamily, magazineFor, makeFixture, moduleId, weaponState } from "./profiles.mjs";
import { displayTrack, pockets } from "./grid.mjs";
import { makeGridFixture, moveItem, physical, snapshot, writeInventory } from "./inventory.mjs";
import { askForRecipient, openGridEditor } from "./grid-editor.mjs";
import { registerInventoryDrag } from "./inventory-dnd.mjs";
import { availableSources, canBeLootSource, makeLootFixtures, requestLoot } from "./loot.mjs";
import { lootDirectoryChanged } from "./loot-window.mjs";
import { makeMerchantFixture } from "./merchant.mjs";

function itemView(item) {
  const data = physical(item);
  const ammo = ammunition(item);
  const state = weaponState(item);
  const augment = augmentData(item);
  return {
    id: item.id, name: item.name, img: item.img, rotated: Boolean(data.placement?.rotated),
    canEditAmmo: game.user.isGM && item.type === "gear" && !data.backpack && !attachment(item) && !augment,
    canEditAttachment: game.user.isGM && ["gear", "itemattachment"].includes(item.type) && !data.backpack && !ammo && !augment,
    ammo: ammo ? { quantity: item.system.quantity?.value ?? 0 } : null,
    sprite: state && weaponSprite(weaponVisual(item, state)),
  };
}

function surfaceView(surface) {
  const bag = surface.item;
  return {
    id: surface.id,
    label: surface.label,
    style: `--grid-w:${surface.w}; --grid-h:${surface.h}`,
    bag: bag ? { ...itemView(bag), worn: Boolean(physical(bag).worn) } : null,
    items: surface.occupants.map(entry => ({ ...itemView(entry.item), style: displayTrack(entry) })),
  };
}

export function registerWeaponPanels(DockedPanel, openWorkbench, openLootWindow, openAugmentWindow) {
  const panels = new WeakMap();
  const openPanels = new Set();
  registerInventoryDrag(uuid => Array.from(openPanels).find(panel => panel.actor.uuid === uuid)?.actor);

  class WeaponPanel extends DockedPanel {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-weapon-panel"],
      position: { width: 380, height: 600 },
      window: { title: "Инвентарь" },
      actions: {
        async openLoot() {
          await openLootWindow(this.actor);
        },
        async openTrade() {
          await openLootWindow(this.actor, true);
        },
        async openAugments() {
          await openAugmentWindow(this.actor);
        },
        async manageLoot(_event, button) {
          try {
            await requestLoot("manage", { source: this.actor.uuid, kind: button.dataset.kind || null });
          } catch (error) {
            ui.notifications.warn(error.message);
          }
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
        async editGrid(_event, target) {
          await this.inventoryAction(target, item => openGridEditor(item));
        },
        async equipBag(_event, target) {
          await this.inventoryAction(target, item => moveItem(item, this.actor, { kind: "equip" }));
        },
        async removeBag(_event, target) {
          await this.inventoryAction(target, item => moveItem(item, this.actor, { kind: "loose" }));
        },
        async rotateItem(_event, target) {
          await this.inventoryAction(target, item => {
            const placement = physical(item).placement;
            return moveItem(item, this.actor, { ...placement, kind: "grid", rotated: !placement?.rotated });
          });
        },
        async transferBag(_event, target) {
          await this.inventoryAction(target, item => askForRecipient(item));
        },
        async makeFixture() {
          await makeFixture(this.actor);
          await this.render();
        },
        async makeAmmoFixture() {
          await makeAmmoFixture(this.actor);
        },
        async editAmmo(_event, target) {
          await this.inventoryAction(target, openAmmoEditor);
        },
        async editAttachment(_event, target) {
          await this.inventoryAction(target, openAttachmentEditor);
        },
        async workbench(_event, target) {
          await this.inventoryAction(target, openWorkbench);
        },
        async editMagazine(_event, target) {
          await this.inventoryAction(target, openMagazineEditor);
        },
        async reload(_event, target) {
          await this.inventoryAction(target, openReload);
        },
        async selectProfile(_event, target) {
          await this.inventoryAction(target, item => writeInventory(async () => {
            const state = weaponState(item);
            const activeId = target.dataset.profileId;
            if (!state?.profiles.some(profile => profile.id === activeId)) return;
            await item.setFlag(moduleId, "weapon", { ...state, activeId });
          }));
        },
        async attack(_event, target) {
          await attackWeapon(this.actor.items.get(target.dataset.itemId));
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/weapon-panel.hbs` } };

    constructor(sheet) {
      super(sheet, { id: `${moduleId}-${sheet.actor.uuid.replaceAll(".", "-")}` });
      this.actor = sheet.actor;
      this.sheet = sheet;
    }

    async inventoryAction(target, operation) {
      const item = this.actor.items.get(target.dataset.itemId);
      if (!item) return;
      try { await operation(item); }
      catch (error) { ui.notifications.warn(error.message); }
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const weapons = Array.from(this.actor.items).flatMap(item => {
        const state = weaponState(item);
        if (!state) return [];
        const active = activeProfile(state);
        const magazine = magazineFor(state, active);
        return [{
          id: item.id,
          name: item.name,
          sprite: weaponSprite(weaponVisual(item, state)),
          magazine: magazine && { ...magazine, rounds: active.loaded?.rounds ?? 0, label: active.loaded?.label },
          profiles: state.profiles.map(profile => ({
            ...profile,
            active: profile.id === state.activeId,
          })),
        }];
      });
      const inventory = snapshot(this.actor);
      const groups = [{ isPockets: true, surfaces: pockets.map(pocket => surfaceView(inventory.bySurface.get(pocket.id))) }];
      if (inventory.backpacks.length) groups.push({ surfaces: inventory.backpacks.map(surfaceView) });
      const source = availableSources().find(entry => entry.uuid === this.actor.uuid);
      return {
        ...context, weapons, groups,
        actorUuid: this.actor.uuid,
        canLoot: this.actor.type === "character",
        canManageLoot: game.user.isGM && canBeLootSource(this.actor),
        lootOpen: Boolean(source), tradeOpen: source?.kind === "merchant",
        canMakeMerchantFixture: game.user.isGM && this.actor.type === "character" && !game.actors.some(actor => actor.name === "QA — Торговец"),
        canMakeLootFixtures: game.user.isGM && this.actor.type === "character"
          && !["QA — Схрон", "QA — Караульный"].every(name => game.actors.some(actor => actor.name === name)),
        loose: inventory.loose.map(itemView),
        equipped: inventory.equipped && itemView(inventory.equipped.item),
        canCreateGrid: game.user.isGM && !inventory.backpacks.length,
        canCreateFixture: game.user.isGM && !weapons.length,
        canEditMagazine: game.user.isGM,
        canCreateAmmoFixture: game.user.isGM && weapons.some(weapon => weapon.magazine?.family === fixtureAmmoFamily)
          && missingAmmoFixture(this.actor).length > 0,
      };
    }

    async close(options) {
      openPanels.delete(this);
      panels.delete(this.sheet);
      return super.close(options);
    }
  }

  async function openPanel(sheet) {
    if (!sheet?.actor?.isOwner || !sheet.rendered) return;
    let panel = panels.get(sheet);
    if (!panel) {
      panel = new WeaponPanel(sheet);
      panels.set(sheet, panel);
      openPanels.add(panel);
    }
    await panel.render({ force: true });
    panel.bringToFront();
    return panel;
  }

  for (const hook of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, item => {
      for (const panel of openPanels) {
        if (panel.actor.uuid === item.actor?.uuid && panel.rendered) void panel.render();
      }
    });
  }
  Hooks.on(lootDirectoryChanged, () => {
    for (const panel of openPanels) if (panel.rendered) void panel.render();
  });
  return { openPanel };
}
