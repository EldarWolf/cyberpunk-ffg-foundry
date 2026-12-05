import { ammunition, reloadOptions, reloadQuote, reloadWeapon, saveAmmoDefinition, saveMagazine, setAmmoState, unloadWeapon } from "./ammo.mjs";
import { escapeHtml, promptForm } from "./grid-editor.mjs";
import { activeProfile, magazineFor, weaponState } from "./profiles.mjs";

const familyInput = value => `<label>Семейство патронов <input name="family" value="${escapeHtml(value ?? "")}" maxlength="40" required></label>`;

export function openReload(weapon) {
  const state = weaponState(weapon);
  if (!state) return;
  const profile = activeProfile(state);
  const magazine = magazineFor(state, profile);
  if (!magazine) return;
  const options = reloadOptions(weapon, magazine);
  if (!options.length && !profile.loaded) throw new Error(`В инвентаре нет патронов семейства «${magazine.family}».`);
  const choices = options.map((option, index) => {
    const quote = reloadQuote(weapon, profile, weapon.actor.items.get(option.id));
    const amount = quote?.backpack ? `Backpack · нужно ${quote.reloadUnits}, доступно ${quote.available} · 5 мин` : `${option.available} шт.`;
    return `<option value="${escapeHtml(option.id)}" ${index === 0 ? "selected" : ""}>${escapeHtml(option.name)} · ${amount} · урон ${option.damageBonus >= 0 ? "+" : ""}${option.damageBonus}</option>`;
  }).join("");
  return promptForm(`Перезарядка · ${profile.label}`,
    `<p>В магазине ${profile.loaded?.rounds ?? 0}/${magazine.capacity}</p>
    <label>Однотипные пачки <select name="ammo" multiple size="${Math.max(1, Math.min(options.length, 4))}">${choices}</select></label>
    ${profile.loaded ? '<label><input type="checkbox" name="unload"> Разрядить и вернуть остаток</label>' : ""}`,
    options.length ? "Применить" : "Разрядить", values => values.has("unload") || !options.length
      ? unloadWeapon(weapon, profile.id) : reloadWeapon(weapon, profile.id, values.getAll("ammo")));
}

export function openAmmoEditor(item) {
  const definition = ammunition(item);
  const display = values => (values ?? []).map(quality => quality.rating ? `${quality.name} ${quality.rating}` : quality.name).join(", ");
  return promptForm(`Патроны · ${item.name}`, `${familyInput(definition?.family)}
    <label>Ключ типа <input name="ammoKey" value="${escapeHtml(definition?.ammoKey ?? "")}" maxlength="40"></label>
    <label>Единиц на заряд Backpack <input type="number" step="1" min="1" name="reloadUnits" value="${definition?.reloadUnits ?? 1}"></label>
    <label>Поправка к урону <input type="number" step="1" name="bonus" value="${definition?.damageBonus ?? 0}" required></label>
    <label>Добавить качества <input name="addQualities" value="${escapeHtml(display(definition?.effects?.addQualities))}"></label>
    <label>Убрать качества <input name="removeQualities" value="${escapeHtml(display(definition?.effects?.removeQualities))}"></label>`,
    "Сохранить", values => saveAmmoDefinition(item, values.get("family"), values.get("bonus"),
      { ammoKey: values.get("ammoKey"), reloadUnits: values.get("reloadUnits"),
        addQualities: String(values.get("addQualities")).split(","), removeQualities: String(values.get("removeQualities")).split(",") }));
}

export function openMagazineEditor(weapon) {
  const state = weaponState(weapon);
  if (!state) return;
  const profile = activeProfile(state);
  const magazine = magazineFor(state, profile);
  return promptForm(`Магазин · ${profile.label}`, `${familyInput(magazine?.family)}
    <label>Ёмкость <input type="number" min="1" step="1" name="capacity" value="${magazine?.capacity ?? 6}" required></label>
    <label>Учёт <select name="tracking"><option value="perShot">По выстрелам</option><option value="narrative" ${magazine?.tracking === "narrative" ? "selected" : ""}>По решению ведущего</option></select></label>
    <label><input type="checkbox" name="backpack" ${profile.houseRules?.backpack ? "checked" : ""}> Включить домашнее правило качества Backpack</label>
    <label>Состояние <select name="state"><option value="">Не менять</option><option value="jammed">Задержка</option><option value="depleted">Израсходовано</option><option value="clear">Устранить задержку</option></select></label>`,
    "Сохранить", values => values.get("state")
      ? setAmmoState(weapon, profile.id, values.get("state"))
      : saveMagazine(weapon, profile.id, values.get("family"), values.get("capacity"), values.get("tracking"), values.has("backpack")));
}
