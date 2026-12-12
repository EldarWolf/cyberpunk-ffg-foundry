import { canPlace, displayTrack, footprint, maskStyle } from "./grid.mjs";
import { inventoryBoardView } from "./inventory-board.mjs";
import { fitEquipmentSprites } from "./inventory-art.mjs";
import { gridDrop, showDrop } from "./inventory-move.mjs";
import { bindInventoryPopovers } from "./inventory-popovers.mjs";
import { snapshot } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { mountSprites } from "./sprite-renderer.mjs";
import { storageSurfaceId } from "./storage.mjs";

// Keep real places fixed. The remaining items get display coordinates below the real store.
export function lootLayout(items, w, h, { compact = false, minWidth = w, prior } = {}) {
  const stored = [];
  const overflow = [];
  let width = Math.max(w, minWidth);
  for (const item of items) {
    const rotated = Boolean(item.placement?.rotated);
    const box = { ...footprint(item, rotated), x: item.placement?.x, y: item.placement?.y, rotated };
    const tile = { item, box };
    if (item.placement?.surface === storageSurfaceId && canPlace({ w, h }, stored.map(entry => entry.box), box)) stored.push(tile);
    else overflow.push(tile);
    width = Math.max(width, box.w);
  }
  const stable = [];
  const newTiles = overflow.filter(({ item, box }) => {
    const previous = prior?.get(item.id);
    if (!previous || previous.y < (compact ? 0 : h)) return true;
    const candidate = { ...box, x: previous.x, y: previous.y };
    if (!canPlace({ w: width, h: Number.MAX_SAFE_INTEGER }, [...stored, ...stable].map(entry => entry.box), candidate)) return true;
    stable.push({ item, box: candidate, appended: true });
    return false;
  });
  const firstOverflow = Math.max(compact ? 0 : h, ...[...stored, ...stable].map(({ box }) => box.y + box.h));
  let x = 0, y = firstOverflow, rowHeight = 0;
  for (const entry of newTiles) {
    const { box } = entry;
    if (x + box.w > width) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    box.x = x;
    box.y = y;
    entry.appended = true;
    x += box.w;
    rowHeight = Math.max(rowHeight, box.h);
  }
  const tiles = [...stored, ...stable, ...newTiles].map(({ item, box, appended }) => ({
    ...item, box, rotated: box.rotated, masked: Boolean(box.mask), overflow: Boolean(appended),
    style: `${displayTrack(box)};${maskStyle(box)}`,
  }));
  return { tiles, w: width, h: Math.max(1, y + rowHeight) };
}

function bindTakeDrag(app, sourceGrid, recipient) {
  const document = sourceGrid.ownerDocument;
  let clear = () => {};
  const state = snapshot(app.actor);
  sourceGrid.addEventListener("pointerdown", event => {
    const tile = event.target.closest("[data-storage-item]");
    const item = tile && app.items.find(entry => entry.id === tile.dataset.storageItem);
    if (!item || event.button !== 0 || app.busy || !app.actor.isOwner) return;
    const start = { x: event.clientX, y: event.clientY };
    const rect = tile.getBoundingClientRect();
    const grab = { x: (start.x - rect.left) / rect.width, y: (start.y - rect.top) / rect.height };
    const rotated = Boolean(item.placement?.rotated);
    let moving = false;
    function destination(pointer) {
      const { clientX: x, clientY: y } = pointer;
      const zone = document.elementFromPoint(x, y)?.closest("[data-inventory-drop]");
      if (!zone || !recipient.contains(zone)) return null;
      if (zone.dataset.inventoryDrop === "slot") return { zone, spot: { slot: zone.dataset.slot } };
      const surface = state.bySurface.get(zone.dataset.surface);
      if (!surface) return null;
      const { kind: _kind, ...spot } = gridDrop(zone, surface, { x, y }, item, rotated, grab);
      const error = canPlace(surface, surface.occupants, { ...spot, ...footprint(item, rotated) })
        ? null : "В выбранных клетках нет места.";
      return { zone, spot, error };
    }
    function move(pointer) {
      if (Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < 5 && !moving) return;
      moving = true;
      tile.classList.add("cp-drag-source");
      clear();
      const drop = destination(pointer);
      if (drop) clear = showDrop(drop.zone, drop.spot.slot ? { kind: "slot", ...drop.spot }
        : { kind: "grid", ...drop.spot }, item, drop.error, drop.spot.slot ? "Проверка слота при переносе" : null);
    }
    function end(pointer) {
      if (moving) {
        const preventClick = click => click.stopImmediatePropagation();
        tile.addEventListener("click", preventClick, { capture: true, once: true });
        setTimeout(() => tile.removeEventListener("click", preventClick, true), 0);
        const drop = destination(pointer);
        if (drop) void app.request("take", item.id, { destination: drop.spot });
      }
      clean();
    }
    function clean() {
      clear();
      tile.classList.remove("cp-drag-source");
      tile.removeEventListener("pointermove", move);
      tile.removeEventListener("pointerup", end);
      tile.removeEventListener("lostpointercapture", clean);
      app.activeDrag = false;
      if (app.syncQueued) app.invalidate();
    }
    tile.setPointerCapture(event.pointerId);
    app.activeDrag = true;
    tile.addEventListener("pointermove", move);
    tile.addEventListener("pointerup", end);
    tile.addEventListener("lostpointercapture", clean);
  });
  return () => clear();
}

export function tokenLootApplication(LootWindow) {
  return class TokenLoot extends LootWindow {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-loot", "cyberpunk-ffg-token-loot"],
      position: { width: 1240, height: 760 },
      window: { resizable: true },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/token-loot.hbs` } };

    constructor(actor, source, key) {
      super(actor, false, { key, title: `Добыча · ${source.name}` });
      this.source = source.id;
      this.fixedSource = source.id;
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const selected = context.selected;
      return { ...context,
        ...(this.actor.isOwner ? inventoryBoardView(this.actor, { acceptDrops: Boolean(selected && this.snapshotSource === this.source && !this.busy) }) : {}),
        loot: selected ? lootLayout(this.items, selected.w, selected.h, { minWidth: 8 }) : null,
        recipient: this.actor.name,
      };
    }

    async _onRender(context, options) {
      super._onRender(context, options);
      this.cleanDrag?.();
      this.cleanInspect?.();
      const sourceGrid = this.element.querySelector("[data-cp-token-loot-grid]");
      const recipient = this.element.querySelector("[data-cp-loot-recipient]");
      if (recipient) this.cleanInspect = bindInventoryPopovers(recipient, { actor: this.actor, canEdit: () => false, compact: true });
      mountSprites(this.element);
      fitEquipmentSprites(this.element);
      if (!sourceGrid || !context.acceptDrops) return;
      this.cleanDrag = bindTakeDrag(this, sourceGrid, recipient);
      const ContextMenu = foundry.applications.ux.ContextMenu.implementation;
      this.menu = new ContextMenu(sourceGrid, "[data-storage-item]", [
        { name: "Забрать", icon: '<i class="fa-solid fa-box-open"></i>', callback: tile => this.request("take", tile.dataset.storageItem) },
        { name: "Осмотреть", icon: '<i class="fa-solid fa-eye"></i>', callback: tile => tile.querySelector("[data-action='preview']").click() },
      ], { fixed: true, jQuery: false });
    }

    async close(options) {
      this.cleanDrag?.();
      this.cleanInspect?.();
      return super.close(options);
    }
  };
}
