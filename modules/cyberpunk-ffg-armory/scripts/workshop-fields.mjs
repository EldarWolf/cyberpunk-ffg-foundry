import { attachmentFields } from "./attachments.mjs";
import { attachmentCategories, attachmentCategory, attachmentPlatformLabels } from "./attachment-categories.mjs";
import { containerKinds } from "./containers.mjs";
import { categoryLabels } from "./workshop-draft.mjs";
import { tapKinds, tapRanges } from "./tap-data.mjs";

const choices = values => values.map(value => [value, value]);
const text = (key, label, value, options = {}) => ({ key, label, value: value ?? "", ...options });
const number = (key, label, value, min) => text(key, label, value, { number: true, min });
const toggle = (key, label, value, refresh = false) => text(key, label, value, { check: true, refresh });
const select = (key, label, value, entries, refresh = false) => text(key, label, value, {
  select: true, refresh,
  options: entries.map(([id, name]) => ({ id, name, selected: value === id })),
});
const quality = (key, label, values, scope = "weapon", operation = "add") => ({
  key, label, quality: { values, scope, operation },
});
const skills = ["Brawl", "Gunnery", "Lightsaber", "Melee", "Ranged: Heavy", "Ranged: Light"];
const ranges = ["Engaged", "Short", "Medium", "Long", "Extreme", "Close", "Planetary Short", "Planetary Medium", "Planetary Long", "Planetary Extreme"];
const tags = values => Array.isArray(values) ? values.join(", ") : values;
const attachmentChoices = attachmentCategories.map(({ key, label, kind }) => [key, `${attachmentPlatformLabels[kind]} · ${label}`]);
const calibrate = (key, value) => text(key, "Калибр", value, {
  list: "calibers", hint: "Выбери известный калибр или задай название. Магазину и патронам нужен один и тот же калибр.",
});

export function workshopUsesProfiles(draft) {
  return ["weapon", "attachment"].includes(draft.category) || (draft.category === "consumable" && draft.consumable.mode === "attack");
}

export function workshopProfilesKey(draft) {
  return draft.category === "attachment" ? "attachment" : "platform";
}

export function weaponWorkshopFields({ fields, profiles }) {
  const isMagazine = ({ key }) => key === "magazine" || key.startsWith("profile.magazine.");
  const isRule = ({ key }) => key.startsWith("profile.houseRules.");
  return {
    platform: fields,
    parameters: profiles.filter(field => !isMagazine(field) && !isRule(field)),
    magazine: profiles.filter(isMagazine),
    rules: profiles.filter(isRule),
  };
}

function profileFields(profile, isAttachment) {
  if (!profile) return [];
  const { magazine, houseRules } = profile;
  return [
    text("profile.label", "Название профиля", profile.label),
    text("profile.skill", "Навык", profile.skill, { list: "skills" }),
    number("profile.damage", "Урон", profile.damage),
    number("profile.critical", "Крит", profile.critical, 0),
    text("profile.range", "Дистанция", profile.range, { list: "ranges" }),
    quality("profile.qualities", "Качества", profile.qualities),
    ...(!isAttachment ? [
      toggle("magazine", "Использует магазин", Boolean(magazine), true),
      ...(magazine ? [
        calibrate("profile.magazine.family", magazine.family),
        select("profile.magazine.tracking", "Учёт патронов", magazine.tracking ?? "perShot",
          [["perShot", "Поштучный"], ["narrative", "Нарративный"]], true),
        ...(magazine.tracking === "narrative" ? [] : [
          number("profile.magazine.capacity", "Ёмкость магазина", magazine.capacity, 1),
          toggle("profile.houseRules.backpack", "Домашнее правило Backpack", houseRules?.backpack),
        ]),
      ] : []),
    ] : []),
  ];
}

function platformFields(draft) {
  const armour = draft.category === "armour";
  const { stats, visual } = draft;
  return [
    ...(armour && visual.nativeArmour ? [
      number("stats.soak", "Поглощение", stats.soak, 0),
      number("stats.defence", "Защита", stats.defence, 0),
      quality("armourQualities", "Качества брони", draft.armourQualities, "armour"),
    ] : []),
    number("stats.hardpoints", "Лимит очков крепления (HP)", stats.hardpoints, 0),
    ...(!armour ? [select("visual.kind", "Тип платформы", visual.kind, [
      ["", "По основному профилю"], ["ranged", attachmentPlatformLabels.ranged], ["melee", attachmentPlatformLabels.melee],
    ])] : []),
    text("visual.family", armour ? "Семейство брони" : "Семейство оружия", visual.family, {
      list: "families", hint: "Семейство связывает платформу с обвесами. Калибр магазина задаётся у профиля.",
    }),
    text("visual.baseImage", armour ? "Спрайт брони" : "Спрайт оружия", visual.baseImage, { image: true }),
  ];
}

export function workshopFields(draft, profile, section) {
  const { category, ammo, attachment, consumable, container } = draft;
  const profiles = workshopUsesProfiles(draft) ? profileFields(profile, category === "attachment") : [];
  const attachmentScope = attachmentCategory(attachment.category)?.kind === "armour" ? "armour" : "weapon";
  switch (category) {
    case "tap": return { fields: [
      number("tapSettings.tap.capacity", "Максимум AMS", draft.tapSettings.tap.capacity, 0),
      { ...number("tapSettings.tap.firewall", "Базовый Firewall", draft.tapSettings.tap.firewall, 0),
        hint: "Пустое поле оставляет базовый рейтинг неизвестным." },
      select("tapSettings.tap.range", "Дальность TAP", draft.tapSettings.tap.range ?? "",
        [["", "Не задана"], ...Object.entries(tapRanges)]),
    ] };
    case "firewall": return { fields: [number("tapSettings.firewall.bonus", "Бонус к Firewall", draft.tapSettings.firewall.bonus, 0)] };
    case "engrams": return { fields: [
      select("tapSettings.engrams.kind", "Тип в ядре", draft.tapSettings.engrams.kind,
        ["program", "sprite", "module"].map(key => [key, tapKinds[key]])),
      number("tapSettings.engrams.ams", "Стоимость AMS", draft.tapSettings.engrams.ams, 1),
      { ...number("tapSettings.engrams.neuralArmor", "Бонус нейроброни", draft.tapSettings.engrams.neuralArmor, 0),
        hint: "Применяется после отдельной активации." },
    ] };
    case "subscriptions": return { fields: [
      select("tapSettings.subscriptions.kind", "Тип в хранилище", draft.tapSettings.subscriptions.kind,
        ["subscription", "service", "software"].map(key => [key, tapKinds[key]])),
      text("tapSettings.subscriptions.name", "Название", draft.tapSettings.subscriptions.name),
      text("tapSettings.subscriptions.description", "Описание", draft.tapSettings.subscriptions.description, { multiline: true }),
    ] };
    case "weapon":
    case "armour": return { fields: platformFields(draft), profiles };
    case "ammo": return { fields: [
      calibrate("ammo.family", ammo.family),
      number("ammo.damageBonus", "Поправка к урону", ammo.damageBonus),
      number("ammo.reloadUnits", "Патронов за единицу запаса", ammo.reloadUnits ?? 1, 1),
      quality("ammo.effects.addQualities", "Добавить качества", ammo.effects?.addQualities),
      quality("ammo.effects.removeQualities", "Убрать качества", ammo.effects?.removeQualities, "weapon", "remove"),
    ] };
    case "attachment": return { fields: [
      { ...select("attachment.category", "Категория обвеса", attachment.category,
        [["", "Выбери категорию"], ...attachmentChoices], true),
        hint: attachment.legacyCategory ? `Старый ключ «${attachment.legacyCategory}». Категорию можно назначить вручную.` : undefined },
      text("attachment.family", "Совместимое семейство", attachment.family, { list: "families", hint: "Пустое поле допускает любое семейство этой платформы." }),
      number("attachment.hardpoints", "Цена в очках крепления (HP)", attachment.hardpoints ?? 0, 0),
      text("attachment.layerImage", "PNG обвеса", attachment.layerImage, { image: true }),
      text("attachment.profileId", "Изменять только профиль", attachment.profileId, {
        list: "profileTargets", hint: "Выбери профиль платформы из списка или оставь пустым для всех.",
      }),
      ...attachmentFields.map(({ key, label }) => number(`attachment.${key}`, label, attachment[key] ?? 0)),
      quality("attachment.addQualities", "Добавить качества", attachment.addQualities, attachmentScope),
      quality("attachment.removeQualities", "Убрать качества", attachment.removeQualities, attachmentScope, "remove"),
      number("attachment.widthDelta", "Δ ширины, клетки", attachment.widthDelta ?? 0),
      number("attachment.heightDelta", "Δ высоты, клетки", attachment.heightDelta ?? 0),
    ], profiles };
    case "consumable": return { fields: [
      select("consumable.mode", "Режим применения", consumable.mode, [
        ["manual", "Ручной расход"], ["effect", "Временный эффект"], ["attack", "Атака"],
      ], true),
      number("consumable.units", "Единиц за применение", consumable.units, 1),
      ...(consumable.mode === "effect" ? [
        text("consumable.label", "Название эффекта", consumable.label),
        select("consumable.stacking", "Если эффект уже действует", consumable.stacking,
          [["refresh", "Обновить"], ["stack", "Накладывать отдельно"], ["deny", "Отказать"]]),
        select("consumable.duration.unit", "Единица времени", consumable.duration?.unit,
          [["none", "Без срока"], ["rounds", "Раунды"], ["minutes", "Минуты"], ["hours", "Часы"]], true),
        ...(consumable.duration?.unit !== "none" ? [
          number("consumable.duration.value", "Длительность", consumable.duration?.value ?? 1, 1),
        ] : []),
      ] : []),
    ], profiles };
    case "container": return { fields: !container ? [] : [
      select("container.kind", "Тип", container.kind, [
        ["backpack", "Рюкзак"], ["rig", "Разгрузка"], ["bandolier", "Патронташ"], ["case", "Ящик"], ["pouch", "Сумка"],
      ]),
      select("container.accessTier", "Доступ", container.accessTier,
        [["quick", "Быстрый"], ["deep", "Глубокий"], ["closed", "Закрываемый"]]),
      number("container.nesting.maxDepth", "Глубина вложения", container.nesting?.maxDepth ?? 0, 0),
      text("container.nesting.allowKinds", "Допустимые типы вложений", tags(container.nesting?.allowKinds), {
        list: "containers", hint: "Можно выбрать тип из списка. Несколько типов разделяются запятыми.",
      }),
    ], sectionFields: section ? [
      text("section.label", "Название секции", section.label),
      number("section.w", "Ширина", section.w, 1),
      number("section.h", "Высота", section.h, 1),
      text("section.acceptsAny", "Любой из тегов", tags(section.acceptsAny)),
      text("section.acceptsAll", "Все теги", tags(section.acceptsAll)),
      text("section.rejectsAny", "Запрещённые теги", tags(section.rejectsAny)),
    ] : [] };
    default: return { fields: [], profiles };
  }
}

export function workshopReferenceItems(item) {
  return [item, ...game.items, ...(item.actor?.items ?? []), ...(item.compendium?.contents ?? [])];
}

export function workshopLists(item, items = workshopReferenceItems(item)) {
  const key = "cyberpunk-ffg-armory";
  const profileTargets = new Map();
  const calibers = new Set();
  const families = new Set();
  for (const candidate of items) {
    const weapon = candidate.getFlag(key, "weapon");
    const ammo = candidate.getFlag(key, "ammo");
    if (weapon?.workbench?.family) families.add(weapon.workbench.family);
    if (ammo?.family) calibers.add(ammo.family);
    for (const profile of weapon?.profiles ?? []) {
      if (profile.magazine?.family) calibers.add(profile.magazine.family);
      if (!profileTargets.has(profile.id)) profileTargets.set(profile.id, `${profile.label} · ${candidate.name}`);
    }
  }
  return Object.entries({
    skills: choices(skills), ranges: choices(ranges), containers: choices(containerKinds),
    profileTargets: Array.from(profileTargets), calibers: choices([...calibers].sort()), families: choices([...families].sort()),
  }).map(([id, values]) => ({ id, values: values.map(([value, name]) => ({ value, name })) }));
}

export function categoryChoices(keys, current) {
  return keys.map(key => ({ key, label: categoryLabels[key], selected: key === current }));
}
