import { ammunition, reloadOptions, reloadWeapon, saveAmmoDefinition, saveMagazine } from "./ammo.mjs";
import { escapeHtml, submitInventoryChange } from "./grid-editor.mjs";
import { activeProfile, magazineFor, weaponState } from "./profiles.mjs";

function promptForm(title, content, label, submit) {
  return foundry.applications.api.DialogV2.wait({
    window: { title }, content, rejectClose: false,
    buttons: [
      { action: "save", label, default: true, callback: (_event, button) =>
        submitInventoryChange(() => submit(new FormData(button.form))) },
      { action: "cancel", label: "Отмена" },
    ],
  });
}

const familyInput = value => `<label>Семейство патронов <input name="family" value="${escapeHtml(value ?? "")}" maxlength="40" required></label>`;

export function openReload(weapon) {
  const state = weaponState(weapon);
  if (!state) return;
  const profile = activeProfile(state);
  const magazine = magazineFor(state, profile);
  if (!magazine) return;
  const options = reloadOptions(weapon, magazine);
  if (!options.length) throw new Error(`В инвентаре нет патронов семейства «${magazine.family}».`);
  const choices = options.map(option => `<option value="${escapeHtml(option.id)}">${escapeHtml(option.name)} · ${option.available} шт. · урон ${option.damageBonus >= 0 ? "+" : ""}${option.damageBonus}</option>`).join("");
  return promptForm(`Перезарядка · ${profile.label}`,
    `<p>В магазине ${profile.loaded?.rounds ?? 0}/${magazine.capacity}</p><label>Боеприпасы <select name="ammo">${choices}</select></label>`,
    "Зарядить", values => reloadWeapon(weapon, profile.id, values.get("ammo")));
}

export function openAmmoEditor(item) {
  const definition = ammunition(item);
  return promptForm(`Патроны · ${item.name}`, `${familyInput(definition?.family)}
    <label>Поправка к урону <input type="number" step="1" name="bonus" value="${definition?.damageBonus ?? 0}" required></label>`,
    "Сохранить", values => saveAmmoDefinition(item, values.get("family"), values.get("bonus")));
}

export function openMagazineEditor(weapon) {
  const state = weaponState(weapon);
  if (!state) return;
  const profile = activeProfile(state);
  const magazine = magazineFor(state, profile);
  return promptForm(`Магазин · ${profile.label}`, `${familyInput(magazine?.family)}
    <label>Ёмкость <input type="number" min="1" step="1" name="capacity" value="${magazine?.capacity ?? 6}" required></label>`,
    "Сохранить", values => saveMagazine(weapon, profile.id, values.get("family"), values.get("capacity")));
}
