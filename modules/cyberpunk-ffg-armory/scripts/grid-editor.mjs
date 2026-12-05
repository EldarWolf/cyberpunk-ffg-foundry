import { editPhysical, moveItem, physical } from "./inventory.mjs";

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

export function promptForm(title, content, label, submit, { render } = {}) {
  return foundry.applications.api.DialogV2.wait({
    window: { title }, content, rejectClose: false, ...(render ? { render } : {}),
    buttons: [
      { action: "save", label, default: true, callback: (_event, button) =>
        submitInventoryChange(() => submit(new FormData(button.form))) },
      { action: "cancel", label: "Отмена" },
    ],
  });
}

export async function openGridEditor(item) {
  const data = physical(item);
  const number = (label, name, value) => `<label>${label}<input type="number" name="${name}" min="1" max="16" step="1" value="${value}" required></label>`;
  await foundry.applications.api.DialogV2.wait({
    window: { title: `Редактор сетки · ${item.name}` },
    rejectClose: false,
    content: `<fieldset class="cp-grid-editor">
      <legend>Размер предмета</legend>
      ${number("Ширина", "w", data.w)}${number("Высота", "h", data.h)}
      <label class="cp-editor-check"><input type="checkbox" name="isBackpack" ${data.backpack ? "checked" : ""}> Рюкзак</label>
      <div class="cp-backpack-editor" ${data.backpack ? "" : "hidden"}>
        ${number("Ширина сетки", "bagW", data.backpack?.w ?? 5)}${number("Высота сетки", "bagH", data.backpack?.h ?? 4)}
      </div>
      <div class="cp-grid-sample" aria-label="Предпросмотр размеров"></div>
    </fieldset>`,
    render: (_event, dialog) => {
      const editor = dialog.element.querySelector(".cp-grid-editor");
      const refresh = () => {
        const bag = editor.querySelector('[name="isBackpack"]').checked;
        editor.querySelector(".cp-backpack-editor").hidden = !bag;
        const preview = editor.querySelector(".cp-grid-sample");
        const value = name => Math.min(16, Math.max(1, Number(editor.querySelector(`[name="${name}"]`).value) || 1));
        preview.style.setProperty("--grid-w", value(bag ? "bagW" : "w"));
        preview.style.setProperty("--grid-h", value(bag ? "bagH" : "h"));
      };
      editor.addEventListener("input", refresh);
      refresh();
    },
    buttons: [
      { action: "save", label: "Сохранить", default: true, callback: (_event, button) => {
        const values = new FormData(button.form);
        return submitInventoryChange(() => editPhysical(item, { w: values.get("w"), h: values.get("h") }, values.has("isBackpack")
          ? { w: values.get("bagW"), h: values.get("bagH") } : null));
      } },
      { action: "cancel", label: "Отмена" },
    ],
  });
}

export async function askForRecipient(item) {
  const actors = game.actors.filter(actor => actor.isOwner && actor.uuid !== item.actor.uuid
    && ["character", "rival", "nemesis", "minion"].includes(actor.type));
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
