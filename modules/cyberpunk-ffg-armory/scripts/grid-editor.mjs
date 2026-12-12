import { basePhysical, canEditGeometry, editPhysical, geometryKey, moveItem } from "./inventory.mjs";
import { gridGeometry, maskCells } from "./grid.mjs";

export function escapeHtml(value) {
  const span = document.createElement("span");
  span.textContent = String(value);
  return span.innerHTML.replaceAll('"', "&quot;");
}

export async function submitInventoryChange(operation) {
  try {
    return await operation();
  } catch (error) {
    ui.notifications.warn(error.message);
    return null;
  }
}

export function promptForm(title, content, label, submit, { render, close, keepOnError = false } = {}) {
  if (keepOnError) {
    const editor = new foundry.applications.api.DialogV2({
      window: { title }, close,
      content: `${content}<p data-cp-form-error role="alert" hidden></p>`,
      buttons: [{ action: "save", label, default: true }, { action: "cancel", label: "Отмена" }],
      submit: async () => {},
      render(event, dialog) {
        render?.(event, dialog);
        const form = dialog.element.querySelector("form");
        form.addEventListener("submit", async event => {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.submitter?.dataset.action === "cancel") return dialog.close();
          const error = form.querySelector("[data-cp-form-error]");
          const values = new FormData(form);
          const focus = [...form.elements].find(element => element.name && element.tagName === "TEXTAREA");
          const controls = [...form.querySelectorAll("button[type=submit]")];
          controls.forEach(button => { button.disabled = true; });
          try {
            await submit(values);
            await dialog.close();
          } catch (problem) {
            error.hidden = false;
            error.textContent = problem.message;
            focus?.focus();
          } finally {
            controls.forEach(button => { button.disabled = false; });
          }
        }, { capture: true });
      },
    });
    return editor.render({ force: true });
  }
  return foundry.applications.api.DialogV2.wait({
    window: { title }, content, rejectClose: false, render, close,
    buttons: [
      { action: "save", label, default: true, callback: (_event, button) =>
        submitInventoryChange(() => submit(new FormData(button.form))) },
      { action: "cancel", label: "Отмена" },
    ],
  });
}

function maskEditor(label, geometry) {
  return `<fieldset class="cp-mask-editor">
    <legend>${escapeHtml(label)}</legend>
    <div class="cp-mask-dimensions">
      <label>Ширина <input type="number" data-axis="w" min="1" max="16" step="1" value="${geometry.w}" required></label>
      <label>Высота <input type="number" data-axis="h" min="1" max="16" step="1" value="${geometry.h}" required></label>
    </div>
    <div class="cp-grid-scroll"><div class="cp-mask-cells" role="group" aria-label="${escapeHtml(label)} · клетки"></div></div>
    <p class="cp-mask-count" aria-live="polite"></p>
  </fieldset>`;
}

function bindMaskEditor(field, geometry) {
  const holes = new Set(maskCells(geometry, "0").map(({ x, y }) => `${x},${y}`));
  const cells = field.querySelector(".cp-mask-cells");
  const count = field.querySelector(".cp-mask-count");
  const dimensions = () => gridGeometry(Object.fromEntries(Array.from(field.querySelectorAll("[data-axis]"),
    input => [input.dataset.axis, input.value])));
  function setCell(button, active) {
    button.setAttribute("aria-pressed", String(active));
    button.textContent = active ? "■" : "×";
  }
  function refreshCount() {
    const active = cells.querySelectorAll('[aria-pressed="true"]').length;
    count.textContent = `Активные клетки: ${active} из ${cells.childElementCount}`;
  }
  function draw() {
    cells.replaceChildren();
    let size;
    try { size = dimensions(); } catch { count.textContent = "Введи ширину и высоту от 1 до 16."; return; }
    cells.style.setProperty("--grid-w", size.w);
    for (let y = 0; y < size.h; y++) {
      for (let x = 0; x < size.w; x++) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.cell = `${x},${y}`;
        button.setAttribute("aria-label", `Строка ${y + 1}, столбец ${x + 1}`);
        setCell(button, !holes.has(button.dataset.cell));
        cells.append(button);
      }
    }
    refreshCount();
  }
  cells.addEventListener("click", event => {
    const button = event.target.closest("[data-cell]");
    if (!button) return;
    const { cell } = button.dataset;
    if (!holes.delete(cell)) holes.add(cell);
    setCell(button, !holes.has(cell));
    refreshCount();
  });
  field.addEventListener("input", event => { if (event.target.dataset.axis) draw(); });
  draw();
  return () => {
    const { w, h } = dimensions();
    const mask = Array.from({ length: h }, (_, y) =>
      Array.from({ length: w }, (_value, x) => holes.has(`${x},${y}`) ? "0" : "1").join(""));
    return gridGeometry({ w, h, mask });
  };
}

export function openGridEditor(item) {
  if (!canEditGeometry(item, game.user)) return;
  const data = basePhysical(item);
  const sections = game.user.isGM ? data.container?.sections ?? [] : [];
  const bag = data.backpack ?? { w: 5, h: 4 };
  const sectionsHtml = sections.map((section, index) => maskEditor(section.label || `Секция ${index + 1}`, section)).join("");
  return foundry.applications.api.DialogV2.wait({
    window: { title: `Редактор сетки · ${item.name}` },
    position: { width: 520 },
    rejectClose: false,
    content: `<div class="cp-grid-editor">
      <p>■ — активная клетка, × — выключенная. Нажми клетку мышью или клавишей пробела.</p>
      ${maskEditor("След предмета", data)}
      ${data.container ? sectionsHtml : `<label class="cp-editor-check"><input type="checkbox" name="isBackpack" ${data.backpack ? "checked" : ""}> Рюкзак</label>
        <div class="cp-backpack-editor" ${data.backpack ? "" : "hidden"}>${maskEditor("Сетка рюкзака", bag)}</div>`}
      <p class="cp-grid-editor-error" role="alert" hidden></p>
      <button type="button" class="cp-grid-save">Сохранить сетку</button>
    </div>`,
    render: (_event, dialog) => {
      const editor = dialog.element.querySelector(".cp-grid-editor");
      const editors = [data, ...(data.container ? sections : [bag])];
      const [size, ...storage] = Array.from(editor.querySelectorAll(".cp-mask-editor"),
        (field, index) => bindMaskEditor(field, editors[index]));
      const check = editor.querySelector('[name="isBackpack"]');
      check?.addEventListener("change", () => { editor.querySelector(".cp-backpack-editor").hidden = !check.checked; });
      const save = editor.querySelector(".cp-grid-save");
      const error = editor.querySelector(".cp-grid-editor-error");
      save.addEventListener("click", async () => {
        error.hidden = true;
        save.disabled = true;
        try {
          await editPhysical(item, size(), check?.checked ? storage[0]() : null, {
            sections: sections.length ? storage.map(value => value()) : undefined, expected: geometryKey(data),
          });
          await dialog.close();
        } catch (reason) {
          error.textContent = reason.message;
          error.hidden = false;
        } finally {
          save.disabled = false;
        }
      });
    },
    buttons: [{ action: "cancel", label: "Отмена" }],
  });
}

export function itemRecipients(item) {
  return game.actors.filter(actor => actor.isOwner && actor.uuid !== item.actor.uuid
    && ["character", "rival", "nemesis", "minion"].includes(actor.type));
}

export async function askForRecipient(item) {
  const actors = itemRecipients(item);
  if (!actors.length) throw new Error("Нет другого доступного персонажа.");
  const options = actors.map(actor => `<option value="${escapeHtml(actor.id)}">${escapeHtml(actor.name)}</option>`).join("");
  await foundry.applications.api.DialogV2.wait({
    window: { title: `Передать · ${item.name}` },
    rejectClose: false,
    content: `<label>Получатель <select name="recipient">${options}</select></label>`,
    buttons: [
      { action: "transfer", label: "Передать", default: true, callback: (_event, button) => {
        const id = new FormData(button.form).get("recipient");
        return submitInventoryChange(() => moveItem(item, game.actors.get(id), { kind: "loose" }));
      } },
      { action: "cancel", label: "Отмена" },
    ],
  });
}
