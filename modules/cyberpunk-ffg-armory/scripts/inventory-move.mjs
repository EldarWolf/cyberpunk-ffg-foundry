import { cellAt, displayTrack, footprint, maskStyle } from "./grid.mjs";
import { equipItem, equipmentPlanKey, equipmentReturns, equipmentRows, planEquip, primaryCost, primaryLoadout, suitableSlots } from "./equipment.mjs";
import { moveItem, physical, placementFor, requireInventoryAccess, snapshot } from "./inventory.mjs";
import { escapeHtml, promptForm } from "./grid-editor.mjs";

export function gridDrop(zone, surface, point, size, rotated, grab = { x: 0, y: 0 }) {
  const box = cellAt(zone.getBoundingClientRect(), surface, point, grab, footprint(size, rotated));
  return { kind: "grid", surface: surface.id, ...box, rotated };
}

export function showDrop(zone, destination, size, error, message) {
  const feedback = error ? "cp-drop-bad" : "cp-drop-ok";
  zone.classList.add(feedback);
  const nodes = [];
  if (destination?.kind === "grid") {
    const box = { ...destination, ...footprint(size, destination.rotated) };
    const marker = document.createElement("span");
    marker.className = `cp-placement-preview ${feedback}`;
    marker.style.cssText = `${displayTrack(box)};${maskStyle(box)}`;
    if (box.x >= 0 && box.y >= 0 && box.x + box.w <= Number(zone.dataset.columns)
      && box.y + box.h <= Number(zone.dataset.rows)) {
      zone.append(marker);
      nodes.push(marker);
    }
  }
  if (error || message) {
    const note = document.createElement("span");
    note.className = "cp-drop-note";
    note.textContent = error || message;
    zone.append(note);
    nodes.push(note);
  }
  return () => {
    zone.classList.remove(feedback);
    for (const node of nodes) node.remove();
  };
}

export function returnMessage(returns) {
  return returns.map(({ name, destination }) => `${name} → ${destination}`).join(" · ");
}

export function previewMove(item, actor, destination) {
  if (!item?.isOwner || !item.actor?.isOwner || !actor?.isOwner || !item.actor.items.has(item.id)) {
    throw new Error("У тебя нет прав переместить этот предмет.");
  }
  if (destination.kind === "slot") {
    const append = destination.append === true;
    const updates = planEquip(actor, item, destination.slot, { append, replace: !append });
    return { returns: equipmentReturns(actor, item, updates), expected: equipmentPlanKey(actor, item, updates) };
  }
  requireInventoryAccess(item);
  placementFor(item, snapshot(actor), destination);
  return { returns: [] };
}

export function confirmDrop(plan, commit) {
  if (!plan.returns.length) return commit();
  return promptForm("Смена экипировки",
    `<ul>${plan.returns.map(({ name, destination }) => `<li>${escapeHtml(name)} → ${escapeHtml(destination)}</li>`).join("")}</ul>`,
    "Подтвердить", commit);
}

export function submitMove(item, actor, destination, expected) {
  return destination.kind === "slot"
    ? equipItem(item, destination.slot, { append: destination.append === true, replace: destination.append !== true, expected })
    : moveItem(item, actor, destination);
}

export function openMoveDialog(item, { close } = {}) {
  const actor = item.actor;
  const state = snapshot(actor);
  const data = physical(item);
  const allowed = suitableSlots(item);
  const bothHands = primaryCost(primaryLoadout(actor).main) === 2;
  const slots = equipmentRows(actor).filter(({ id }) => (!bothHands || id !== "offhand")
    && (allowed.includes(id) || id.startsWith("primary-") && allowed.includes("primary")));
  const destinations = [{ label: "Вне сетки", kind: "loose" },
    ...slots.map(({ id, label }) => ({ label, kind: "slot", slot: id })),
    ...(allowed.includes("primary") ? [{ label: "Добавить в Primary", kind: "slot", slot: "primary", append: true }] : []),
    ...[...state.bySurface.values()].map(({ id, label, w, h }) => ({ label, kind: "grid", surface: id, w, h }))];
  const selected = Math.max(0, destinations.findIndex(entry => entry.surface === data.placement?.surface && entry.kind === "grid"));
  const options = destinations.map(({ label }, index) =>
    `<option value="${index}" ${index === selected ? "selected" : ""}>${escapeHtml(label)}</option>`).join("");
  const content = `<div class="cp-move-fields">
    <label>Место <select name="destination">${options}</select></label>
    <fieldset class="cp-move-coordinates">
      <label>Столбец <input name="column" type="number" step="1" min="1" value="${(data.placement?.x ?? 0) + 1}"></label>
      <label>Строка <input name="row" type="number" step="1" min="1" value="${(data.placement?.y ?? 0) + 1}"></label>
      <label><input name="rotate" type="checkbox" ${data.placement?.rotated ? "checked" : ""}> Повернуть на 90°</label>
    </fieldset>
    <p role="status" class="cp-move-status"></p>
  </div>`;
  function destination(values) {
    const { w, h, label, ...target } = destinations[Number(values.get("destination"))];
    if (target.kind !== "grid") return target;
    return { ...target, x: Number(values.get("column")) - 1, y: Number(values.get("row")) - 1, rotated: values.has("rotate") };
  }
  let preview;
  return promptForm(`Переместить · ${item.name}`, content, "Переместить", values => {
    const target = destination(values);
    if (!preview) throw new Error("Выбери доступное место.");
    return submitMove(item, actor, target, preview.expected);
  }, {
    close,
    render: (_event, dialog) => {
      const wrapper = dialog.element.querySelector(".cp-move-fields");
      const form = wrapper.closest("form");
      function refresh() {
        const values = new FormData(form);
        const spot = destination(values);
        const grid = spot.kind === "grid";
        const coords = wrapper.querySelector(".cp-move-coordinates");
        coords.hidden = !grid;
        const status = wrapper.querySelector(".cp-move-status");
        const save = dialog.element.querySelector('[data-action="save"]');
        try {
          preview = previewMove(item, actor, spot);
          const { w, h } = footprint(data, spot.rotated);
          status.textContent = preview.returns.length ? returnMessage(preview.returns)
            : grid ? `${w}×${h} · клетки свободны` : "Место доступно";
          save.disabled = false;
        } catch (error) {
          preview = undefined;
          status.textContent = error.message;
          save.disabled = true;
        }
      }
      wrapper.addEventListener("input", refresh);
      wrapper.addEventListener("change", refresh);
      refresh();
    },
  });
}
