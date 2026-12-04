import { attackWeapon } from "./attack.mjs";
import { makeFixture, moduleId, weaponState } from "./profiles.mjs";

export function registerWeaponPanels(DockedPanel) {
  const panels = new WeakMap();
  const openPanels = new Set();

  class WeaponPanel extends DockedPanel {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-weapon-panel"],
      position: { width: 380, height: 480 },
      window: { title: "Инвентарь" },
      actions: {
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
      return { ...context, weapons, canCreateFixture: game.user.isGM && !weapons.length };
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
