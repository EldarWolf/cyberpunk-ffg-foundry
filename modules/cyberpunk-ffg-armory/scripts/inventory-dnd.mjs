import { cellAt, footprint } from "./grid.mjs";
import { appendGridGhost, gridArt } from "./inventory-art.mjs";
import { confirmDrop, gridDrop, previewMove, returnMessage, showDrop, submitMove } from "./inventory-move.mjs";
import { physical, snapshot } from "./inventory.mjs";
import { mergeStacks, planMerge, stackOf } from "./stacks.mjs";
import { requestLoot } from "./loot.mjs";
import { storageItemsChanged } from "./loot-window.mjs";
import { storageSurfaceId } from "./storage.mjs";
import { tapMount } from "./tap-data.mjs";

export function rotateInventoryGrab({ x, y }, clockwise) {
  const opposite = value => Math.min(1 - value, 1 - Number.EPSILON);
  return clockwise ? { x: opposite(y), y: x } : { x: y, y: opposite(x) };
}

export function rotateInventoryDrag(drag, event) {
  const isR = event.code === "KeyR" || ((!event.code || event.code === "Unidentified") && /^r$/i.test(event.key));
  if (!drag?.ghost || !isR || event.ctrlKey || event.metaKey || event.altKey
    || drag.size.w === drag.size.h && !drag.size.mask) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.repeat) return false;
  drag.rotated = !drag.rotated;
  drag.grab = rotateInventoryGrab(drag.grab, drag.rotated);
  return true;
}

export function registerInventoryDrag(actorFor, tap) {
  let drag;
  let draggedTile;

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

  function drawTap(zone, app, location, spot) {
    try {
      const plan = app.preview(drag.item, location, spot);
      drag.destination = { tap: app, location, spot, plan };
    } catch (error) {
      drag.rejection = error.message;
      drag.rejectionTap = app;
    }
    drag.clear = showDrop(zone, spot, drag.size, drag.rejection, returnMessage(drag.destination?.plan.returns ?? []));
  }

  function draw(point) {
    clearPreview();
    const { w, h } = footprint(drag.size, drag.rotated);
    drag.ghost.style.left = `${point.x}px`;
    drag.ghost.style.top = `${point.y}px`;
    drag.ghost.classList.toggle("cp-rotated", drag.rotated);
    const target = document.elementFromPoint(point.x, point.y);
    const remote = target?.closest("[data-storage-grid]");
    const zone = target?.closest("[data-inventory-drop]");
    const actor = actorFor(zone?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    drag.destination = null;
    drag.rejection = null;
    drag.rejectionTap = null;
    const tapZone = target?.closest("[data-tap-drop]");
    const tapApp = tapZone && tap?.forDrop(tapZone);
    if (tapApp) {
      drawTap(tapZone, tapApp, tapZone.dataset.tapDrop);
      return;
    }
    if (tapMount(drag.item)) {
      const ownerTap = tap?.forActor(drag.item.actor.uuid);
      if (ownerTap && actor?.uuid === drag.item.actor.uuid && zone.dataset.inventoryDrop === "grid") {
        const surface = snapshot(actor).bySurface.get(zone.dataset.surface);
        if (surface) drawTap(zone, ownerTap, "inventory", gridDrop(zone, surface, point, drag.size, drag.rotated, drag.grab));
      }
      return;
    }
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

  window.addEventListener("pointerdown", () => { draggedTile = undefined; }, true);
  window.addEventListener("click", event => {
    if (!draggedTile?.contains(event.target) || event.detail === 0) return;
    draggedTile = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  document.addEventListener("dragstart", event => {
    if (drag?.tile.contains(event.target)) event.preventDefault();
  }, true);

  document.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || event.isPrimary === false
      || event.target.closest("button:not([data-cp-inspect]), input, select")) return;
    const tile = event.target.closest("[data-inventory-item]");
    const actor = actorFor(tile?.closest("[data-inventory-actor]")?.dataset.inventoryActor);
    const item = actor?.items.get(tile?.dataset.inventoryItem);
    if (!item?.isOwner) return;
    const rect = tile.getBoundingClientRect();
    const size = physical(item);
    const art = gridArt(item, size);
    drag = {
      pointer: event.pointerId, item, size, tile, stack: stackOf(item), rotated: Boolean(size.placement?.rotated),
      art,
      start: { x: event.clientX, y: event.clientY },
      grab: { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height },
    };
  });

  window.addEventListener("pointermove", event => {
    if (drag?.pointer !== event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!drag.ghost) {
      if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 5) return;
      draggedTile = drag.tile;
      drag.tile.dispatchEvent(new Event("cp-inventory-drag", { bubbles: true }));
      drag.ghost = document.createElement("div");
      drag.ghost.className = "cp-drag-ghost";
      drag.ghost.setAttribute("aria-hidden", "true");
      drag.ghost.style.setProperty("--drag-w", drag.size.w);
      drag.ghost.style.setProperty("--drag-h", drag.size.h);
      appendGridGhost(drag.ghost, drag.art);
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
    const { item, destination, rejection, rejectionTap } = drag;
    finish();
    if (destination) {
      const operation = destination.tap ? destination.tap.move(item, destination.location, destination.spot, destination.plan)
        : destination.remote ? requestLoot("put", { source: destination.remote,
        target: item.actor.uuid, item: item.id, destination: destination.spot })
        .then(() => Hooks.callAll(storageItemsChanged, destination.remote))
        : destination.merge ? mergeStacks(item, destination.merge, ...destination.quantities)
        : confirmDrop(destination.plan,
          () => submitMove(item, destination.actor, destination.destination, destination.plan.expected));
      void operation.catch(error => ui.notifications.warn(error.message));
    }
    else if (rejectionTap) rejectionTap.feedback(rejection, true);
    else if (rejection) ui.notifications.warn(rejection);
  });
  window.addEventListener("pointercancel", finish);
  window.addEventListener("blur", finish);
}
