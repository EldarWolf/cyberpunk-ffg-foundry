import { promptForm, escapeHtml } from "./grid-editor.mjs";
import { equipmentReady, validatePlatformChange } from "./equipment.mjs";
import { writeInventory } from "./inventory.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { moduleId, platformState } from "./profiles.mjs";
import { qualityCatalog, qualityList } from "./qualities.mjs";
import { validWeaponState } from "./schema.mjs";
import { canAuthorItem } from "./item-authority.mjs";

const path = `flags.${moduleId}.weapon`;
const profileTemplates = {
  native: { label: "Из полей предмета" },
  melee: { label: "Ближний бой", skill: "Melee", range: "Engaged" },
  ranged: { label: "Дистанционная атака", skill: "Ranged: Light", range: "Short" },
};

function templateProfile(item, kind, id) {
  const preset = profileTemplates[kind];
  if (!preset) throw new Error("Выбери шаблон профиля.");
  return { id, label: kind === "native" ? item.name : preset.label,
    skill: preset.skill ?? (item.system.skill?.value || "Ranged: Light"),
    damage: Number(item.system.damage?.value) || 0, critical: Number(item.system.crit?.value) || 0,
    range: preset.range ?? (item.system.range?.value || "Short"), qualities: [] };
}

export function appendProfileTemplate(item, draft, kind) {
  if (!Array.isArray(draft?.profiles)) throw new Error("В черновике нужен список profiles.");
  const ids = new Set(draft.profiles.map(profile => profile?.id));
  let id = kind === "native" ? "main" : kind;
  for (let suffix = 2, base = id; ids.has(id); suffix++) id = `${base}-${suffix}`;
  return { ...draft, activeId: draft.activeId ?? id, profiles: [...draft.profiles, templateProfile(item, kind, id)] };
}

export function saveProfiles(item, draft, expected) {
  return writeInventory(async () => {
    if (!canAuthorItem(item, game.user)) {
      throw new Error("Профили редактирует ведущий.");
    }
    const current = platformState(item);
    if (expected !== JSON.stringify(current)) throw new Error("Профили изменились. Открой мастерскую заново.");
    const next = planProfiles(item, draft, current);
    return item.update({ [path]: next, [qualityProjectionPath]: qualityProjection(item, next, { ready: equipmentReady(item) }) });
  });
}

export function planProfiles(item, draft, current = platformState(item)) {
    if (!Array.isArray(draft.profiles)) throw new Error("Нужен список profiles.");
    const old = current?.profiles ?? [];
    const templates = draft.profiles.map(value => {
      if (!value || value.providedBy) throw new Error("Профиль от обвеса редактируется на исходном обвесе.");
      const prior = old.find(entry => entry.id === value.id);
      if (prior?.loaded?.rounds > 0 && (!value.magazine || prior.magazine?.family !== value.magazine.family
        || (prior.magazine?.tracking ?? "perShot") !== (value.magazine.tracking ?? "perShot")
        || value.magazine.capacity < prior.loaded.rounds
        || Boolean(prior.houseRules?.backpack) !== Boolean(value.houseRules?.backpack))) {
        throw new Error("Сначала разгрузи профиль, прежде чем менять магазин.");
      }
      const { loaded, ammoState, ...fields } = value;
      return { ...fields, qualities: qualityList(value.qualities),
        ...(prior?.loaded ? { loaded: prior.loaded } : {}), ...(prior?.ammoState ? { ammoState: prior.ammoState } : {}) };
    });
    const profiles = [...templates, ...old.filter(profile => profile.providedBy)];
    if (old.some(profile => profile.loaded?.rounds > 0 && !profiles.some(entry => entry.id === profile.id))) {
      throw new Error("Заряженный профиль нельзя удалить.");
    }
    if (profiles.some(profile => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(profile.id))) {
      throw new Error("ID профиля использует строчные латинские буквы, цифры и дефисы.");
    }
    const activeId = profiles.some(profile => profile.id === draft.activeId) ? draft.activeId : profiles[0]?.id ?? null;
    const next = { ...current, profiles, activeId, armourQualities: qualityList(draft.armourQualities) };
    if (!validWeaponState(next)) throw new Error("Проверь уникальность ID, навык, урон, крит и магазин.");
    validatePlatformChange(item, next);
    return next;
}

export function openProfileEditor(item) {
  const current = platformState(item);
  const expected = JSON.stringify(current);
  const example = item.type === "weapon" ? [templateProfile(item, "native", "main")] : [];
  const profiles = current?.profiles.filter(profile => !profile.providedBy)
    .map(({ loaded, ammoState, ...rest }) => rest) ?? example;
  const draft = { activeId: current?.activeId ?? profiles[0]?.id ?? null, profiles, armourQualities: current?.armourQualities ?? [] };
  return promptForm(`Мастерская профилей · ${item.name}`,
    `<label>Профили <textarea name="profiles" rows="18" spellcheck="false">${escapeHtml(JSON.stringify(draft, null, 2))}</textarea></label>
    <label>Шаблон <select name="template">${Object.entries(profileTemplates).map(([id, preset]) =>
      `<option value="${id}">${preset.label}</option>`).join("")}</select></label>
    <button type="button" data-cp-append-template>Добавить в черновик</button>
    <p>Качества можно указать именем с числом или выбрать в редакторе качеств.</p>`,
    "Сохранить", values => saveProfiles(item, JSON.parse(values.get("profiles")), expected), {
      keepOnError: true,
      render(_event, dialog) {
        const editor = dialog.element.querySelector("[name=profiles]");
        const template = dialog.element.querySelector("[name=template]");
        dialog.element.querySelector("[data-cp-append-template]").addEventListener("click", () => {
          try {
            editor.value = JSON.stringify(appendProfileTemplate(item, JSON.parse(editor.value), template.value), null, 2);
            editor.focus();
          } catch (error) {
            ui.notifications.warn(error.message);
          }
        });
      },
    });
}

export function openQualityEditor(item) {
  const current = platformState(item);
  if (!current) throw new Error("Сначала настрой профиль предмета.");
  const targets = [
    ...(item.type === "armour" ? [{ id: "_armour", label: item.name, qualities: current.armourQualities }] : []),
    ...current.profiles.filter(profile => !profile.providedBy),
  ];
  if (!targets.length) throw new Error("У предмета нет редактируемого профиля.");
  return promptForm(`Качества · ${item.name}`,
    `<label>Профиль <select name="target">${targets.map(target => `<option value="${escapeHtml(target.id)}">${escapeHtml(target.label)}</option>`).join("")}</select></label>`,
    "Открыть", selection => {
      const target = targets.find(entry => entry.id === selection.get("target"));
      if (!target) return;
      const currentDisplay = qualityList(target.qualities).map(quality => quality.rating
        ? `${quality.name} ${quality.rating}` : quality.name).join(", ");
      const choices = qualityCatalog.map(quality => `<option value="${escapeHtml(quality.name)}"></option>`).join("");
      return promptForm(`Качества · ${target.label}`,
        `<label>Список через запятую <input name="list" value="${escapeHtml(currentDisplay)}"></label>
         <label>Добавить из каталога <input name="add" list="cp-quality-list"><datalist id="cp-quality-list">${choices}</datalist></label>
         <label>Ранг добавляемого качества <input name="rank" type="number" min="1" step="1"></label>`,
        "Сохранить", values => {
          const entry = String(values.get("add") ?? "").trim();
          const rating = Number(values.get("rank")) || null;
          const qualities = qualityList([...String(values.get("list")).split(","), ...(entry ? [{ name: entry, rating }] : [])]);
          const profiles = current.profiles.filter(profile => !profile.providedBy)
            .map(profile => profile.id === target.id ? { ...profile, qualities } : profile);
          const armourQualities = target.id === "_armour" ? qualities : current.armourQualities;
          return saveProfiles(item, { activeId: current.activeId, profiles, armourQualities }, JSON.stringify(current));
        });
    });
}
