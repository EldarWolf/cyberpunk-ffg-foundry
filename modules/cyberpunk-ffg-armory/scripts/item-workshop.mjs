import { submitInventoryChange } from "./grid-editor.mjs";
import { openItemActions } from "./inventory-controls.mjs";
import { openProfileEditor } from "./profile-authoring.mjs";
import { moduleId } from "./profiles.mjs";

const itemTypes = new Set(["weapon", "armour", "gear", "itemattachment"]);
const overview = { id: "", label: "Предмет" };

export function canOpenItemWorkshop(item, user) {
  return Boolean(user?.isGM && item?.isOwner && itemTypes.has(item.type));
}

export function registerItemWorkshop(registry, openWorkbench, attack) {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new Map();

  class ItemWorkshop extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-item-workshop"],
      position: { width: 440, height: "auto" },
      window: { resizable: true },
      actions: {
        async selectPanel(_event, target) {
          const id = target.dataset.panelId;
          if (id === this.activeId || !canOpenItemWorkshop(this.item, game.user)) return;
          if (id && !this.panels().some(panel => panel.id === id)) return;
          this.activeId = id;
          return this.render();
        },
        editProfiles() {
          if (canOpenItemWorkshop(this.item, game.user)) return openProfileEditor(this.item);
        },
        itemActions() {
          if (canOpenItemWorkshop(this.item, game.user)) return openItemActions(this.item, openWorkbench, attack);
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/item-workshop.hbs` } };

    constructor(item, sheet) {
      super({ window: { title: `Мастерская · ${item.name}` } });
      this.item = item;
      this.sheet = sheet;
      this.activeId = "";
      this.mountedPanel = null;
    }

    panels() {
      return canOpenItemWorkshop(this.item, game.user) ? registry.getItemSheetPanels(this.item, this.sheet) : [];
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const available = this.panels();
      const panel = available.find(entry => entry.id === this.activeId);
      this.activeId = panel?.id ?? "";
      const tabs = [overview, ...available].map(({ id, label }) => ({ id, label, active: id === this.activeId }));
      return { ...context, tabs, panel, hasExtensions: available.length > 0, builtIn: !panel };
    }

    extensionContext(root) {
      return { root, item: this.item, sheet: this.sheet, user: game.user, app: this,
        editable: canOpenItemWorkshop(this.item, game.user), refresh: () => this.render(),
        run: submitInventoryChange };
    }

    async releasePanel() {
      const mounted = this.mountedPanel;
      this.mountedPanel = null;
      if (mounted?.panel.onClose) {
        await submitInventoryChange(() => mounted.panel.onClose(mounted.context));
      }
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      await this.releasePanel();
      if (!context.panel || !canOpenItemWorkshop(this.item, game.user)) return;
      const root = this.element.querySelector("[data-cp-workshop-panel]");
      if (!root) return;
      const input = this.extensionContext(root);
      this.mountedPanel = { panel: context.panel, context: input };
      await submitInventoryChange(async () => {
        const content = await context.panel.render(input);
        if (this.mountedPanel?.context !== input || !root.isConnected) return;
        if (content instanceof HTMLElement) root.replaceChildren(content);
        else if (typeof (content?.html ?? content) === "string") root.innerHTML = content?.html ?? content;
        await context.panel.bind?.(input);
      });
    }

    async close(options) {
      open.delete(this.item.uuid);
      await this.releasePanel();
      return super.close(options);
    }
  }

  Hooks.on("deleteItem", item => {
    const app = open.get(item.uuid);
    if (app) void app.close();
  });

  return async (item, sheet = item?.sheet) => {
    if (!canOpenItemWorkshop(item, game.user)) return;
    let app = open.get(item.uuid);
    if (!app) {
      app = new ItemWorkshop(item, sheet);
      open.set(item.uuid, app);
    }
    try {
      if (!app.rendered) await app.render({ force: true });
      app.bringToFront();
      return app;
    } catch (error) {
      await app.close();
      throw error;
    }
  };
}
