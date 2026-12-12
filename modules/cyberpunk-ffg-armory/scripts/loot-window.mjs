import { escapeHtml, promptForm } from "./grid-editor.mjs";
import { availableSources, lootAuthorityAvailable, requestLoot, visibleLootSources } from "./loot.mjs";
import { physical, physicalItem } from "./inventory.mjs";
import { creditsOf } from "./merchant.mjs";
import { moduleId } from "./profiles.mjs";
import { storageConfiguration, storageSurfaceId } from "./storage.mjs";
import { cellAt, displayTrack, footprint, maskStyle } from "./grid.mjs";
import { tokenLootApplication } from "./token-loot.mjs";
import { merchantApplication } from "./merchant-window.mjs";
import { scopeMatches, storageItemsChanged, watchStorageDocuments } from "./storage-updates.mjs";
import { saveStorageView } from "./storage-view.mjs";

export const lootDirectoryChanged = `${moduleId}.lootDirectoryChanged`;
export { storageItemsChanged };

export function configureStorage(document) {
  const actor = document?.documentName === "Token" ? document.actor : document;
  const token = document?.documentName === "Token" ? document : actor?.token;
  if (!game.user.isGM || !actor?.isOwner) return;
  const current = availableSources().find(entry => token ? entry.tokenUuid === token.uuid : !entry.tokenUuid && entry.uuid === actor.uuid);
  const config = storageConfiguration(actor.getFlag(moduleId, "storage"));
  const option = (value, label, selected) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`;
  const number = (name, label, min, max) => `<label>${label}<input type="number" name="${name}" min="${min}" max="${max}" value="${config[name]}" required></label>`;
  const range = token ? `<label>Дистанция<select name="rangeMode">${option("unlimited", "Вся сцена", config.rangeMode)}
    ${option("adjacent", "Рядом", config.rangeMode)}${option("custom", "В клетках", config.rangeMode)}</select></label>
    ${number("range", "Дальность", 1, 32)}` : "";
  return promptForm(`Хранилище · ${token?.name ?? actor.name}`, `<fieldset class="cp-grid-editor">
    <label>Доступ<select name="kind">${option("", "Закрыть публикацию", current?.kind)}
      ${option("stash", "Схрон", current?.kind ?? "stash")}${option("npc", "Добыча NPC", current?.kind)}
      ${option("merchant", "Торговец", current?.kind)}</select></label>
    ${number("w", "Ширина", 1, 32)}${number("h", "Высота", 1, 32)}
    <label><input type="checkbox" name="locked" ${config.locked ? "checked" : ""}> Запереть</label>${range}
    ${number("buyPercent", "Цена покупки, %", 0, 300)}${number("sellPercent", "Цена продажи, %", 0, 300)}
  </fieldset>`, "Сохранить", values => requestLoot("manage", {
    source: token?.uuid ?? actor.uuid, kind: values.get("kind") || null,
    config: { ...Object.fromEntries(["w", "h", "range", "buyPercent", "sellPercent"]
      .filter(field => values.has(field)).map(field => [field, Number(values.get(field))])),
    locked: values.has("locked"), rangeMode: values.get("rangeMode") ?? "unlimited" },
  }));
}

export function registerLootWindow() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const lootTemplates = foundry.applications.handlebars.loadTemplates({
    cpArmoryBoard: `modules/${moduleId}/templates/inventory-board.hbs`,
    cpArmorySurfaces: `modules/${moduleId}/templates/inventory-surfaces.hbs`,
    cpArmorySprite: `modules/${moduleId}/templates/weapon-sprite.hbs`,
  });
  const open = new Map();
  const checking = new Map();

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
        async refresh() {
          await this.request(this.trade ? "shop" : "inspect");
        },
        async put() {
          const items = Array.from(this.actor.items).filter(physicalItem);
          if (!items.length) return;
          await promptForm("Положить в хранилище", `<label>Предмет<select name="item">
            ${items.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")}</select></label>`,
          "Положить", values => this.request("put", values.get("item")));
        },
        async arrange(_event, element) {
          const item = this.items.find(entry => entry.id === element.dataset.itemId);
          if (!item) return;
          const position = item.placement?.surface === storageSurfaceId ? item.placement : { x: 0, y: 0, rotated: false };
          await promptForm(`Размещение · ${item.name}`, `<fieldset class="cp-grid-editor">
            <label>Столбец<input type="number" name="x" min="1" max="32" value="${position.x + 1}" required></label>
            <label>Строка<input type="number" name="y" min="1" max="32" value="${position.y + 1}" required></label>
            <label><input type="checkbox" name="rotated" ${position.rotated ? "checked" : ""}> Повернуть</label></fieldset>`,
          "Переместить", values => this.request("arrange", item.id, { destination: { surface: storageSurfaceId,
            x: Number(values.get("x")) - 1, y: Number(values.get("y")) - 1, rotated: values.has("rotated") } }));
        },
        async pack() {
          await this.request("pack");
        },
        async split(_event, element) {
          const item = this.items.find(entry => entry.id === element.dataset.itemId);
          if (!item?.stack || item.stack.quantity < 2) return;
          await promptForm(`Отделить от стопки · ${item.name}`, `<fieldset class="cp-grid-editor">
            <label>Количество<input type="number" name="amount" min="1" max="${item.stack.quantity - 1}" value="1" required></label>
            <label>Столбец<input type="number" name="x" min="1" max="32" value="1" required></label>
            <label>Строка<input type="number" name="y" min="1" max="32" value="1" required></label>
          </fieldset>`, "Отделить", values => this.request("split", item.id, { amount: Number(values.get("amount")),
            expected: item.stack.quantity, destination: { surface: storageSurfaceId, rotated: false,
              x: Number(values.get("x")) - 1, y: Number(values.get("y")) - 1 } }));
        },
        async preview(_event, element) {
          const item = (this.selling ? this.inventory : this.items).find(entry => entry.id === element.dataset.itemId);
          if (!item) return;
          await foundry.applications.api.DialogV2.prompt({
            window: { title: item.name },
            content: `<p>${escapeHtml(item.type)} · ${item.w}×${item.h}${item.quantity ? ` · ${item.quantity} шт.` : ""}</p>
            ${this.trade ? `<p>${item.price} кр./шт.${item.contentsCount ? " · Сначала освободи контейнер" : ""}</p>` : ""}`,
            ok: { label: "Закрыть" }, rejectClose: false,
          });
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

    constructor(actor, trade, { key = `${actor.uuid}:${trade}`, title = `${trade ? "Торговля" : "Добыча"} · ${actor.name}` } = {}) {
      super({ window: { title } });
      this.actor = actor;
      this.trade = trade;
      this.windowKey = key;
      this.items = [];
      this.inventory = [];
    }

    async confirmTrade(action, id) {
      if (this.busy || !this.source) return;
      const source = this.source;
      const selling = action === "sell";
      const item = (selling ? this.inventory : this.items).find(entry => entry.id === id);
      if (!item || item.contentsCount) return;
      const title = selling ? "Продажа" : "Покупка";
      const confirm = await foundry.applications.api.DialogV2.confirm({
        window: { title: `${title} · ${item.name}` },
        content: `<p>${escapeHtml(item.name)} · ${item.price} кр. · 1 шт.${selling && item.equipped ? " · экипирован" : ""}</p>`,
        yes: { label: selling ? "Подтвердить продажу" : "Подтвердить покупку", callback: () => true },
        no: { label: "Отмена", callback: () => false }, rejectClose: false,
      });
      if (confirm && this.source === source) await this.request(action, id, { price: item.price, confirmedEquipped: item.equipped });
    }

    applySnapshot(data) {
      if (this.status === this.syncError) this.status = "";
      this.syncError = null;
      this.items = this.trade ? data.stock : data;
      if (this.trade) this.inventory = data.inventory;
      this.snapshotSource = this.source;
    }

    async request(action, item, fields = {}) {
      if (!this.source || this.busy) return;
      this.busy = true;
      this.requestEpoch = (this.requestEpoch ?? 0) + 1;
      this.status = "";
      const source = this.source;
      await this.render();
      try {
        const data = await requestLoot(action, { ...fields, source, target: this.actor.uuid, item });
        if (this.source === source) this.applySnapshot(data);
        if (action === "take" || action === "buy") this.status = "Вещь в инвентаре.";
        if (action === "sell") this.status = `Продано за ${fields.price} кр.`;
        if (action === "cart" && this.source === source) {
          this.cartCommitted?.(source);
          this.status = "Сделка проведена.";
        }
      } catch (error) {
        this.status = error.message;
        if (this.fixedSource && action === "inspect") this.items = [];
        if (["take", "buy", "sell", "cart"].includes(action) && this.source === source
          && (!this.trade || lootAuthorityAvailable())) {
          try {
            const data = await requestLoot(this.trade ? "shop" : "inspect", { source, target: this.actor.uuid });
            if (this.source === source) this.applySnapshot(data);
          } catch {
            if (!this.trade || lootAuthorityAvailable()) {
              this.items = [];
              this.inventory = [];
              this.snapshotSource = null;
            }
          }
        }
      } finally {
        this.busy = false;
        if (this.rendered) {
          await this.render();
          if (this.syncQueued) this.invalidate();
        }
      }
    }

    invalidate() {
      if (!this.rendered) return;
      this.syncQueued = true;
      if (this.busy || this.syncing || this.activeDrag || this.syncTimer !== undefined) return;
      this.syncTimer = setTimeout(() => {
        this.syncTimer = undefined;
        void this.synchronize().catch(error => console.warn("Cyberpunk FFG Armory | Storage refresh failed", error));
      }, 45);
    }

    async synchronize() {
      if (!this.rendered || this.busy || this.syncing || this.activeDrag) return;
      this.syncQueued = false;
      this.syncing = true;
      const source = this.source;
      const epoch = this.requestEpoch;
      const current = () => this.rendered && this.source === source && this.requestEpoch === epoch && !this.busy;
      try {
        if (!source || !this.actor.isOwner || !visibleLootSources(this.actor).some(entry => entry.id === source)) {
          this.items = [];
          this.inventory = [];
          this.snapshotSource = null;
        } else if (!this.trade || lootAuthorityAvailable()) {
          const data = await requestLoot(this.trade ? "shop" : "inspect", { source, target: this.actor.uuid });
          if (!current()) return;
          if (this.activeDrag) { this.syncQueued = true; return; }
          this.applySnapshot(data);
        }
        if (current()) await this.render();
      } catch (error) {
        if (!current()) return;
        if (!this.trade || lootAuthorityAvailable()) {
          this.items = [];
          this.inventory = [];
          this.snapshotSource = null;
        }
        this.status = error.message;
        this.syncError = error.message;
        await this.render();
      } finally {
        this.syncing = false;
        if (this.syncQueued) this.invalidate();
      }
    }

    _onRender(context, options) {
      super._onRender(context, options);
      const grid = this.element.querySelector("[data-storage-grid]");
      if (!grid) return;
      grid.addEventListener("pointerdown", event => {
        const tile = event.target.closest("[data-storage-item]");
        const item = tile && this.items.find(entry => entry.id === tile.dataset.storageItem);
        const source = this.source;
        if (!item || event.button !== 0 || this.busy) return;
        const start = { x: event.clientX, y: event.clientY };
        const rect = tile.getBoundingClientRect();
        const grab = { x: (start.x - rect.left) / rect.width, y: (start.y - rect.top) / rect.height };
        const end = pointer => {
          tile.removeEventListener("pointerup", end);
          if (source !== this.source || Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < 5) return;
          const point = { x: pointer.clientX, y: pointer.clientY };
          const zone = document.elementFromPoint(point.x, point.y);
          const receiver = zone?.closest('[data-inventory-drop="grid"]');
          const own = receiver?.closest("[data-inventory-actor]")?.dataset.inventoryActor === this.actor.uuid;
          if (zone?.closest("[data-storage-grid]") !== grid && !own) return;
          const other = zone?.closest("[data-storage-item]")?.dataset.storageItem;
          const stack = this.items.find(e => e.id === other)?.stack;
          if (!own && other !== item.id && stack?.key && stack.key === item.stack?.key) {
            void this.request("merge", item.id, { other, expected: item.stack.quantity, expectedOther: stack.quantity });
            return;
          }
          const target = own ? receiver : grid;
          const dims = getComputedStyle(target);
          const size = { w: Number(dims.getPropertyValue("--grid-w")), h: Number(dims.getPropertyValue("--grid-h")) };
          const rotated = Boolean(item.placement.rotated);
          const cell = cellAt(target.getBoundingClientRect(), size, point, grab, footprint(item, rotated));
          void this.request(own ? "take" : "arrange", item.id, {
            destination: { surface: own ? receiver.dataset.surface : storageSurfaceId, ...cell, rotated },
          });
        };
        tile.setPointerCapture(event.pointerId);
        tile.addEventListener("pointerup", end, { once: true });
        tile.addEventListener("lostpointercapture", () => tile.removeEventListener("pointerup", end), { once: true });
      });
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const sources = visibleLootSources(this.actor).filter(entry => this.actor.isOwner && (entry.kind === "merchant") === this.trade).map(entry => ({
        w: 10, h: 10, ...entry, selected: this.source === entry.id,
        label: { stash: "Схрон", npc: "Поверженный NPC", merchant: "Торговец", ground: "Общее хранилище сцены" }[entry.kind],
      }));
      const selected = sources.find(entry => entry.selected);
      if (!selected && this.source) {
        this.source = null;
        this.items = [];
        this.inventory = [];
        this.snapshotSource = null;
        this.status = this.trade ? "Ведущий закрыл торговлю." : "Ведущий закрыл доступ к добыче.";
      }
      const items = (this.selling ? this.inventory : this.items).map(item =>
        ({ ...item, canSplit: item.stack?.quantity > 1 }));
      const trade = this.trade;
      const canPlace = ["stash", "ground"].includes(selected?.kind);
      const tiles = canPlace ? this.items.filter(item => item.placement?.surface === storageSurfaceId)
        .map(item => {
          const box = { ...item.placement, ...footprint(item, item.placement.rotated) };
          return { ...item, style: `${displayTrack(box)};${maskStyle(box)}` };
        }) : [];
      return { ...context, sources, selected, items, tiles, busy: this.busy, status: this.status, trade, canPlace,
        actorUuid: this.actor.uuid, canPack: canPlace && game.user.isGM,
        selling: Boolean(this.selling), credits: trade ? creditsOf(this.actor) : null,
        action: trade ? (this.selling ? "sell" : "buy") : "take",
        verb: trade ? (this.selling ? "Продать" : "Купить") : "Забрать" };
    }

    async render(options) {
      const restore = saveStorageView(this.element);
      const result = await super.render(options);
      restore(this.element);
      return result;
    }

    async close(options) {
      this.requestEpoch = (this.requestEpoch ?? 0) + 1;
      clearTimeout(this.syncTimer);
      this.syncTimer = undefined;
      open.delete(this.windowKey);
      return super.close(options);
    }
  }

  const TokenLoot = tokenLootApplication(LootWindow);
  const Merchant = merchantApplication(LootWindow);
  Hooks.on(lootDirectoryChanged, () => {
    for (const app of open.values()) if (app.rendered) app.invalidate();
  });
  Hooks.on(storageItemsChanged, id => {
    for (const app of open.values()) if (app.source === id) app.invalidate();
  });
  Hooks.on("userConnected", user => {
    if (!user.isGM) return;
    for (const app of open.values()) if (app.trade) app.invalidate();
  });
  watchStorageDocuments(scope => {
    for (const app of open.values()) if (scopeMatches(scope, app.actor)) app.invalidate();
  });
  Hooks.on("canvasReady", () => Hooks.callAll(lootDirectoryChanged));
  Hooks.on("updateToken", (_token, changes) => {
    if ("hidden" in changes) Hooks.callAll(lootDirectoryChanged);
  });

  return async (actor, trade = false, source = null, { verifyAccess = false } = {}) => {
    if (actor?.type !== "character" || !actor.isOwner) return;
    const direct = verifyAccess && !trade;
    const key = direct ? `${actor.uuid}:loot:${source}` : `${actor.uuid}:${trade}`;
    let data;
    let entry;
    if (verifyAccess) {
      if (checking.get(key)?.source === source) return;
      const attempt = { source };
      checking.set(key, attempt);
      try {
        data = await requestLoot(trade ? "shop" : "inspect", { source, target: actor.uuid });
        if (checking.get(key) !== attempt) return;
        entry = visibleLootSources(actor).find(entry => entry.id === source);
        if (!actor.isOwner || !entry) {
          throw new Error("Источник больше недоступен.");
        }
      } catch (error) {
        if (checking.get(key) === attempt) throw error;
        return;
      } finally {
        if (checking.get(key) === attempt) checking.delete(key);
      }
    }
    let app = open.get(key);
    if (!app) {
      if (direct || trade) await lootTemplates;
      app = direct ? new TokenLoot(actor, entry, key) : trade ? new Merchant(actor) : new LootWindow(actor, trade);
      open.set(key, app);
    }
    if (verifyAccess && !app.busy) {
      app.requestEpoch = (app.requestEpoch ?? 0) + 1;
      app.source = source;
      app.status = "";
      app.applySnapshot(data);
    }
    await app.render({ force: true });
    app.bringToFront();
    if (source && !verifyAccess && !app.busy) {
      app.source = source;
      app.items = [];
      app.inventory = [];
      app.snapshotSource = null;
      await app.request(trade ? "shop" : "inspect");
    }
  };
}
