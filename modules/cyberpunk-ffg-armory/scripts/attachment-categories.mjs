export const attachmentPlatformLabels = Object.freeze({
  ranged: "Оружие дальнего боя", melee: "Оружие ближнего боя", armour: "Броня и одежда",
});

export const attachmentCategories = Object.freeze([
  { key: "stock", label: "Приклад", kind: "ranged", legacy: true },
  { key: "muzzle", label: "Дульное устройство", kind: "ranged", legacy: true },
  { key: "underbarrel", label: "Подствольное устройство", kind: "ranged", legacy: true },
  { key: "magazine", label: "Магазин", kind: "ranged" },
  { key: "sight", label: "Прицел", kind: "ranged", legacy: true },
  { key: "ranged-deep", label: "Глубокая модификация", kind: "ranged" },
  { key: "foregrip", label: "Передняя рукоять", kind: "ranged" },
  { key: "aux-sight", label: "Дополнительное устройство прицеливания", kind: "ranged" },
  { key: "handle", label: "Рукоять", kind: "melee" },
  { key: "blade", label: "Боевая часть", kind: "melee" },
  { key: "melee-deep", label: "Глубокая модернизация", kind: "melee" },
  { key: "melee-extra", label: "Дополнительная модернизация", kind: "melee" },
  { key: "plate", label: "Бронепластина", kind: "armour", legacy: true },
  { key: "coating", label: "Покрытие", kind: "armour" },
  { key: "electronics", label: "Электронное устройство", kind: "armour" },
  { key: "armour-extra", label: "Дополнительная модификация", kind: "armour" },
].map(Object.freeze));

const byKey = new Map(attachmentCategories.map(entry => [entry.key, entry]));

export function attachmentCategory(value) {
  if (typeof value === "string") return byKey.get(value);
  if (value?.category) return byKey.get(value.category);
  const legacy = byKey.get(value?.slot);
  return legacy?.legacy ? legacy : undefined;
}

function categoryFromSkill(skill) {
  const key = String(skill ?? "").trim().toLowerCase();
  if (/^(ranged(?:: (?:light|heavy)| \((?:light|heavy)\))?|gunnery)$/.test(key)) return "ranged";
  if (/^(melee(?:: (?:light|heavy)| \((?:light|heavy)\))?|brawl|lightsaber)$/.test(key)) return "melee";
  return null;
}

export function inventoryClothing(item, state, inventory) {
  return item.type === "gear" && (state?.workbench?.kind === "armour"
    || inventory?.allowedSlots?.includes("underlay") && !state?.profiles?.length);
}

export function attachmentPlatformKind(item, state, inventory) {
  if (item.type === "armour" || inventoryClothing(item, state, inventory)) return "armour";
  if (item.type !== "weapon" && !state?.profiles?.length) return null;
  const explicit = state?.workbench?.kind;
  if (explicit === "ranged" || explicit === "melee") return explicit;
  const main = state?.profiles?.find(profile => !profile.providedBy);
  return categoryFromSkill(main?.skill) ?? categoryFromSkill(item.system?.skill?.value);
}

export function platformCategories(kind, legacySlots) {
  return attachmentCategories.filter(entry => entry.kind === kind
    && (!entry.legacy || !Array.isArray(legacySlots) || legacySlots.includes(entry.key)));
}
