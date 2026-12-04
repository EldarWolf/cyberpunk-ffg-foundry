import { cellAt, footprint } from "./grid.mjs";
import { moveItem, physical, placementFor, snapshot } from "./inventory.mjs";

export function registerInventoryDrag(actorFor) {
  let drag;

  function clearPreview() {
    drag?.preview?.remove();
    drag?.highlight?.classList.remove("cp-drop-ok", "cp-drop-bad");
  }

  function finish() {
    if (!drag) return;
    clearPreview();
    drag.ghost?.remove();
    drag.tile.classList.remove("cp-drag-source");
    drag = undefined;
  }

  function draw(point) {
    clearPreview();
    const { w, h } = footprint(drag.size, drag.rotated);
    drag.ghost.style.cssText = `--item-w:${w};--item-h:${h};left:${point.x}px;top:${point.y}px;`;
    const zone = document.elementFromPoint(point.x, point.y)?.closest("[data-inventory-drop]");
    const actor = actorFor(zone?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    drag.destination = null;
    if (!zone || !actor) return;

    const state = snapshot(actor);
    const kind = zone.dataset.inventoryDrop;
    let destination = { kind };
    if (kind === "grid") {
      const surface = state.bySurface.get(zone.dataset.surface);
      if (!surface) return;
      const box = cellAt(zone.getBoundingClientRect(), surface, point, drag.grab, { w, h });
      destination = { kind, surface: surface.id, ...box, rotated: drag.rotated };
      const marker = document.createElement("span");
      marker.className = "cp-placement-preview";
      marker.style.cssText = `--column:${box.x + 1};--row:${box.y + 1};--item-w:${w};--item-h:${h};`;
      if (box.x >= 0 && box.y >= 0 && box.x + w <= surface.w && box.y + h <= surface.h) zone.append(marker);
      drag.preview = marker;
    }
    try {
      placementFor(drag.item, state, destination);
      drag.destination = { actor, destination };
    } catch (error) {
      drag.rejection = error.message;
    }
    const feedback = drag.destination ? "cp-drop-ok" : "cp-drop-bad";
    zone.classList.add(feedback);
    drag.preview?.classList.add(feedback);
    drag.highlight = zone;
  }

  document.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || event.target.closest("button, input, select")) return;
    const tile = event.target.closest("[data-inventory-item]");
    const actor = actorFor(tile?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    const item = actor?.items.get(tile?.dataset.inventoryItem);
    if (!item?.isOwner) return;
    const rect = tile.getBoundingClientRect();
    const size = physical(item);
    drag = {
      pointer: event.pointerId, item, size, tile, rotated: Boolean(size.placement?.rotated),
      start: { x: event.clientX, y: event.clientY },
      grab: { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height },
    };
  });

  window.addEventListener("pointermove", event => {
    if (drag?.pointer !== event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!drag.ghost) {
      if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 5) return;
      drag.ghost = document.createElement("div");
      drag.ghost.className = "cp-drag-ghost";
      drag.ghost.textContent = drag.item.name;
      drag.tile.classList.add("cp-drag-source");
      document.body.append(drag.ghost);
    }
    event.preventDefault();
    drag.point = point;
    draw(point);
  });

  window.addEventListener("keydown", event => {
    if (!drag?.ghost) return;
    if (event.key === "Escape") return finish();
    if (event.code !== "KeyR" || event.repeat || drag.size.w === drag.size.h) return;
    event.preventDefault();
    drag.rotated = !drag.rotated;
    draw(drag.point);
  }, true);

  window.addEventListener("pointerup", event => {
    if (drag?.pointer !== event.pointerId) return;
    if (drag.ghost) draw({ x: event.clientX, y: event.clientY });
    const { item, destination, highlight, rejection } = drag;
    finish();
    if (destination) void moveItem(item, destination.actor, destination.destination)
      .catch(error => ui.notifications.warn(error.message));
    else if (highlight && rejection) ui.notifications.warn(rejection);
  });
  window.addEventListener("pointercancel", finish);
  window.addEventListener("blur", finish);
}
