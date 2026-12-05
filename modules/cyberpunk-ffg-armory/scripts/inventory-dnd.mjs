import { cellAt, footprint } from "./grid.mjs";
import { confirmDrop, gridDrop, previewMove, returnMessage, showDrop, submitMove } from "./inventory-move.mjs";
import { physical, snapshot } from "./inventory.mjs";
import { mergeStacks, planMerge, stackOf } from "./stacks.mjs";
import { requestLoot } from "./loot.mjs";
import { storageItemsChanged } from "./loot-window.mjs";
import { storageSurfaceId } from "./storage.mjs";

export function rotateInventoryGrab({ x, y }, clockwise) {
  const opposite = value => Math.min(1 - value, 1 - Number.EPSILON);
  return clockwise ? { x: opposite(y), y: x } : { x: y, y: opposite(x) };
}

export function rotateInventoryDrag(drag, event) {
  const isR = event.code === "KeyR" || ((!event.code || event.code === "Unidentified") && /^r$/i.test(event.key));
  if (!drag?.ghost || !isR || event.ctrlKey || event.metaKey || event.altKey || drag.size.w === drag.size.h) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.repeat) return false;
  drag.rotated = !drag.rotated;
  drag.grab = rotateInventoryGrab(drag.grab, drag.rotated);
  return true;
}

export function registerInventoryDrag(actorFor) {
  let drag;

  function clearPreview() {
    drag?.clear?.();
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
    drag.ghost.classList.toggle("cp-rotated", drag.rotated);
    const target = document.elementFromPoint(point.x, point.y);
    const remote = target?.closest("[data-storage-grid]");
    const zone = target?.closest("[data-inventory-drop]");
    const actor = actorFor(zone?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    drag.destination = null;
    drag.rejection = null;
    if (remote?.dataset.storageActor === drag.item.actor.uuid) {
      const style = getComputedStyle(remote);
      const grid = { w: Number(style.getPropertyValue("--grid-w")), h: Number(style.getPropertyValue("--grid-h")) };
      const box = cellAt(remote.getBoundingClientRect(), grid, point, drag.grab, { w, h });
      drag.destination = { remote: remote.dataset.storageGrid,
        spot: { surface: storageSurfaceId, ...box, rotated: drag.rotated } };
      return;
    }
    if (!zone || !actor) return;

    const state = snapshot(actor);
    const kind = zone.dataset.inventoryDrop;
    let destination = { kind };
    if (kind === "slot") destination.slot = zone.dataset.slot;
    const tile = kind === "grid" && target?.closest("[data-inventory-item]");
    const candidate = tile && actor.items.get(tile.dataset.inventoryItem);
    const receiving = stackOf(candidate);
    if (receiving && drag.stack && candidate.id !== drag.item.id && actor.uuid === drag.item.actor.uuid) {
      try {
        planMerge(drag.item, candidate, drag.stack.quantity, receiving.quantity);
        drag.destination = { actor, merge: candidate, quantities: [drag.stack.quantity, receiving.quantity] };
        drag.clear = showDrop(tile);
        return;
      } catch {
        // The same pointer position can still be a normal grid placement.
      }
    }
    if (kind === "grid") {
      const surface = state.bySurface.get(zone.dataset.surface);
      if (!surface) return;
      destination = gridDrop(zone, surface, point, drag.size, drag.rotated, drag.grab);
    }
    let plan;
    try {
      plan = previewMove(drag.item, actor, destination);
      drag.destination = { actor, destination, plan };
    } catch (error) {
      drag.rejection = error.message;
    }
    drag.clear = showDrop(zone, destination, drag.size, drag.rejection, returnMessage(plan?.returns ?? []));
  }

  document.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || event.isPrimary === false || event.target.closest("button, input, select")) return;
    const tile = event.target.closest("[data-inventory-item]");
    const actor = actorFor(tile?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    const item = actor?.items.get(tile?.dataset.inventoryItem);
    if (!item?.isOwner) return;
    const rect = tile.getBoundingClientRect();
    const size = physical(item);
    drag = {
      pointer: event.pointerId, item, size, tile, stack: stackOf(item), rotated: Boolean(size.placement?.rotated),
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
      const art = document.createElement("img");
      art.src = drag.item.img;
      art.alt = drag.item.name;
      drag.ghost.append(art);
      drag.tile.classList.add("cp-drag-source");
      document.body.append(drag.ghost);
      if (drag.tile.isConnected && event.isTrusted && (event.buttons & 1)) drag.tile.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    drag.point = point;
    draw(point);
  });

  window.addEventListener("keydown", event => {
    if (!drag?.ghost) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      return finish();
    }
    if (rotateInventoryDrag(drag, event)) draw(drag.point);
  }, true);

  window.addEventListener("pointerup", event => {
    if (drag?.pointer !== event.pointerId) return;
    if (drag.ghost) draw({ x: event.clientX, y: event.clientY });
    const { item, destination, rejection } = drag;
    finish();
    if (destination) {
      const operation = destination.remote ? requestLoot("put", { source: destination.remote,
        target: item.actor.uuid, item: item.id, destination: destination.spot })
        .then(() => Hooks.callAll(storageItemsChanged, destination.remote))
        : destination.merge ? mergeStacks(item, destination.merge, ...destination.quantities)
        : confirmDrop(destination.plan,
          () => submitMove(item, destination.actor, destination.destination, destination.plan.expected));
      void operation.catch(error => ui.notifications.warn(error.message));
    }
    else if (rejection) ui.notifications.warn(rejection);
  });
  window.addEventListener("pointercancel", finish);
  window.addEventListener("blur", finish);
}
