import { augmentEffects } from "./augments.mjs";
import { augmentSlots, equippedPath } from "./augment-state.mjs";
import { canPlace, footprint, pockets } from "./grid.mjs";
import { basePhysical, physical, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";
import { isGridSize, validInventory, validWeaponState } from "./schema.mjs";
import { containerSurfaces, personalSurface, validateContainer } from "./containers.mjs";
import { qualityList } from "./qualities.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { isPrimarySlot, loadout, normalizeEquipmentSlot, primaryCapacity, primaryCost, primarySlot,
  retiredEquipmentSlots, suitableSlots } from "./equipment.mjs";

export const cmMigrationId = `${moduleId}.cm-data.v1`;
const legacyScope = "cm-core";
const currentSchema = { inventory: 5, equipment: 3, armoury: 1, augmetics: 1 };
const supportedPhysical = new Set(["weapon", "armour", "gear", "itemattachment"]);
const profileId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const text = value => typeof value === "string" && value.trim();
const list = value => Array.isArray(value) ? value : [];
const skillIdentity = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const flagPath = key => `flags.${moduleId}.${key}`;
const empty = value => value == null || value === 0 || value === "" || (Array.isArray(value) && value.length === 0);

export function readLegacy(document) {
  const legacy = document?.flags?.[legacyScope];
  if (!legacy) return null;
  const source = structuredClone(legacy);
  const old = source.equipment;
  if (old && typeof old === "object" && !Array.isArray(old) && !Array.isArray(old.primary?.itemIds)) {
    const slots = old.slots ?? {};
    const itemIds = [slots.weaponSlot1, slots.weaponSlot2, slots.backWeapon].filter(text);
    old.primary = { itemIds: [...new Set(itemIds)] };
  }
  return source;
}

function sourceVersion(source, field) {
  return Number(source?.schemaVersion?.[field] ?? source?.[field]?.schemaVersion ?? 1);
}

function supportedVersion(source, field) {
  const version = sourceVersion(source, field);
  return Number.isInteger(version) && version > 0 && version <= currentSchema[field];
}

function skillKey(actor, requested) {
  if (!actor || Object.hasOwn(actor.system?.skills ?? {}, requested)) return requested;
  const identity = skillIdentity(requested);
  return Object.entries(actor.system?.skills ?? {}).find(([key, skill]) =>
    [key, skill.value, skill.name, skill.label].some(value => skillIdentity(value) === identity))?.[0] ?? null;
}

function damageBonus(effects = {}) {
  const { damage = 0, addPool, ...other } = effects ?? {};
  return Number.isSafeInteger(damage) && Object.values(other).every(empty)
    && Object.values(addPool ?? {}).every(empty) ? damage : null;
}

function convertAmmoDefinition(definition) {
  if (!definition || definition.enabled === false || Number(definition.schemaVersion ?? 1) !== 1) return null;
  const bonus = damageBonus(definition.effects);
  return text(definition.ammoType) && bonus !== null && Number(definition.reloadUnits ?? 1) === 1
    ? { family: text(definition.ammoType).toLowerCase(), damageBonus: bonus } : null;
}

function itemIdFromUuid(actor, uuid) {
  if (!actor || typeof uuid !== "string" || !uuid.startsWith(`${actor.uuid}.Item.`)) return null;
  const id = uuid.slice(actor.uuid.length + 6);
  return actor.items.get(id)?.uuid === uuid ? id : null;
}

function convertMagazine(profile, actor) {
  const ammo = profile.ammo;
  if (!ammo || !ammo.tracking || ammo.tracking === "none") return {};
  const family = text(ammo.ammoType)?.toLowerCase?.();
  const narrative = ammo.tracking === "narrative";
  if (narrative && family) {
    const magazine = { family, capacity: 1, tracking: "narrative" };
    const ready = (ammo.state ?? "loaded") === "loaded";
    const damage = damageBonus(ammo.loadedAmmo?.snapshot?.effects);
    if (damage === null || Number(ammo.loadedAmmo?.reservation?.returnableUnits ?? 0) > 0) return null;
    return { magazine, ammoState: ammo.state, ...(ready ? { loaded: { rounds: 1,
      label: ammo.loadedAmmo?.label ?? family, damageBonus: damage } } : {}) };
  }
  const units = ammo.current ?? ammo.capacity;
  if (ammo.tracking !== "perShot" || !family || !Number.isSafeInteger(ammo.capacity) || ammo.capacity < 1
    || !Number.isSafeInteger(units) || units < 0 || units > ammo.capacity
    || !Number.isSafeInteger(ammo.consumePerShot ?? 1) || (ammo.consumePerShot ?? 1) < 1
    || (ammo.reload?.source ?? "inventory") !== "inventory" || ammo.reload?.enabled === false
    || list(ammo.reload?.compatibleTags).some(tag => skillIdentity(tag) !== skillIdentity(`ammo:${family}`))) return null;

  const magazine = { family, capacity: ammo.capacity, ...(ammo.consumePerShot > 1 ? { consumePerShot: ammo.consumePerShot } : {}) };
  const status = ammo.state ? { ammoState: ammo.state } : {};
  if (!units) return { magazine, ...status };
  const old = ammo.loadedAmmo;
  const bonus = damageBonus(old?.snapshot?.effects);
  const reserve = old?.reservation;
  const sources = list(reserve?.sources);
  if ((old?.snapshot?.ammoType && String(old.snapshot.ammoType).toLowerCase() !== family)
    || bonus === null || (reserve?.returnableUnits > 0 && reserve.returnableUnits !== units)) return null;

  const label = old?.label || family;
  if (!reserve?.returnableUnits) return { magazine, ...status, loaded: { rounds: units, label, damageBonus: bonus } };
  const reserves = (sources.length ? sources : [reserve]).flatMap(source => {
    const rounds = source.returnableUnits;
    if (!Number.isSafeInteger(rounds) || rounds <= 0) return [];
    const sourceId = itemIdFromUuid(actor, source.sourceItemUuid ?? old?.sourceItemUuid);
    const sourceItem = sourceId ? actor.items.get(sourceId) : null;
    const oldSize = source.sourceItemData?.flags?.[legacyScope]?.inventory?.physical;
    const knownSize = sourceItem?.flags?.[legacyScope]?.inventory?.physical;
    const w = oldSize?.width ?? knownSize?.width ?? 1;
    const h = oldSize?.height ?? knownSize?.height ?? 1;
    if (!isGridSize(w) || !isGridSize(h)) return [];
    return [{ rounds, label: sourceItem?.name ?? source.sourceItemData?.name ?? label,
      sourceId, sourceActorUuid: actor?.uuid ?? null,
      img: sourceItem?.img ?? source.sourceItemData?.img ?? "icons/svg/item-bag.svg", size: { w, h } }];
  });
  if (reserves.reduce((sum, source) => sum + source.rounds, 0) !== units) return null;
  return { magazine, ...status, loaded: { ...reserves[0], rounds: units, label, damageBonus: bonus, family, sources: reserves } };
}

function convertWeapon(item, actor, old) {
  if (!supportedPhysical.has(item.type) || (!list(old.profiles).length && !list(old.armourQualities).length)) return null;
  const seen = new Set();
  const profiles = [];
  for (const profile of list(old.profiles)) {
    if (!profile || !profileId.test(profile.id ?? "") || seen.has(profile.id)) return null;
    seen.add(profile.id);
    const skill = text(profile.skill) && skillKey(actor, profile.skill);
    const ammo = convertMagazine(profile, actor);
    if (!skill || !ammo || !Number.isSafeInteger(profile.crit) || profile.crit < 1
      || !Number.isSafeInteger(profile.damage)
      || profile.sourceAttachmentCmId || profile.profileKind === "attachment") return null;
    profiles.push({ id: profile.id, label: text(profile.label) || profile.id,
      skill, damage: profile.damage, critical: profile.crit, ...ammo,
      ...(profile.range ? { range: profile.range } : {}),
      ...(list(profile.qualities).length ? { qualities: qualityList(profile.qualities) } : {}),
      ...(profile.damageCharacteristic ? { damageCharacteristic: profile.damageCharacteristic } : {}),
      ...(profile.hands?.required ? { hands: profile.hands.required } : {}),
    });
  }
  const state = { profiles, activeId: seen.has(old.activeProfileId) ? old.activeProfileId : profiles[0]?.id ?? null,
    ...(list(old.armourQualities).length ? { armourQualities: qualityList(old.armourQualities) } : {}) };
  return validWeaponState(state) ? state : null;
}

function geometry(item, source) {
  if (!supportedPhysical.has(item.type) || source.managed === false) return null;
  const w = source.physical?.width ?? 1;
  const h = source.physical?.height ?? 1;
  return isGridSize(w) && isGridSize(h) ? { w, h } : null;
}

function bagGeometry(item, passport) {
  const container = passport.container;
  if (!container || container.kind !== "backpack" || container.sections?.length !== 1 || passport.placement) return null;
  const [section] = container.sections;
  if (!isGridSize(section.w) || !isGridSize(section.h) || !text(section.id)
    || [section.acceptsAny, section.acceptsAll, section.rejectsAny].some(list => list?.length)) return null;
  return { id: text(container.instanceId) || `cm-${item.id}`, w: section.w, h: section.h };
}

function orderedPlacement(a, b) {
  const age = claim => Number.isFinite(claim?.at) && text(claim?.id) ? claim.at : -1;
  const left = a.legacy.inventory?.placement?.claim;
  const right = b.legacy.inventory?.placement?.claim;
  return age(left) - age(right) || String(left?.id ?? "").localeCompare(String(right?.id ?? ""))
    || a.item.id.localeCompare(b.item.id);
}

function place(old, surfaces) {
  if (!old || !Number.isInteger(old.x) || !Number.isInteger(old.y)) return null;
  let key;
  if (old.parent?.kind === "root" && old.parent.id === "pockets" && /^p[1-4]$/.test(old.sectionId)) {
    key = `pocket-${old.sectionId.slice(1)}`;
  }
  if (old.parent?.kind === "root" && old.parent.id === "personal") key = personalSurface.id;
  if (old.parent?.kind === "container" && surfaces.get(old.parent.id)?.oldSection === old.sectionId) {
    key = old.parent.id;
  }
  if (old.parent?.kind === "container" && surfaces.has(`${old.parent.id}/${old.sectionId}`)) {
    key = `${old.parent.id}/${old.sectionId}`;
  }
  return key && surfaces.has(key) ? { surface: key, x: old.x, y: old.y, rotated: Boolean(old.rotated) } : null;
}

function inventoryUpdates(records, all, actorData, report, actor) {
  const inventory = new Map();
  const surfaces = new Map([...pockets, ...(actor?.type === "character" ? [personalSurface] : [])]
    .map(pocket => [pocket.id, { ...pocket, occupants: [] }]));
  let worn = all.some(item => item.flags?.[moduleId]?.inventory?.worn);
  for (const item of all) {
    const existing = item.flags?.[moduleId]?.inventory;
    if (existing?.container) {
      for (const surface of containerSurfaces(item, existing)) surfaces.set(surface.id, surface);
      continue;
    }
    if (!existing?.backpack) continue;
    const { backpack } = existing;
    const old = item.flags?.[legacyScope]?.inventory?.container;
    const oldSection = old?.instanceId === backpack.id && old.sections?.length === 1 ? old.sections[0].id : null;
    surfaces.set(backpack.id, { ...backpack, oldSection, occupants: [] });
  }

  for (const { item, legacy } of records) {
    const old = legacy.inventory;
    if (!old || item.flags?.[moduleId]?.inventory) continue;
    const size = supportedVersion(legacy, "inventory") && geometry(item, old);
    if (!size) {
      report(item, "inventory", "Физический паспорт или версия не поддерживается.");
      continue;
    }
    if (old.container) {
      const backpack = bagGeometry(item, old);
      if (!backpack) {
        const { kind, sections, accessTier, nesting } = old.container;
        const config = {
          id: text(old.container.instanceId) || `cm-${item.id}`, kind, sections: list(sections), nesting,
          accessTier: accessTier ?? (["rig", "bandolier"].includes(kind) ? "quick" : "closed"),
        };
        try {
          validateContainer(config);
          const fitted = { ...size, container: config, placement: null };
          const available = containerSurfaces(item, fitted);
          if (available.some(surface => surfaces.has(surface.id))) throw new Error("Повтор ID контейнера.");
          for (const surface of available) surfaces.set(surface.id, surface);
          inventory.set(item.id, fitted);
        } catch (error) {
          report(item, "inventory", error.message);
        }
        continue;
      }
      if (surfaces.has(backpack.id)) {
        report(item, "inventory", "Контейнер требует миграции его исходной структуры.");
        continue;
      }
      const equipped = supportedVersion(actorData, "equipment") && actorData?.equipment?.slots?.back === item.id;
      if (equipped && worn) report(item, "equipment", "Слот рюкзака уже занят. Рюкзак импортирован снятым.");
      surfaces.set(backpack.id, { ...backpack, oldSection: old.container.sections[0].id, occupants: [] });
      inventory.set(item.id, { ...size, backpack, worn: equipped && !worn, placement: null });
      worn ||= equipped;
    } else {
      inventory.set(item.id, { ...size, placement: null,
        ...(list(old.tags).length ? { tags: structuredClone(old.tags) } : {}),
        ...(old.stack?.enabled && old.stack.key && old.stack.max > 1 ? { stack: structuredClone(old.stack) } : {}),
      });
    }
  }

  for (const item of all) {
    if (!item.flags?.[moduleId]?.inventory) continue;
    const data = physical(item);
    const position = data.placement;
    if (position && !data.backpack) {
      surfaces.get(position.surface)?.occupants.push({ id: item.id, ...position, ...footprint(data, position.rotated) });
    }
  }

  for (const { item, legacy } of records) {
    const data = inventory.get(item.id);
    const old = legacy.inventory?.placement;
    if (!data || data.backpack || !old) continue;
    const position = place(old, surfaces);
    if (position) {
      const surface = surfaces.get(position.surface);
      const box = { id: item.id, ...position, ...footprint(data, position.rotated) };
      if (canPlace(surface, surface.occupants, box)) {
        surface.occupants.push(box);
        data.placement = position;
        continue;
      }
    }
    report(item, "placement", "Исходная клетка недоступна. Предмет окажется вне сетки, исходное размещение сохранено.");
  }
  return inventory;
}

function appendAugment({ item, legacy }, actorData, inventory, changes, effects, report) {
  if (legacy.augmetics?.itemKind !== "implant" || item.flags?.[moduleId]?.augment) return;
  const slots = actorData?.augmetics?.slots ?? {};
  const installed = augmentSlots.filter(({ id }) => list(slots[id]).includes(item.id)).map(({ id }) => id);
  const allowed = augmentSlots.filter(({ id }) => list(legacy.augmetics.allowedSlots).includes(id)).map(({ id }) => id);
  const slot = installed[0] ?? (allowed.length === 1 ? allowed[0] : null);
  if (!supportedVersion(legacy, "augmetics") || item.type !== "gear" || !slot || installed.length > 1
    || inventory?.backpack || Number(item.system.quantity?.value ?? 1) !== 1) {
    report(item, "augmetics", "Нужен выбор одного слота или разбор исходной установки.");
    return;
  }
  const enabled = installed.length === 1;
  const data = inventory ?? basePhysical(item);
  changes[flagPath("augment")] = { slot, installed: enabled, returnPlacement: enabled ? data.placement ?? null : null };
  changes[equippedPath] = enabled;
  if (enabled && data.placement) changes[flagPath("inventory")] = { ...data, placement: null };
  const toggles = augmentEffects(item).filter(effect => effect.disabled === enabled)
    .map(effect => ({ _id: effect.id, disabled: !enabled }));
  if (toggles.length) effects.push({ itemId: item.id, updates: toggles });
}

function addEquipmentUpdates(actor, actorData, itemUpdates, report) {
  const legacy = actorData?.equipment;
  if (!actor || !legacy || !supportedVersion(actorData, "equipment")) return;
  const occupied = loadout(actor);
  const primaryIds = list(legacy.primary?.itemIds);
  const proposed = primaryIds.map((id, i) => [primarySlot(i), id, true]);
  const capacity = primaryCapacity(actor);
  let used = [...occupied].filter(([slot]) => isPrimarySlot(slot)).reduce((total, [, item]) => total + primaryCost(item), 0);
  proposed.push(...Object.entries(legacy.slots ?? {}).filter(([slot]) => !["weaponSlot1", "weaponSlot2", "backWeapon"].includes(slot))
    .map(([slot, id]) => [normalizeEquipmentSlot(slot), id, false]));
  const seen = new Set();
  for (const [slot, id, primary] of proposed) {
    if (!id) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const item = actor.items.get(id);
    if (!item || !slot) {
      report(actor, "equipment", `Исходный предмет ${id} или его слот требует ручной сверки.`);
      continue;
    }
    const previous = item.flags?.[moduleId]?.inventory;
    if (previous && (Object.hasOwn(previous, "equippedSlot") || Object.hasOwn(previous, "worn") || previous.placement)) continue;
    const entry = itemUpdates.find(row => row._id === id) ?? { _id: id };
    if (entry[flagPath("augment")]?.installed) continue;
    const next = entry[flagPath("inventory")] ?? basePhysical(item);
    const draft = { type: item.type, system: item.system, actor: item.actor, uuid: item.uuid, flags: item.flags, getFlag: (scope, key) => key === "inventory" ? next
      : key === "weapon" && entry[flagPath("weapon")] ? entry[flagPath("weapon")] : item.getFlag(scope, key) };
    if (retiredEquipmentSlots.includes(slot)) continue;
    const incompatible = !suitableSlots(draft).includes(primary ? "primary" : slot);
    if (primary && used + primaryCost(draft) > capacity) {
      report(item, "equipment", `Исходный предмет выходит за лимит Primary ${capacity}.`);
      continue;
    }
    if (incompatible || occupied.has(slot)) {
      report(item, "equipment", `Слот ${slot} занят или несовместим с профилем.`);
      continue;
    }
    occupied.set(slot, draft);
    if (primary) used += primaryCost(draft);
    const worn = ["backpack", "rig", "belt"].includes(slot) && Boolean(next.backpack || next.container);
    entry[flagPath("inventory")] = { ...next, equippedSlot: slot, worn, placement: null };
    if (item.system && typeof item.system === "object") entry[equippedPath] = true;
    if (!itemUpdates.includes(entry)) itemUpdates.push(entry);
  }
}

export function planCmData(document) {
  if (!["Actor", "Item"].includes(document?.documentName) || (document.documentName === "Item" && document.actor)) {
    throw new TypeError("Выбери Actor или отдельный Item. Встроенные предметы мигрируют вместе с Actor.");
  }
  const actor = document.documentName === "Actor" ? document : null;
  const actorData = readLegacy(actor);
  const all = actor ? Array.from(actor.items) : [document];
  const records = all.map(item => ({ item, legacy: readLegacy(item) })).filter(row => row.legacy)
    .sort(orderedPlacement);
  const issues = [];
  const report = (doc, area, message) => issues.push({ uuid: doc.uuid, area, message });
  const inventory = inventoryUpdates(records, all, actorData, report, actor);
  const itemUpdates = [];
  const effectUpdates = [];

  for (const record of records) {
    const { item, legacy } = record;
    const next = { _id: item.id };
    const placement = inventory.get(item.id);
    if (validInventory(placement)) next[flagPath("inventory")] = placement;
    const old = legacy.armoury;
    if ((old?.profiles?.length || old?.armourQualities?.length) && !item.flags?.[moduleId]?.weapon) {
      const weapon = supportedVersion(legacy, "armoury") && convertWeapon(item, actor, old);
      if (weapon) next[flagPath("weapon")] = weapon;
      else report(item, "profiles", "Профили используют неподдерживаемые параметры. Сохранены в исходном формате.");
    }
    if (old?.ammoDefinition?.enabled !== false && old?.ammoDefinition && !item.flags?.[moduleId]?.ammo) {
      const ammo = item.type === "gear" && convertAmmoDefinition(old.ammoDefinition);
      if (ammo) next[flagPath("ammo")] = ammo;
      else report(item, "ammo", "Определение боеприпаса требует исходных правил.");
    }
    const use = legacy.inventory?.use;
    const mode = use?.mode === "none" ? null : use?.mode ?? (use?.consumeOnUse ? "manual" : null);
    if (["attack", "effect", "manual"].includes(mode) && !item.flags?.[moduleId]?.consumable) {
      const duration = use.effect?.duration;
      next[flagPath("consumable")] = {
        mode, units: Math.max(1, Number(use.consumeQuantity) || 1), key: "",
        label: use.effect?.label || item.name, stacking: use.effect?.stackMode ?? "refresh",
        ...(duration ? { duration: { value: duration.value, unit: duration.unit ?? duration.units ?? "none" } } : {}),
      };
    }
    if (actor) appendAugment(record, actorData, placement, next, effectUpdates, report);
    if (Object.keys(next).length > 1) itemUpdates.push(next);
  }
  addEquipmentUpdates(actor, actorData, itemUpdates, report);
  if (actorData?.inventory?.stash) report(actor, "storage", "Исходный схрон сохранён. Публикация доступа требует явной команды ГМ.");
  return { itemUpdates, effectUpdates, issues };
}

export const cmMigration = Object.freeze({
  plan: planCmData,
  apply(document, plan) {
    return writeInventory(async () => {
      // Re-read after acquiring the same queue that inventory mutations use.
      Object.assign(plan, planCmData(document));
      const { itemUpdates, effectUpdates } = plan;
      if (!itemUpdates.length) return 0;
      for (const update of itemUpdates) {
        const platform = update[flagPath("weapon")];
        if (platform) {
          const item = document.documentName === "Item" ? document : document.items.get(update._id);
          update[qualityProjectionPath] = qualityProjection(item, platform,
            { ready: update[equippedPath] ?? Boolean(item.system?.equippable?.equipped) });
        }
      }
      if (document.documentName === "Item") {
        const { _id, ...update } = itemUpdates[0];
        const item = await document.update(update);
        if (!item) throw new Error("Foundry отклонил обновление предмета миграции.");
        return 1;
      }
      if (!effectUpdates.length) {
        const items = await document.updateEmbeddedDocuments("Item", itemUpdates);
        if (items?.length !== itemUpdates.length) throw new Error("Foundry отклонил обновление предметов миграции.");
        return items.length;
      }
      const result = await foundry.documents.modifyBatch([
        { action: "update", documentName: "Item", parent: document, updates: itemUpdates },
        ...effectUpdates.map(({ itemId, updates }) =>
          ({ action: "update", documentName: "ActiveEffect", parent: document.items.get(itemId), updates })),
      ]);
      if (result?.[0]?.length !== itemUpdates.length || effectUpdates.some(({ updates }, index) =>
        result[index + 1]?.length !== updates.length)) throw new Error("Foundry отклонил пакет миграции.");
      return itemUpdates.length;
    });
  },
});
