import { escapeHtml } from "./grid-editor.mjs";
import { fitEquipmentSprites } from "./inventory-art.mjs";
import { inventoryBoardView } from "./inventory-board.mjs";
import { bindInventoryPopovers } from "./inventory-popovers.mjs";
import { lootAuthorityAvailable } from "./loot.mjs";
import { moduleId } from "./profiles.mjs";
import { mountSprites } from "./sprite-renderer.mjs";
import { lootLayout } from "./token-loot.mjs";
import { acceptCartChanges, cartTotals, lineKey, reconcileCart, tradeSides } from "./trade-cart.mjs";
import { cartUnits, creditsLabel, tradeTileView, unitPriceLabel } from "./trade-display.mjs";

const sides = { buy: "Купить", sell: "Продать" };
const labels = { gear: "Снаряжение", weapon: "Оружие", armour: "Броня", itemattachment: "Обвесы", attachment: "Обвесы",
  ammo: "Боеприпасы", container: "Контейнеры" };

export function dropAmount(available, full) {
  return available < 1 ? 0 : full || available === 1 ? available : null;
}

function bindTradeDrag(root, app) {
  root.addEventListener("pointerdown", event => {
    const tile = event.target.closest("[data-trade-drag]");
    if (!tile || event.button !== 0 || !app.canTrade()) return;
    const { tradeSide: side, tradeItem: id } = tile.dataset;
    if (!app.eligible(side, id)) return;
    const source = app.source;
    const start = { x: event.clientX, y: event.clientY };
    const document = tile.ownerDocument;
    const hover = root.querySelector(`[data-trade-drop="${side}"]`);
    let moving = false;
    const point = pointer => document.elementFromPoint(pointer.clientX, pointer.clientY);
    const inside = pointer => hover.contains(point(pointer));
    function move(pointer) {
      if (!moving && Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < 5) return;
      moving = true;
      tile.classList.add("cp-drag-source");
      hover.classList.toggle("cp-cart-target", inside(pointer));
    }
    function stop() {
      tile.classList.remove("cp-drag-source");
      hover.classList.remove("cp-cart-target");
      tile.removeEventListener("pointermove", move);
      tile.removeEventListener("pointerup", end);
      tile.removeEventListener("lostpointercapture", stop);
      app.activeDrag = false;
      if (app.syncQueued) app.invalidate();
    }
    function end(pointer) {
      if (moving) {
        const ignoreClick = click => click.stopImmediatePropagation();
        tile.addEventListener("click", ignoreClick, { capture: true, once: true });
        setTimeout(() => tile.removeEventListener("click", ignoreClick, true), 0);
        if (source === app.source && inside(pointer)) void app.stage(side, id, pointer.shiftKey || event.shiftKey);
      }
      stop();
    }
    tile.setPointerCapture(event.pointerId);
    app.activeDrag = true;
    tile.addEventListener("pointermove", move);
    tile.addEventListener("pointerup", end);
    tile.addEventListener("lostpointercapture", stop);
  });
}

export function merchantApplication(LootWindow) {
  return class Merchant extends LootWindow {
    static DEFAULT_OPTIONS = { classes: ["cyberpunk-ffg-merchant"], position: { width: 1500, height: 800 },
      window: { resizable: true }, actions: {
        inspectOffer(_event, element) { return this.inspectOffer(element.closest("[data-trade-item]")); },
        removeLine(_event, element) {
          const { tradeItem, tradeSide } = element.closest("[data-trade-item]").dataset;
          this.cart.delete(lineKey(tradeSide, tradeItem));
          this.cartRevision++;
          this.status = "";
          return this.render();
        },
        async chooseMerchant() {
          if (this.busy) return;
          this.source = null;
          this.snapshotSource = null;
          this.status = "";
          return this.render();
        },
        commitCart(_event, element) { return this.commitCart(Number(element.dataset.tradeRevision)); },
        acceptChanges(_event, element) { return this.acceptChanges(Number(element.dataset.tradeRevision)); },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/merchant-window.hbs` } };

    constructor(actor) {
      super(actor, true);
      this.carts = new Map();
      this.stockPositions = new Map();
      this.cartRevision = 0;
      this.filters = { buy: "", sell: "" };
    }

    get cart() {
      if (!this.carts.has(this.source)) this.carts.set(this.source, new Map());
      return this.carts.get(this.source);
    }

    canTrade() { return this.source && this.snapshotSource === this.source && this.actor.isOwner && !this.busy; }
    offers(side) { return side === "buy" ? this.items : this.inventory; }
    offer(side, id) { return this.offers(side).find(entry => entry.id === id); }
    matches(side, item) { return !this.filters[side] || this.filters[side] === item?.category; }
    eligible(side, id) {
      const item = this.offer(side, id);
      return item && !item.contentsCount && this.matches(side, item);
    }

    async stage(side, id, full = false) {
      if (!this.canTrade() || !this.eligible(side, id)) return;
      const item = this.offer(side, id);
      const key = lineKey(side, id);
      const source = this.source;
      const old = this.cart.get(key);
      if (old?.review) {
        this.status = "Проверь новые условия для этой строки.";
        return this.render();
      }
      const available = item.quantity - (old?.amount ?? 0);
      const amount = dropAmount(available, full);
      if (amount === 0) {
        this.status = "Весь доступный остаток уже в корзине.";
        return this.render();
      }
      const add = async count => {
        const latest = this.offer(side, id);
        if (this.source !== source || !this.canTrade() || this.cart.get(key) !== old || latest?.price !== item.price
          || latest?.quantity !== item.quantity || latest?.contentsCount || latest?.equipped !== item.equipped) {
          throw new Error("Предложение изменилось. Открой количество заново.");
        }
        if (!Number.isSafeInteger(count) || count < 1 || count > available) throw new Error(`Укажи от 1 до ${available}.`);
        if (!old && this.cart.size >= 80) throw new Error("В одном предложении может быть до 80 строк.");
        this.cart.set(key, { ...item, item: id, side, expected: item.quantity, amount: (old?.amount ?? 0) + count });
        this.cartRevision++;
        this.status = "";
        await this.render();
      };
      if (amount !== null) {
        try { return await add(amount); }
        catch (error) { ui.notifications.warn(error.message); return; }
      }
      const dialog = new foundry.applications.api.DialogV2({
        window: { title: "Указать количество" }, form: { closeOnSubmit: false },
        content: `<p>${escapeHtml(item.name)} · Доступно: ${available}</p>
          <label>Количество <input name="amount" type="number" min="1" max="${available}" step="1" value="1" required autofocus></label>
          <p data-trade-amount-error role="alert" hidden></p>`,
        buttons: [{ action: "add", label: "Добавить", default: true, callback: async (_event, button, app) => {
          const input = button.form.elements.amount;
          if (!input.reportValidity()) return;
          try {
            await add(input.valueAsNumber);
            await app.close();
          } catch (error) {
            const message = button.form.querySelector("[data-trade-amount-error]");
            message.textContent = error.message;
            message.hidden = false;
            input.focus();
          }
        } }, { action: "cancel", label: "Отмена", callback: (_event, _button, app) => app.close() }],
      });
      return dialog.render({ force: true });
    }

    async commitCart(revision) {
      if (!this.canTrade() || !lootAuthorityAvailable() || !this.cart.size || revision !== this.cartRevision) return;
      const source = this.source;
      const selected = [...this.cart.values()];
      if (selected.some(line => line.review)) return;
      const equipped = selected.filter(line => line.side === "sell" && line.equipped);
      if (equipped.length && !await foundry.applications.api.DialogV2.confirm({
        window: { title: "Продажа экипировки" },
        content: `<ul>${equipped.map(line => `<li>${escapeHtml(line.name)}</li>`).join("")}</ul>`,
        yes: { label: "Подтвердить", callback: () => true }, no: { label: "Отмена", callback: () => false }, rejectClose: false,
      })) return;
      if (this.source !== source || !this.canTrade() || !lootAuthorityAvailable() || revision !== this.cartRevision) return;
      if (selected.length !== this.cart.size || selected.some(line => this.cart.get(lineKey(line.side, line.item)) !== line)) return;
      const lines = selected.map(({ side, item, amount, price, expected, equipped }) => ({
        side, item, amount, price, expected, confirmedEquipped: side === "sell" && equipped,
      }));
      await this.request("cart", undefined, { lines });
    }

    async acceptChanges(revision) {
      if (!this.canTrade() || this.cartRevision !== revision) return;
      acceptCartChanges(this.cart);
      this.cartRevision++;
      this.status = "Новые условия приняты. Проверь сумму перед подтверждением.";
      await this.render();
    }

    cartCommitted(source) {
      this.carts.delete(source);
      this.cartRevision++;
      this.cartNotice = null;
    }

    applySnapshot(data) {
      super.applySnapshot(data);
      this.portrait = data.portrait;
      const { removed, changed } = reconcileCart(this.cart, data);
      if (changed) this.cartRevision++;
      if (removed.length) this.cartNotice = { source: this.source, names: removed };
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const draft = [...this.cart.values()];
      const { selected } = context;
      let totals, totalError;
      try { totals = cartTotals(draft); } catch (error) { totalError = error.message; }
      const stock = selected && lootLayout(this.items, selected.w, selected.h, { compact: true, minWidth: 8,
        prior: this.stockPositions.get(this.source) });
      if (stock) {
        this.stockPositions.set(this.source, new Map(stock.tiles.map(tile => [tile.id, tile.box])));
        stock.tiles = stock.tiles.filter(item => this.matches("buy", item)).map(tile => tradeTileView(tile, "buy"));
      }
      const cartGroups = tradeSides.map(side => {
        const tiles = draft.filter(line => line.side === side).map(line => ({ ...line, quantity: line.amount,
          placement: line.placement?.rotated ? { rotated: true } : null }));
        const layout = lootLayout(tiles, 10, 3, { compact: true });
        return { ...layout, tiles: layout.tiles.map(tile => tradeTileView(tile, side)), h: Math.max(3, layout.h),
          units: cartUnits(tiles), subtotal: creditsLabel(totals?.[side]), side, label: sides[side],
          offerCategories: Object.entries(labels).flatMap(([value, name]) => this.offers(side).some(item => item.category === value)
            || value === this.filters[side] ? [{ value, name, chosen: value === this.filters[side] }] : []) };
      });
      const reviews = draft.filter(line => line.review);
      const needsGM = !lootAuthorityAvailable();
      return { ...context, ...(this.actor.isOwner ? inventoryBoardView(this.actor, { acceptDrops: false }) : {}), selected, stock,
        portrait: this.portrait, cartGroups, totalError, player: this.actor.name,
        balance: creditsLabel(context.credits),
        checkout: totals && { buy: creditsLabel(totals.buy), sell: creditsLabel(totals.sell),
          net: creditsLabel(Math.abs(totals.net)), label: totals.net < 0 ? "Ты получишь" : "Ты платишь" },
        reviews, cartRevision: this.cartRevision, canAccept: Boolean(this.canTrade() && reviews.length),
        removed: this.cartNotice && this.cartNotice.source === this.source ? this.cartNotice.names.join(", ") : null,
        needsGM, hasDraft: draft.length > 0,
        canConfirm: Boolean(!needsGM && this.canTrade() && draft.length && !reviews.length && !totalError),
      };
    }

    inspectOffer(tile) {
      const { tradeItem: id, tradeSide: side, tradeCart } = tile.dataset;
      const item = tradeCart ? this.cart.get(lineKey(side, id)) : this.offer(side, id);
      if (!item) return tile.querySelector("[data-cp-inspect]")?.click();
      const { name, w, h, price, quantity, equipped, contentsCount, type } = item;
      return foundry.applications.api.DialogV2.prompt({
        window: { title: name }, rejectClose: false,
        content: `<p>${escapeHtml(labels[item.category] ?? type)} · ${w}×${h} · ${quantity} шт.</p>
          <p>${price} кр./шт.${equipped ? " · экипирован" : ""}${contentsCount ? " · Сначала освободи контейнер" : ""}</p>`,
        ok: { label: "Закрыть" },
      });
    }

    cleanup() {
      this.cleanInspect?.();
      if (game.tooltip.element && this.tooltipRoot?.contains(game.tooltip.element)) game.tooltip.deactivate();
      if (this.menus?.includes(ui.context)) void ui.context.close({ animate: false });
    }

    _onRender(context, options) {
      super._onRender(context, options);
      this.cleanup();
      const root = this.element.querySelector(".cp-merchant");
      const recipient = root.querySelector("[data-cp-merchant-player]");
      if (!recipient) return;
      this.tooltipRoot = root;
      root.addEventListener("focusin", ({ target }) => {
        if (target.matches("[data-tooltip-text]:focus-visible")) game.tooltip.activate(target);
      });
      root.addEventListener("focusout", ({ target }) => {
        if (game.tooltip.element === target && !target.matches(":hover")) game.tooltip.deactivate();
      });
      for (const tile of recipient.querySelectorAll("[data-cp-item-card]")) {
        const id = tile.dataset.cpItemCard;
        const item = this.offer("sell", id);
        const inspect = tile.querySelector("[data-cp-inspect]");
        const name = this.actor.items.get(id)?.name;
        if (inspect && name) {
          const price = item ? unitPriceLabel(item.price, "sell") : "";
          inspect.dataset.tooltipText = price ? `${name} · ${price}` : name;
          if (price) inspect.setAttribute("aria-description", [inspect.getAttribute("aria-description"), price].filter(Boolean).join(" · "));
        }
        if (!item) continue;
        tile.dataset.tradeItem = item.id;
        tile.dataset.tradeSide = "sell";
        tile.toggleAttribute("data-trade-drag", Boolean(this.eligible("sell", item.id)));
        tile.toggleAttribute("data-trade-filtered", !this.matches("sell", item));
      }
      const ContextMenu = foundry.applications.ux.ContextMenu.implementation;
      const entries = [
        { label: "Добавить в корзину", icon: "fa-solid fa-plus", visible: tile => !tile.dataset.tradeCart && this.canTrade()
          && this.eligible(tile.dataset.tradeSide, tile.dataset.tradeItem), onClick: (event, tile) =>
          this.stage(tile.dataset.tradeSide, tile.dataset.tradeItem, event.shiftKey) },
        { label: "Осмотреть", icon: "fa-solid fa-eye", onClick: (_event, tile) => this.inspectOffer(tile) },
      ];
      this.menus = [root, recipient].map(container => new ContextMenu(container, "[data-trade-item]", entries.map(entry => ({ ...entry })),
        { fixed: true, jQuery: false }));
      this.cleanInspect = bindInventoryPopovers(recipient, { actor: this.actor, canEdit: () => false, compact: true });
      bindTradeDrag(root, this);
      mountSprites(root);
      fitEquipmentSprites(root);
      root.addEventListener("change", event => {
        const side = event.target.dataset.tradeFilter;
        if (side) {
          this.filters[side] = event.target.value;
          void this.render();
        }
      });
    }

    async close(options) {
      this.cleanup();
      return super.close(options);
    }
  };
}
