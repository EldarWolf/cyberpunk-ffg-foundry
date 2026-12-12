import { ammunition, familyKey, planAmmoDefinition } from "./ammo.mjs";
import { attachmentBudget, planAttachment, planWeaponVisual, weaponVisual } from "./attachments.mjs";
import { attachmentCategory, inventoryClothing } from "./attachment-categories.mjs";
import { augmentData } from "./augment-state.mjs";
import { consumable, planConsumable } from "./consumables.mjs";
import { equipmentReady } from "./equipment.mjs";
import { basePhysical, planContainer, requireEmptyContainer, writeInventory } from "./inventory.mjs";
import { canAuthorItem } from "./item-authority.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { appendProfileTemplate, planProfiles } from "./profile-authoring.mjs";
import { moduleId, platformState } from "./profiles.mjs";
import { qualityList } from "./qualities.mjs";
import { itemDescription } from "./inventory-popovers.mjs";
import { normalizeTapDefinition, tapDefinition, tapLocation, tapMount, tapRanges } from "./tap-data.mjs";

const flag = key => `flags.${moduleId}.${key}`;
const categoryOrder = ["ammo", "attachment", "consumable", "container"];
const tapCategories = ["tap", "firewall", "engrams", "subscriptions"];
const tapLocationCategory = { tap: "tap", firewall: "firewall", core: "engrams", storage: "subscriptions" };
const tapFields = ["capacity", "firewall", "range", "bonus", "ams", "neuralArmor"];
const baseStats = ["soak", "defence", "hardpoints"];
export const categoryLabels = {
  weapon: "Оружие", armour: "Броня", gear: "Снаряжение", augment: "Аугмент",
  ammo: "Патроны", attachment: "Обвес", consumable: "Расходник", container: "Контейнер",
  tap: "TAP", firewall: "Файервол", engrams: "Энграммы", subscriptions: "Подписки",
};

export function workshopCategories(item) {
  if (item.type === "weapon") return ["weapon", "consumable"];
  if (item.type === "armour") return ["armour"];
  if (augmentData(item)) return ["augment"];
  if (basePhysical(item).backpack) return ["container"];
  const state = platformState(item);
  const apparel = inventoryClothing(item, state, basePhysical(item));
  return item.type === "itemattachment" ? ["attachment"]
    : [...(apparel ? ["armour"] : []), "gear", ...categoryOrder, ...(state?.profiles.length ? ["weapon"] : tapCategories)];
}

function savedCategories(item) {
  if (item.type !== "gear" || augmentData(item)) return [];
  const previous = categoryOrder.filter(key => key === "container" ? basePhysical(item).container : item.getFlag(moduleId, key));
  const tap = tapLocationCategory[tapLocation(item.getFlag(moduleId, "tap")?.kind)];
  return tap ? [...previous, tap] : previous;
}

function defaultCategory(item) {
  if (item.type === "weapon" && consumable(item)) return "consumable";
  return savedCategories(item)[0] ?? workshopCategories(item)[0];
}

function readProfiles(item, state) {
  return state?.profiles.filter(profile => !profile.providedBy).map(({ loaded, ammoState, ...profile }) => profile)
    ?? (item.type === "weapon" ? appendProfileTemplate(item, { profiles: [] }, "native").profiles : []);
}

export function workshopRevision(item) {
  const inventory = basePhysical(item);
  return JSON.stringify([platformState(item), ...categoryOrder.slice(0, 3).map(key => item.getFlag(moduleId, key)),
    item.getFlag(moduleId, "tap"), tapMount(item),
    inventory.container, inventory.backpack, augmentData(item), ...baseStats.map(key => item.system[key]?.value)]);
}

function descriptionDraft(item) {
  const native = item.system.description;
  const raw = typeof native === "string" ? native : native?.value ?? "";
  return { name: item.name, raw, description: globalThis.document ? itemDescription(item, document) : raw };
}

function readTapDraft(item) {
  const loaded = tapDefinition(item);
  const location = tapLocation(loaded?.kind);
  return {
    tap: { capacity: 4, firewall: "", range: "", ...(location === "tap" ? loaded : {}) },
    firewall: { bonus: 0, ...(location === "firewall" ? loaded : {}) },
    engrams: { kind: "program", ams: 1, neuralArmor: 0, ...(location === "core" ? loaded : {}) },
    subscriptions: { kind: location === "storage" ? loaded.kind : "subscription", ...descriptionDraft(item) },
  };
}

export function draftWorkshop(item, makeId = () => foundry.utils.randomID()) {
  const state = platformState(item);
  const visual = weaponVisual(item, state);
  const inventory = basePhysical(item);
  const profiles = readProfiles(item, state);
  const attachment = item.getFlag(moduleId, "attachment");
  return structuredClone({
    category: defaultCategory(item),
    current: defaultCategory(item),
    savedCategories: savedCategories(item),
    profiles,
    activeId: state?.activeId ?? profiles[0]?.id ?? null,
    armourQualities: state?.armourQualities ?? [],
    visual: { family: visual.family, kind: state?.workbench?.kind ?? "", baseImage: state?.workbench?.baseImage ?? "",
      nativeArmour: item.type === "armour" },
    stats: Object.fromEntries(baseStats.map(key => [key,
      Number(item.system[key]?.value ?? (key === "hardpoints" ? visual.hardpoints : 0))])),
    tapSettings: readTapDraft(item),
    ammo: ammunition(item) ?? { family: "", damageBonus: 0, reloadUnits: 1, effects: {} },
    attachment: { hardpoints: 0, profiles: [], ...attachment,
      legacyCategory: attachment && !attachmentCategory(attachment) ? (attachment.category ?? attachment.slot) : null,
      category: attachmentCategory(attachment)?.key ?? "" },
    consumable: consumable(item) ?? { mode: "manual", units: 1, key: "", label: "", stacking: "refresh", duration: { value: 1, unit: "rounds" } },
    container: inventory.container ?? (inventory.backpack ? null : {
      id: makeId(), kind: "case", accessTier: "closed", sections: [{ id: makeId(), label: "Основная", w: 2, h: 2 }],
      nesting: { maxDepth: 0, allowKinds: [] },
    }),
    revision: workshopRevision(item),
  });
}

export function replacedCategories(draft) {
  if (draft.category === draft.current || !["gear", ...categoryOrder, ...tapCategories].includes(draft.category)) return [];
  return draft.savedCategories.filter(key => key !== draft.category);
}

export function profileFormError(message, field) {
  const error = new Error(message);
  error.field = field;
  return error;
}

const list = value => Array.isArray(value) ? value : String(value ?? "").split(",").map(entry => entry.trim()).filter(Boolean);

function integer(value, key, min) {
  const number = Number(value);
  if (value === "" || !Number.isSafeInteger(number) || (min != null && number < min)) {
    throw profileFormError(min == null ? "Укажи целое число." : `Укажи целое число от ${min}.`, key);
  }
  return number;
}

export function workshopProfiles(profiles) {
  const ids = new Set();
  return profiles.map((profile, index) => {
    try {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(profile.id) || ids.has(profile.id)) {
        throw profileFormError("Внутренний ID должен быть уникальным и содержать только строчные латинские буквы, цифры и дефисы.", "profile.id");
      }
      ids.add(profile.id);
      if (!profile.label?.trim()) throw profileFormError("Укажи название профиля.", "profile.label");
      if (!profile.skill?.trim()) throw profileFormError("Выбери навык.", "profile.skill");
      let magazine = profile.magazine;
      if (magazine) {
        if (!magazine.family?.trim()) throw profileFormError("Укажи название калибра магазина.", "profile.magazine.family");
        magazine = { ...magazine, family: familyKey(magazine.family), capacity: magazine.tracking === "narrative"
          ? 1 : integer(magazine.capacity, "profile.magazine.capacity", 1) };
      }
      return { ...profile, label: profile.label.trim(), damage: integer(profile.damage, "profile.damage"),
        critical: integer(profile.critical, "profile.critical", 0), qualities: qualityList(list(profile.qualities)),
        ...(magazine ? { magazine } : {}) };
    } catch (error) {
      error.profileIndex = index;
      throw error;
    }
  });
}

function planPlatform(item, draft, change, profiles = draft.profiles) {
  const next = planProfiles(item, { activeId: draft.activeId, profiles: workshopProfiles(profiles),
    armourQualities: qualityList(list(draft.armourQualities)) });
  if (draft.category === "armour" || draft.category === "weapon") {
    const apparel = draft.category === "armour" && draft.visual.nativeArmour === false;
    const hardpoints = apparel ? integer(draft.stats.hardpoints, "stats.hardpoints", 0) : undefined;
    if (apparel && hardpoints < attachmentBudget(weaponVisual(item, next), next.workbench?.installed ?? []).used) {
      throw profileFormError("Сначала сними часть установленных обвесов.", "stats.hardpoints");
    }
    next.workbench = planWeaponVisual(item, next, { ...draft.visual, hardpoints });
  }
  const system = { ...item.system, itemmodifier: item.system.itemmodifier };
  for (const key of draft.category === "armour" ? baseStats : draft.category === "weapon" ? ["hardpoints"] : []) {
    if (!item.system[key]) continue;
    const value = integer(draft.stats[key], `stats.${key}`, 0);
    if (Number(item.system[key].value) === value) continue;
    if (key === "hardpoints" && value < attachmentBudget(weaponVisual(item, next), next.workbench?.installed ?? []).used) {
      throw profileFormError("Сначала сними часть установленных обвесов.", "stats.hardpoints");
    }
    change[`system.${key}.value`] = value;
    system[key] = { ...item.system[key], value };
  }
  change[flag("weapon")] = next;
  change[qualityProjectionPath] = qualityProjection({ type: item.type, img: item.img, system }, next, { ready: equipmentReady(item) });
}

function planSections(container) {
  return {
    ...container,
    sections: container.sections.map(section => ({
      ...section, w: integer(section.w, "section.w", 1), h: integer(section.h, "section.h", 1),
      ...Object.fromEntries(["acceptsAny", "acceptsAll", "rejectsAny"].filter(key => section[key] != null)
        .map(key => [key, list(section[key])])),
    })),
    nesting: { ...container.nesting, maxDepth: integer(container.nesting?.maxDepth ?? 0, "container.nesting.maxDepth", 0),
      allowKinds: list(container.nesting?.allowKinds) },
  };
}

function planTapSettings(item, draft, change) {
  const category = draft.category;
  const settings = draft.tapSettings[category];
  const field = key => `tapSettings.${category}.${key}`;
  let data;
  if (category === "tap") {
    if (settings.range && !Object.hasOwn(tapRanges, settings.range)) throw profileFormError("Выбери дальность TAP.", field("range"));
    data = { kind: "tap", capacity: integer(settings.capacity, field("capacity"), 0),
      firewall: settings.firewall == null || settings.firewall === "" ? null : integer(settings.firewall, field("firewall"), 0),
      range: settings.range || null };
  } else if (category === "firewall") {
    data = { kind: "firewall", bonus: integer(settings.bonus, field("bonus"), 0) };
  } else if (category === "engrams") {
    data = { kind: settings.kind, ams: integer(settings.ams, field("ams"), 1),
      neuralArmor: integer(settings.neuralArmor, field("neuralArmor"), 0) };
  } else {
    data = { kind: settings.kind };
    const name = settings.name?.trim();
    if (!name) throw profileFormError("Укажи название.", field("name"));
    const current = descriptionDraft(item);
    if (current.raw !== settings.raw) throw new Error("Описание предмета изменилось. Открой мастерскую заново.");
    if (name !== current.name) change.name = name;
    if (settings.description !== current.description) {
      const description = String(settings.description).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", "<br>");
      change[typeof item.system.description === "object" && item.system.description ? "system.description.value" : "system.description"] = description;
    }
  }
  if (tapLocationCategory[tapLocation(data.kind)] !== category || !normalizeTapDefinition(data)) {
    throw profileFormError("Выбери поддерживаемый тип предмета.", field("kind"));
  }
  const old = item.getFlag(moduleId, "tap") ?? {};
  change[flag("tap")] = { ...data, ...Object.fromEntries(tapFields
    .filter(key => Object.hasOwn(old, key) && !Object.hasOwn(data, key)).map(key => [`-=${key}`, null])) };
}

export function planWorkshopUpdate(item, user, draft, approveReplacement = false) {
  if (!canAuthorItem(item, user) || !workshopCategories(item).includes(draft.category)) {
    throw new Error("Предмет или эта категория недоступны для записи.");
  }
  if (workshopRevision(item) !== draft.revision) throw new Error("Предмет изменился. Открой мастерскую заново, чтобы сверить правки.");
  const change = {};
  const replacing = replacedCategories(draft);
  if (replacing.length && !approveReplacement) throw new Error("Подтверди замену настроек категории.");
  if (tapMount(item)) throw new Error("Сначала верни предмет из TAP в инвентарь.");
  for (const category of replacing) {
    if (category === "container") {
      requireEmptyContainer(item);
      change[`${flag("inventory")}.container`] = null;
    } else if (tapCategories.includes(category)) {
      if (!tapCategories.includes(draft.category)) change[flag("-=tap")] = null;
    } else change[flag(`-=${category}`)] = null;
  }
  switch (draft.category) {
    case "tap":
    case "firewall":
    case "engrams":
    case "subscriptions":
      planTapSettings(item, draft, change);
      break;
    case "weapon":
    case "armour":
      planPlatform(item, draft, change);
      break;
    case "ammo":
      if (!draft.ammo.family?.trim()) throw profileFormError("Укажи название общего калибра.", "ammo.family");
      change[flag("ammo")] = planAmmoDefinition(item, draft.ammo.family, integer(draft.ammo.damageBonus, "ammo.damageBonus"), {
        ammoKey: draft.ammo.ammoKey, reloadUnits: integer(draft.ammo.reloadUnits, "ammo.reloadUnits", 1),
        addQualities: list(draft.ammo.effects?.addQualities), removeQualities: list(draft.ammo.effects?.removeQualities), replacing,
      });
      break;
    case "attachment": {
      change[flag("attachment")] = planAttachment(item, { ...draft.attachment,
        profiles: workshopProfiles(draft.attachment.profiles ?? []) }, replacing);
      break;
    }
    case "consumable": {
      const { mode, duration } = draft.consumable;
      const config = { ...draft.consumable, units: integer(draft.consumable.units, "consumable.units", 1) };
      if (mode === "effect" && duration?.unit !== "none") config.duration = { ...duration,
        value: integer(duration?.value, "consumable.duration.value", 1) };
      if (mode === "attack") {
        if (!draft.profiles.length) throw profileFormError("Добавь профиль атаки.", "profile.label");
        planPlatform(item, draft, change);
      }
      change[flag("consumable")] = planConsumable(item, config, replacing);
      break;
    }
    case "container":
      if (draft.container) change[flag("inventory")] = planContainer(item, planSections(draft.container), replacing);
      break;
  }
  return change;
}

export function saveWorkshop(item, draft, approveReplacement) {
  return writeInventory(() => {
    const change = planWorkshopUpdate(item, game.user, draft, approveReplacement);
    return Object.keys(change).length ? item.update(change) : item;
  });
}
