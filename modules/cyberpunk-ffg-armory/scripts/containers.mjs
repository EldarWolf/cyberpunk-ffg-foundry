import { gridGeometry } from "./grid.mjs";

export const personalSurface = Object.freeze({ id: "personal", label: "Личный инвентарь", w: 5, h: 4 });
export const containerKinds = Object.freeze(["backpack", "rig", "bandolier", "case", "pouch"]);

export function containerData(data) {
  if (data.container) return data.container;
  if (!data.backpack) return null;
  const { id, w, h, mask } = data.backpack;
  return { id, kind: "backpack", frame: true, sections: [{ id, w, h, ...(mask ? { mask } : {}), label: "" }],
    accessTier: "deep", open: true };
}

export function sectionSurfaceId(container, section) {
  return container.frame ? section.id : `${container.id}/${section.id}`;
}

export function containerSurfaces(item, data) {
  const box = containerData(data);
  return box ? box.sections.map(section => ({
    ...section, id: sectionSurfaceId(box, section),
    label: section.label ? `${item.name} · ${section.label}` : item.name,
    occupants: [], item, box, section,
  })) : [];
}

export function validateContainer(config) {
  const key = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
  if (!config || !key.test(config.id ?? "") || !containerKinds.includes(config.kind)
    || !["quick", "deep", "closed"].includes(config.accessTier) || !Array.isArray(config.sections) || !config.sections.length) {
    throw new Error("У контейнера должны быть тип, доступ и хотя бы одна секция.");
  }
  const ids = new Set();
  for (const section of config.sections) {
    if (!key.test(section.id ?? "") || ids.has(section.id)
      || ![section.w, section.h].every(value => Number.isInteger(value) && value >= 1 && value <= 16)
      || [section.acceptsAny, section.acceptsAll, section.rejectsAny].some(tags => tags != null
        && (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string" || !tag.trim())))) {
      throw new Error("У каждой секции нужны уникальный ID, размеры от 1 до 16 и списки тегов.");
    }
    gridGeometry(section);
    ids.add(section.id);
  }
  return config;
}

function parentOf(state, item) {
  return state.bySurface.get(state.physical.get(item.id)?.placement?.surface);
}

export function accessToSurface(state, surface) {
  const visited = new Set();
  const tiers = [];
  let current = surface;
  while (current?.item) {
    if (visited.has(current.item.id)) return { allowed: false, tier: "closed" };
    visited.add(current.item.id);
    tiers.push(current.box.accessTier);
    if (current.box.accessTier === "closed" && !current.box.open) return { allowed: false, tier: "closed" };
    current = parentOf(state, current.item);
  }
  const personal = current?.id === personalSurface.id;
  return { allowed: Boolean(surface), tier: personal || tiers.includes("deep") || tiers.includes("closed") ? "deep" : "quick",
    depth: visited.size + Number(personal) };
}

function ownedSectionsFor(state, itemId) {
  return state.containers.get(itemId) ?? [];
}

export function descendants(state, item) {
  const discovered = new Set([item.id]);
  const children = [];
  const parents = [item.id];
  for (const parent of parents) {
    const owned = new Set(ownedSectionsFor(state, parent).map(surface => surface.id));
    if (!owned.size) continue;
    for (const [id, data] of state.physical) {
      if (discovered.has(id) || !owned.has(data.placement?.surface)) continue;
      discovered.add(id);
      parents.push(id);
      children.push(state.items.get(id));
    }
  }
  return children;
}

export function validateStorageTarget(item, data, state, surface) {
  const access = accessToSurface(state, surface);
  if (!access.allowed) throw new Error("Сначала открой контейнер.");
  const carry = containerData(data);
  if (carry && access.depth) {
    if (surface.box?.id === carry.id) throw new Error("Контейнер нельзя вложить в себя.");
    if (access.depth >= 2 || surface.box?.nesting?.maxDepth === 0 || state.actorUuid === item.actor?.uuid
      && descendants(state, item).some(child => containerData(state.physical.get(child.id)))) {
      throw new Error("Допустим только один уровень вложенных контейнеров.");
    }
    const { allowKinds, maxItemSize } = surface.box?.nesting ?? {};
    if (allowKinds?.length && !allowKinds.includes(carry.kind)) throw new Error("Секция не принимает такой тип контейнера.");
    if (maxItemSize && (data.w > maxItemSize.w || data.h > maxItemSize.h)
      && (data.h > maxItemSize.w || data.w > maxItemSize.h)) throw new Error("Вложенный контейнер слишком велик.");
  }
  const tags = new Set([item.type, carry ? "container" : null, carry?.kind, ...(Array.isArray(data.tags) ? data.tags : [])]);
  const { acceptsAny, acceptsAll, rejectsAny } = surface?.section ?? {};
  if (acceptsAny?.length && !acceptsAny.some(tag => tags.has(tag))
    || acceptsAll?.some(tag => !tags.has(tag)) || rejectsAny?.some(tag => tags.has(tag))) {
    throw new Error("Эта секция не принимает предмет по тегам.");
  }
}

export function placementPrecedence(a, b) {
  const age = claim => Number.isFinite(claim?.at) ? claim.at : -1;
  const left = a.data.placement?.claim;
  const right = b.data.placement?.claim;
  return age(left) - age(right) || String(left?.id ?? "").localeCompare(String(right?.id ?? ""))
    || a.item.id.localeCompare(b.item.id);
}
