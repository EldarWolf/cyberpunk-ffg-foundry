import { attackWeapon } from "./attack.mjs";
import { makeFixture, moduleId, weaponState } from "./profiles.mjs";
import { displayTrack, pockets } from "./grid.mjs";
import { makeGridFixture, moveItem, physical, snapshot } from "./inventory.mjs";
import { askForRecipient, openGridEditor } from "./grid-editor.mjs";
import { registerInventoryDrag } from "./inventory-dnd.mjs";

function itemView(item) {
  return { id: item.id, name: item.name, img: item.img, rotated: Boolean(physical(item).placement?.rotated) };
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

export function registerWeaponPanels(DockedPanel) {
  const panels = new WeakMap();
  const openPanels = new Set();
  registerInventoryDrag(uuid => Array.from(openPanels).find(panel => panel.actor.uuid === uuid)?.actor);

  class WeaponPanel extends DockedPanel {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-weapon-panel"],
      position: { width: 380, height: 600 },
      window: { title: "Инвентарь" },
      actions: {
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
        async selectProfile(_event, target) {
          const item = this.actor.items.get(target.dataset.itemId);
          const state = weaponState(item);
          const activeId = target.dataset.profileId;
          if (!state?.profiles.some(profile => profile.id === activeId)) return;
          await item.setFlag(moduleId, "weapon", { ...state, activeId });
          await this.render();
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
        return [{
          id: item.id,
          name: item.name,
          profiles: state.profiles.map(profile => ({
            ...profile,
            active: profile.id === state.activeId,
          })),
        }];
      });
      const inventory = snapshot(this.actor);
      const groups = [{ isPockets: true, surfaces: pockets.map(pocket => surfaceView(inventory.bySurface.get(pocket.id))) }];
      if (inventory.backpacks.length) groups.push({ surfaces: inventory.backpacks.map(surfaceView) });
      return {
        ...context, weapons, groups,
        actorUuid: this.actor.uuid,
        loose: inventory.loose.map(itemView),
        equipped: inventory.equipped && itemView(inventory.equipped.item),
        canCreateGrid: game.user.isGM && !inventory.backpacks.length,
        canCreateFixture: game.user.isGM && !weapons.length,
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

  Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
    if (!sheet.actor?.isOwner) return;
    buttons.unshift({
      class: "cp-ffg-inventory-button",
      icon: "fas fa-table-cells-large",
      label: "Инвентарь",
      onclick: () => openPanel(sheet),
    });
  });

  for (const hook of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, item => {
      for (const panel of openPanels) {
        if (panel.actor.uuid === item.actor?.uuid && panel.rendered) void panel.render();
      }
    });
  }
  return { openPanel };
}
