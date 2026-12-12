import { canPlace, footprint, gridGeometry, pockets } from "./grid.mjs";
import { geometryForBuild } from "./attachment-geometry.mjs";
import { moduleId, platformState } from "./profiles.mjs";
import { applyEquipmentUpdates, normalizeEquipmentSlot, planEquip, planIntakeEquip, primaryCost,
  retiredEquipmentSlots } from "./equipment.mjs";
import { augmentData, implantInstalled } from "./augment-state.mjs";
import { legacyVaultFootprint, storageSurface, storageSurfaceId } from "./storage.mjs";
import { accessToSurface, containerData, containerSurfaces, descendants, personalSurface, placementPrecedence,
  validateContainer, validateStorageTarget } from "./containers.mjs";
import { canAuthorItem } from "./item-authority.mjs";
import { tapMount } from "./tap-data.mjs";

const flagPath = `flags.${moduleId}.inventory`;
const physicalTypes = new Set(["gear", "weapon", "armour", "itemattachment"]);
let pendingWrite = Promise.resolve();
let routeGridPlacement;

export function writeInventory(operation) {
  const task = pendingWrite.then(operation);
  pendingWrite = task.catch(() => undefined);
  return task;
}

export function operationCount(operation) {
  return (operation.data ?? operation.updates ?? operation.ids).length;
}

export async function preflightInventoryBatch(operations, rejection) {
  const expected = operations.map(operationCount);
  const preview = operations.map(operation => ({
    ...operation, dryRun: true,
    ...(operation.data ? { data: structuredClone(operation.data) } : {}),
    ...(operation.updates ? { updates: structuredClone(operation.updates) } : {}),
    ...(operation.ids ? { ids: [...operation.ids] } : {}),
  }));
  await foundry.documents.modifyBatch(preview);
  if (preview.some((operation, i) => operationCount(operation) !== expected[i])) throw new Error(rejection);
  return expected;
}

export function physicalItem(item) {
  return physicalTypes.has(item?.type) && !implantInstalled(item) && !tapMount(item);
}

export function basePhysical(item) {
  const flag = item.getFlag(moduleId, "inventory") ?? legacyVaultFootprint(item);
  return { w: 1, h: 1, ...flag };
}

export function physical(item) {
  return geometryForBuild(basePhysical(item), platformState(item)?.workbench?.installed);
}

export function snapshot(actor, { omitted = [], resized, incoming = [] } = {}) {
  const entries = [...actor.items, ...incoming].filter(item => physicalItem(item) && !omitted.includes(item.id))
    .map(item => ({ item, data: resized?.id === item.id ? resized.data : physical(item) }));
  const storage = storageSurface(actor);
  const bySurface = new Map([...pockets, ...(actor.type === "character" ? [personalSurface] : []), ...(storage ? [storage] : [])]
    .map(surface => [surface.id, { ...surface, occupants: [] }]));
  const state = { actorUuid: actor.uuid, bySurface, containers: new Map(), loose: [], displaced: [],
    items: new Map(entries.map(({ item }) => [item.id, item])),
    physical: new Map(entries.map(({ item, data }) => [item.id, data])) };
  for (const { item, data } of entries) {
    const surfaces = containerSurfaces(item, data);
    if (!surfaces.length || surfaces.some(surface => bySurface.has(surface.id))) continue;
    state.containers.set(item.id, surfaces);
    for (const surface of surfaces) bySurface.set(surface.id, surface);
  }
  for (const { item, data } of entries.sort(placementPrecedence)) {
    if (retiredEquipmentSlots.includes(data.equippedSlot)) {
      state.loose.push(item);
      continue;
    }
    const surface = bySurface.get(data.placement?.surface);
    const box = surface && { id: item.id, item, ...data.placement, ...footprint(data, data.placement.rotated) };
    if (box && surface.item !== item && (!data.backpack || surface.id === storageSurfaceId)
      && canPlace(surface, surface.occupants, box)) {
      surface.occupants.push(box);
    } else if (!data.backpack) {
      if (data.placement) state.displaced.push(item);
      if (!data.worn && !data.equippedSlot) state.loose.push(item);
    }
  }
  state.backpacks = Array.from(bySurface.values()).filter(surface => surface.box?.kind === "backpack");
  state.equipped = state.backpacks.find(surface => physical(surface.item).worn);
  return state;
}

export function topLevelItems(actor) {
  const state = snapshot(actor);
  const contents = new Set(Array.from(state.physical).filter(([, data]) =>
    state.bySurface.get(data.placement?.surface)?.item).map(([id]) => id));
  return Array.from(actor.items).filter(item => physicalItem(item) && !contents.has(item.id));
}

export function firstFit(item, state, { personal = false, accessible = false, storage = false } = {}) {
  const data = physical(item);
  if (data.backpack && !personal && !storage) return { kind: "loose" };
  const surfaces = storage ? [state.bySurface.get(storageSurfaceId)].filter(Boolean)
    : pockets.map(({ id }) => state.bySurface.get(id));
  if (!storage) {
    if (personal) surfaces.push(...Array.from(state.containers.values()).flat()
      .filter(surface => state.physical.get(surface.item.id).worn));
    else if (state.equipped) surfaces.push(state.equipped);
    if (personal && state.bySurface.has(personalSurface.id)) surfaces.push(state.bySurface.get(personalSurface.id));
  }
  for (const surface of surfaces) {
    if (accessible && !accessToSurface(state, surface).allowed) continue;
    if (containerData(data) && /^pocket-/.test(surface.id)) continue;
    try { validateStorageTarget(item, data, state, surface); } catch { continue; }
    for (const rotated of data.w === data.h && !data.mask ? [false] : [false, true]) {
      const size = footprint(data, rotated);
      const occupants = surface.occupants.filter(box => item.actor?.uuid !== state.actorUuid || box.id !== item.id);
      for (let y = 0; y + size.h <= surface.h; y++) {
        for (let x = 0; x + size.w <= surface.w; x++) {
          if (canPlace(surface, occupants, { x, y, ...size })) {
            return { kind: "grid", surface: surface.id, x, y, rotated };
          }
        }
      }
    }
  }
  return null;
}

export function destinationForPickup(item, state) {
  const destination = firstFit(item, state);
  if (!destination) throw new Error("В карманах и надетом рюкзаке нет места для этой вещи.");
  return destination;
}

export function placementFor(item, state, destination) {
  if (implantInstalled(item)) throw new Error("Сначала сними аугмент.");
  const data = basePhysical(item);
  if (destination.kind === "equip") {
    if (!data.backpack || (state.equipped && state.equipped.item !== item)
      || Array.from(state.physical).some(([id, entry]) => id !== item.id && entry.equippedSlot === "backpack")) {
      throw new Error("Слот уже занят или это не рюкзак.");
    }
    return { ...data, worn: true, placement: null };
  }
  if (destination.kind === "loose") return { ...data, worn: false, placement: null, ...(data.equippedSlot ? { equippedSlot: null } : {}) };
  if (destination.kind !== "grid" || (data.backpack && destination.surface !== storageSurfaceId)) {
    throw new Error("Рюкзак крепится к слоту экипировки.");
  }
  const { surface, x, y, rotated } = destination;
  const group = state.bySurface.get(surface);
  const id = item.actor?.uuid === state.actorUuid ? item.id : undefined;
  const size = footprint(physical(item), rotated);
  if (!group || !canPlace({ w: group.w, h: group.h }, [], { x, y, ...size })) {
    throw new Error("Предмет не помещается. След выходит за границы сетки.");
  }
  if (!canPlace(group, [], { x, y, ...size })) throw new Error("Предмет не помещается. В следе есть закрытые клетки.");
  if (!canPlace(group, group.occupants, { id, x, y, ...size })) throw new Error("Предмет не помещается. Выбранные клетки заняты.");
  if (containerData(data) && /^pocket-/.test(surface)) throw new Error("Контейнер не помещается в карман.");
  validateStorageTarget(item, data, state, group);
  const placement = { surface, x, y, rotated: Boolean(rotated) };
  if (destination.claim) placement.claim = destination.claim;
  return { ...data, worn: false, placement, ...(data.equippedSlot ? { equippedSlot: null } : {}) };
}

export function requireInventoryAccess(item, state = snapshot(item.actor)) {
  if (tapMount(item)) throw new Error("Сначала верни предмет из TAP в инвентарь.");
  const position = physical(item).placement;
  const surface = state.bySurface.get(position?.surface);
  if (surface && !accessToSurface(state, surface).allowed) throw new Error("Сначала открой контейнер.");
}

export function canAuthorContainer(item, user, replacing = []) {
  return canAuthorItem(item, user) && item.type === "gear" && physicalItem(item) && !augmentData(item)
    && !basePhysical(item).backpack && ["ammo", "attachment"].every(key => replacing.includes(key) || !item.getFlag(moduleId, key));
}

export function requireEmptyContainer(item) {
  if (item.actor && (basePhysical(item).worn || descendants(snapshot(item.actor), item).length)) {
    throw new Error("Сначала сними и освободи контейнер.");
  }
}

export function planContainer(item, config, replacing) {
  if (!canAuthorContainer(item, game.user, replacing)) {
    throw new Error("Настройка контейнера доступна ведущему для подходящего снаряжения.");
  }
  requireEmptyContainer(item);
  return { ...basePhysical(item), container: config ? validateContainer(config) : null };
}

export function saveContainer(item, config) {
  return writeInventory(() => item.setFlag(moduleId, "inventory", planContainer(item, config)));
}

export function setContainerOpen(item, open) {
  return writeInventory(async () => {
    if (!item?.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id)) throw new Error("Контейнер недоступен.");
    requireInventoryAccess(item);
    const data = basePhysical(item);
    if (!data.container || data.container.accessTier !== "closed") return;
    await item.setFlag(moduleId, "inventory", { ...data, container: { ...data.container, open: Boolean(open) } });
  });
}

export function canEditGeometry(item, user) {
  return Boolean(physicalItem(item) && item.isOwner && (item.actor ? item.actor.isOwner : user?.isGM && !item.compendium?.locked));
}

export function geometryKey(data) {
  const geometry = ({ w, h, mask }) => [w, h, mask ?? null];
  return JSON.stringify([geometry(data), data.backpack ? [data.backpack.id, geometry(data.backpack)] : null,
    data.container ? [data.container.id, data.container.sections.map(section => [section.id, geometry(section)])] : null]);
}

function editedGeometry(old, next) {
  const geometry = gridGeometry(next);
  // Foundry merges nested flag objects. Explicitly clear any existing mask that became a rectangle.
  return { ...old, ...geometry, ...(old?.mask && !geometry.mask ? { mask: null } : {}) };
}

export function editPhysical(item, size, grid, { sections, expected } = {}) {
  return writeInventory(async () => {
    if (!canEditGeometry(item, globalThis.game?.user)) throw new Error("Нет доступа к предмету.");
    const old = basePhysical(item);
    if (expected !== undefined && expected !== geometryKey(old)) throw new Error("Сетка уже изменилась. Открой редактор заново.");
    if (old.container && grid) throw new Error("Сначала убери секции в настройке контейнера.");
    const state = item.actor && snapshot(item.actor);
    const containsItems = surface => state && [...state.physical.values()].some(entry => entry.placement?.surface === surface);
    if (!grid && old.backpack && (old.worn || containsItems(old.backpack.id))) throw new Error("Сначала сними и освободи рюкзак.");
    if (grid && item.getFlag(moduleId, "attachment")?.slot) throw new Error("Обвес нельзя использовать как рюкзак.");
    if (grid && augmentData(item)) throw new Error("Аугмент нельзя использовать как рюкзак.");
    if (grid && !old.backpack && old.placement) throw new Error("Сначала перемести предмет за пределы сетки.");
    const next = editedGeometry(old, size);
    const assembled = geometryForBuild(next, platformState(item)?.workbench?.installed);
    const placed = old.placement && state?.bySurface.get(old.placement.surface);
    if (placed && geometryKey(next) !== geometryKey(old) && !canPlace(placed, placed.occupants, {
      id: item.id, ...old.placement, ...footprint(assembled, old.placement.rotated),
    })) throw new Error("Новый размер предмета пересекает соседние клетки.");
    if (grid || old.backpack) next.backpack = grid
      ? { ...editedGeometry(old.backpack, grid), id: old.backpack?.id ?? foundry.utils.randomID() } : null;
    if (sections) {
      if (!globalThis.game?.user?.isGM || !old.container || sections.length !== old.container.sections.length) {
        throw new Error("Редактирование секций этого контейнера недоступно.");
      }
      next.container = validateContainer({ ...old.container, sections: old.container.sections.map((section, index) =>
        editedGeometry(section, sections[index])) });
    }
    if (geometryKey(next) === geometryKey(old)) return item;
    const surfaces = new Map(containerSurfaces(item, next).map(surface => [surface.id, surface]));
    const previous = new Map(containerSurfaces(item, old).map(surface => [surface.id, surface]));
    for (const entry of state?.physical.values() ?? []) {
      const position = entry.placement;
      const surface = surfaces.get(position?.surface);
      const prior = previous.get(position?.surface);
      const fits = grid => grid && canPlace(grid, [], { ...position, ...footprint(entry, position.rotated) });
      if (fits(prior) && !fits(surface)) throw new Error("Сетка после изменения не вместит вещи на их текущих клетках.");
    }
    await item.setFlag(moduleId, "inventory", next);
  });
}

export function transferredData(item, inventory = basePhysical(item)) {
  const data = item.toObject();
  delete data._id;
  delete data._stats;
  if (data.effects) data.effects = data.effects.filter(effect => !effect.flags?.[moduleId]?.protectionProjection);
  foundry.utils.setProperty(data, flagPath, inventory);
  if (data.flags?.starwarsffg) delete data.flags.starwarsffg.uuid;
  if (data.flags?.[moduleId]) delete data.flags[moduleId].tapMount;
  return data;
}

export function moveItem(item, target, destination) {
  if (routeGridPlacement && destination?.kind === "grid" && item?.actor && item.actor.uuid === target?.uuid) {
    return routeGridPlacement(item, target, destination);
  }
  return writeInventory(() => moveItemNow(item, target, destination));
}

export function setGridPlacementRoute(route) {
  routeGridPlacement = route;
}

function requireTransferAccess(item, target) {
  const source = item?.actor;
  if (!source?.items.has(item.id) || !item.isOwner || !source.isOwner || !target?.isOwner) {
    throw new Error("Для перемещения нужен доступ к обоим персонажам и предмету.");
  }
  return source;
}

export function itemTransferOperations(item, target, destination, { single = false, amount,
  targetState } = {}) {
  const source = requireTransferAccess(item, target);
  requireInventoryAccess(item);
  targetState ??= snapshot(target);
  const equipSlot = destination.kind === "slot";
  const placement = placementFor(item, targetState, equipSlot ? { kind: "loose" } : destination);
  const data = physical(item);
  const sourceState = snapshot(source);
  const contents = descendants(sourceState, item);
  const moving = [item, ...contents];
  if (moving.some(document => sourceState.containers.get(document.id)?.some(surface => targetState.bySurface.has(surface.id)))) {
    throw new Error("У получателя уже есть экземпляр этого контейнера.");
  }
  const destinationSurface = targetState.bySurface.get(placement.placement?.surface);
  if ((destinationSurface?.box || destinationSurface?.id === personalSurface.id)
    && contents.some(child => containerData(physical(child)))) {
    throw new Error("Допустим только один уровень вложенных контейнеров.");
  }
  const record = transferredData(item, placement);
  if (record.system?.equippable && (single || amount !== undefined || data.equippedSlot || data.worn)) record.system.equippable.equipped = false;
  if (equipSlot) {
    const id = foundry.utils.randomID();
    const draft = { ...record, id, actor: target, isOwner: true, getFlag: (scope, key) => record.flags?.[scope]?.[key] };
    const slot = normalizeEquipmentSlot(destination.slot);
    if (!slot) throw new Error("Выбери допустимый слот экипировки.");
    const updates = planIntakeEquip(target, draft, slot);
    const incoming = updates.find(update => update._id === id);
    if (!incoming || updates.length !== 1) throw new Error("Слот занят. Сначала освободи его.");
    const equipped = incoming[flagPath].equippedSlot;
    const bothHands = slot === "offhand" && equipped === "primary" && primaryCost(draft) === 2;
    if (equipped !== slot && !bothHands) throw new Error("Этот предмет нельзя положить в выбранный слот.");
    for (const [path, value] of Object.entries(incoming)) {
      if (path !== "_id") foundry.utils.setProperty(record, path, value);
    }
  }
  const quantity = Number(item.system?.quantity?.value ?? 1);
  const count = amount ?? (single && !containerData(data) ? 1 : quantity);
  if (amount !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > quantity
    || (count !== quantity && containerData(data)))) throw new Error("Недопустимое количество предметов.");
  if (count < quantity) {
    record.system.quantity.value = count;
    return [
      { action: "create", documentName: "Item", parent: target, data: [record] },
      { action: "update", documentName: "Item", parent: source, updates: [{ _id: item.id, "system.quantity.value": quantity - count }] },
    ];
  }
  const records = [record, ...contents.map(child => transferredData(child))];
  const ids = moving.map(document => document.id);
  return [
    { action: "create", documentName: "Item", parent: target, data: records },
    { action: "delete", documentName: "Item", parent: source, ids, cpInventoryTransfer: true },
  ];
}

// Call inside writeInventory when the caller must validate another document before moving the item.
export async function moveItemNow(item, target, destination) {
  const source = requireTransferAccess(item, target);
  if (source.uuid === target.uuid) {
    const state = snapshot(target);
    requireInventoryAccess(item, state);
    const next = placementFor(item, state, destination);
    if (next.placement && typeof foundry !== "undefined" && foundry.utils?.randomID) {
      next.placement.claim = physical(item).placement?.surface === next.placement.surface
        && physical(item).placement?.x === next.placement.x && physical(item).placement?.y === next.placement.y
        ? physical(item).placement.claim : { id: foundry.utils.randomID(), at: Date.now() };
      if (!next.placement.claim) delete next.placement.claim;
    }
    if (physical(item).equippedSlot && !next.equippedSlot) {
      const updates = planEquip(target, item, null);
      updates.find(update => update._id === item.id)[flagPath] = next;
      return (await applyEquipmentUpdates(target, updates)).find(document => document.id === item.id);
    }
    return item.setFlag(moduleId, "inventory", next);
  }
  const operations = itemTransferOperations(item, target, destination);
  const [creation, deletion] = operations;
  const original = deletion.ids.map(id => source.items.get?.(id) ?? Array.from(source.items).find(document => document.id === id));
  const originals = original.map(document => document.toObject());
  const count = { created: creation.data.length, deleted: deletion.ids.length };
  // Foundry drops vetoed entries from the per-operation array before sending a batch.
  const preview = operations.map(operation => ({
    ...operation, dryRun: true,
    ...(operation.data ? { data: structuredClone(operation.data) } : {}),
    ...(operation.ids ? { ids: [...operation.ids] } : {}),
  }));
  await foundry.documents.modifyBatch(preview);
  if (preview[0].data.length !== count.created || preview[1].ids.length !== count.deleted) {
    throw new Error("Foundry отклонил передачу до записи.");
  }
  const result = await foundry.documents.modifyBatch(operations);
  if (result?.[0]?.length !== count.created || result[1]?.length !== count.deleted) {
    const missing = originals.filter(record => !source.items.has(record._id));
    if (missing.length) {
      await source.createEmbeddedDocuments("Item", missing, { keepId: true });
      if (missing.some(record => !source.items.has(record._id))) {
        throw new Error("Передача прервалась. Копии сохранены, чтобы ведущий мог восстановить предметы.");
      }
    }
    const created = (result?.[0] ?? []).filter(document => document.actor?.uuid === target.uuid && target.items.has(document.id));
    if (created.length) await target.deleteEmbeddedDocuments("Item", created.map(document => document.id), { cpInventoryTransfer: true });
    throw new Error("Foundry отклонил передачу. Исходные предметы сохранены.");
  }
  return result[0][0];
}

export async function makeGridFixture(actor) {
  if (!game.user.isGM || actor.items.some(item => physical(item).fixture === "grid")) return;
  const bagId = foundry.utils.randomID();
  const sample = (name, image, inventory) => ({
    name, type: "gear", img: `icons/svg/${image}.svg`,
    flags: { [moduleId]: { inventory: { ...inventory, fixture: "grid" } } },
  });
  await actor.createEmbeddedDocuments("Item", [
    sample("QA — Рюкзак", "chest", { w: 2, h: 2, backpack: { id: bagId, w: 5, h: 4 }, worn: true }),
    sample("QA — Аптечка", "regen", { w: 2, h: 1, placement: { surface: bagId, x: 2, y: 1, rotated: true } }),
    sample("QA — Батарея", "lightning", { w: 1, h: 1, placement: { surface: "pocket-1", x: 0, y: 0, rotated: false } }),
  ]);
}
