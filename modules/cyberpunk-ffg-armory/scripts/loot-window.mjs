import { availableSources, requestLoot } from "./loot.mjs";
import { moduleId } from "./profiles.mjs";

export const lootDirectoryChanged = `${moduleId}.lootDirectoryChanged`;

export function registerLootWindow() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new Map();

  class LootWindow extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-loot"], position: { width: 440, height: "auto" },
      actions: {
        async inspect(_event, element) {
          if (this.busy) return;
          this.source = element.dataset.sourceId;
          this.items = [];
          await this.request("inspect");
        },
        async take(_event, element) {
          await this.request("take", element.dataset.itemId);
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/loot-window.hbs` } };

    constructor(actor) {
      super({ window: { title: `Добыча · ${actor.name}` } });
      this.actor = actor;
      this.items = [];
    }

    async request(action, item) {
      if (!this.source || this.busy) return;
      this.busy = true;
      this.status = "";
      const source = this.source;
      await this.render();
      try {
        const items = await requestLoot(action, { source, target: this.actor.uuid, item });
        if (this.source === source) this.items = items;
        if (action === "take") this.status = "Вещь в инвентаре.";
      } catch (error) {
        this.status = error.message;
        if (action === "take" && this.source === source) {
          try { this.items = await requestLoot("inspect", { source, target: this.actor.uuid }); }
          catch { this.items = []; }
        }
      } finally {
        this.busy = false;
        if (this.rendered) await this.render();
      }
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const sources = availableSources().map(entry => ({
        ...entry, selected: this.source === entry.id, label: entry.kind === "stash" ? "Схрон" : "Поверженный NPC",
      }));
      const selected = sources.find(entry => entry.selected);
      if (!selected && this.source) {
        this.source = null;
        this.items = [];
        this.status = "Ведущий закрыл доступ к добыче.";
      }
      return { ...context, sources, selected, items: this.items, busy: this.busy, status: this.status };
    }

    async close(options) {
      open.delete(this.actor.uuid);
      return super.close(options);
    }
  }

  Hooks.on(lootDirectoryChanged, () => {
    for (const app of open.values()) if (app.rendered) void app.render();
  });

  return async actor => {
    if (actor.type !== "character" || !actor.isOwner) return;
    let app = open.get(actor.uuid);
    if (!app) {
      app = new LootWindow(actor);
      open.set(actor.uuid, app);
    }
    await app.render({ force: true });
    app.bringToFront();
  };
}
