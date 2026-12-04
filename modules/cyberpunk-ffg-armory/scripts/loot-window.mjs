import { escapeHtml } from "./grid-editor.mjs";
import { availableSources, requestLoot } from "./loot.mjs";
import { creditsOf } from "./merchant.mjs";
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
          this.inventory = [];
          await this.request(this.trade ? "shop" : "inspect");
        },
        async take(_event, element) {
          await this.request("take", element.dataset.itemId);
        },
        async showBuy() {
          this.selling = false;
          await this.render();
        },
        async showSell() {
          this.selling = true;
          await this.render();
        },
        async buy(_event, element) {
          await this.confirmTrade("buy", element.dataset.itemId);
        },
        async sell(_event, element) {
          await this.confirmTrade("sell", element.dataset.itemId);
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/loot-window.hbs` } };

    constructor(actor, trade) {
      super({ window: { title: `${trade ? "Торговля" : "Добыча"} · ${actor.name}` } });
      this.actor = actor;
      this.trade = trade;
      this.windowKey = `${actor.uuid}:${trade}`;
      this.items = [];
      this.inventory = [];
    }

    async confirmTrade(action, id) {
      if (this.busy || !this.source) return;
      const source = this.source;
      const selling = action === "sell";
      const item = (selling ? this.inventory : this.items).find(entry => entry.id === id);
      if (!item) return;
      const title = selling ? "Продажа" : "Покупка";
      const confirm = await foundry.applications.api.DialogV2.confirm({
        window: { title: `${title} · ${item.name}` },
        content: `<p>${escapeHtml(item.name)} · ${item.price} кр.${item.backpack ? " · с содержимым" : " · 1 шт."}</p>`,
        yes: { label: selling ? "Подтвердить продажу" : "Подтвердить покупку", callback: () => true },
        no: { label: "Отмена", callback: () => false }, rejectClose: false,
      });
      if (confirm && this.source === source) await this.request(action, id, item.price);
    }

    applySnapshot(data) {
      this.items = this.trade ? data.stock : data;
      if (this.trade) this.inventory = data.inventory;
    }

    async request(action, item, price) {
      if (!this.source || this.busy) return;
      this.busy = true;
      this.status = "";
      const source = this.source;
      await this.render();
      try {
        const data = await requestLoot(action, { source, target: this.actor.uuid, item, price });
        if (this.source === source) this.applySnapshot(data);
        if (action === "take" || action === "buy") this.status = "Вещь в инвентаре.";
        if (action === "sell") this.status = `Продано за ${price} кр.`;
      } catch (error) {
        this.status = error.message;
        if (["take", "buy", "sell"].includes(action) && this.source === source) {
          try {
            const data = await requestLoot(this.trade ? "shop" : "inspect", { source, target: this.actor.uuid });
            if (this.source === source) this.applySnapshot(data);
          } catch {
            this.items = [];
            this.inventory = [];
          }
        }
      } finally {
        this.busy = false;
        if (this.rendered) await this.render();
      }
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const sources = availableSources().filter(entry => (entry.kind === "merchant") === this.trade).map(entry => ({
        ...entry, selected: this.source === entry.id,
        label: { stash: "Схрон", npc: "Поверженный NPC", merchant: "Торговец" }[entry.kind],
      }));
      const selected = sources.find(entry => entry.selected);
      if (!selected && this.source) {
        this.source = null;
        this.items = [];
        this.inventory = [];
        this.status = this.trade ? "Ведущий закрыл торговлю." : "Ведущий закрыл доступ к добыче.";
      }
      const items = this.selling ? this.inventory : this.items;
      const trade = this.trade;
      return { ...context, sources, selected, items, busy: this.busy, status: this.status, trade,
        selling: Boolean(this.selling), credits: trade ? creditsOf(this.actor) : null,
        action: trade ? (this.selling ? "sell" : "buy") : "take",
        verb: trade ? (this.selling ? "Продать" : "Купить") : "Забрать" };
    }

    async close(options) {
      open.delete(this.windowKey);
      return super.close(options);
    }
  }

  Hooks.on(lootDirectoryChanged, () => {
    for (const app of open.values()) if (app.rendered) void app.render();
  });

  return async (actor, trade = false) => {
    if (actor.type !== "character" || !actor.isOwner) return;
    const key = `${actor.uuid}:${trade}`;
    let app = open.get(key);
    if (!app) {
      app = new LootWindow(actor, trade);
      open.set(key, app);
    }
    await app.render({ force: true });
    app.bringToFront();
  };
}
