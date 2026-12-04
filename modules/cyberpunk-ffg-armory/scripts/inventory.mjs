import { canPlace, footprint, pockets } from "./grid.mjs";
import { moduleId } from "./profiles.mjs";
import { augmentData } from "./augment-state.mjs";

const flagPath = `flags.${moduleId}.inventory`;
const physicalTypes = new Set(["gear", "weapon", "armour", "itemattachment"]);
let pendingWrite = Promise.resolve();

export function writeInventory(operation) {
  const task = pendingWrite.then(operation);
  pendingWrite = task.catch(() => undefined);
  return task;
}

export function physicalItem(item) {
  return physicalTypes.has(item?.type) && !augmentData(item)?.installed;
}

export function physical(item) {
  const flag = item.getFlag(moduleId, "inventory") ?? {};
  return { w: 1, h: 1, ...flag };
}

function backpackSurface(item, data = physical(item)) {
  return { id: data.backpack.id, label: item.name, w: data.backpack.w, h: data.backpack.h, item };
}

export function snapshot(actor) {
  const items = Array.from(actor.items).filter(physicalItem);
  const bySurface = new Map(pockets.map(pocket => [pocket.id, { ...pocket, occupants: [] }]));
  for (const item of items) {
    const data = physical(item);
    if (data.backpack) bySurface.set(data.backpack.id, { ...backpackSurface(item, data), occupants: [] });
  }
  const loose = [];
  for (const item of items) {
    const data = physical(item);
    const surface = bySurface.get(data.placement?.surface);
    if (surface && !data.backpack) {
      surface.occupants.push({
        id: item.id, item, ...data.placement, ...footprint(data, data.placement.rotated),
      });
    } else if (!data.backpack) {
      loose.push(item);
    }
  }
  const backpacks = Array.from(bySurface.values()).filter(surface => surface.item);
  return { actorUuid: actor.uuid, bySurface, backpacks, loose, equipped: backpacks.find(surface => physical(surface.item).worn) };
}

export function topLevelItems(actor) {
  const contents = new Set(snapshot(actor).backpacks.flatMap(bag => bag.occupants.map(entry => entry.id)));
  return Array.from(actor.items).filter(item => physicalItem(item) && !contents.has(item.id));
}

export function destinationForPickup(item, state) {
  const data = physical(item);
  if (data.backpack) return { kind: "loose" };
  const surfaces = pockets.map(({ id }) => state.bySurface.get(id));
  if (state.equipped) surfaces.push(state.equipped);
  for (const surface of surfaces) {
    for (const rotated of data.w === data.h ? [false] : [false, true]) {
      const size = footprint(data, rotated);
      for (let y = 0; y + size.h <= surface.h; y++) {
        for (let x = 0; x + size.w <= surface.w; x++) {
          if (canPlace(surface, surface.occupants, { x, y, ...size })) {
            return { kind: "grid", surface: surface.id, x, y, rotated };
          }
        }
      }
    }
  }
  throw new Error("В карманах и надетом рюкзаке нет места для этой вещи.");
}

export function placementFor(item, state, destination) {
  if (augmentData(item)?.installed) throw new Error("Сначала сними аугмент.");
  const data = physical(item);
  if (destination.kind === "equip") {
    if (!data.backpack || (state.equipped && state.equipped.item !== item)) {
      throw new Error("Слот уже занят или это не рюкзак.");
    }
    return { ...data, worn: true, placement: null };
  }
  if (destination.kind === "loose") return { ...data, worn: false, placement: null };
  if (destination.kind !== "grid" || data.backpack) throw new Error("Рюкзак крепится к слоту экипировки.");
  const { surface, x, y, rotated } = destination;
  const group = state.bySurface.get(surface);
  const id = item.actor.uuid === state.actorUuid ? item.id : undefined;
  if (!canPlace(group, group?.occupants ?? [], { id, x, y, ...footprint(data, rotated) })) {
    throw new Error("Предмет не помещается в эти клетки.");
  }
  return { ...data, worn: false, placement: { surface, x, y, rotated: Boolean(rotated) } };
}

function dimensions(values) {
  const w = Number(values.w);
  const h = Number(values.h);
  if (![w, h].every(value => Number.isInteger(value) && value >= 1 && value <= 16)) {
    throw new Error("Размер должен быть целым числом от 1 до 16 клеток.");
  }
  return { w, h };
}

export function editPhysical(item, size, grid) {
  return writeInventory(async () => {
    if (!physicalItem(item) || !item.isOwner || !item.actor?.isOwner) throw new Error("Нет доступа к предмету.");
    const old = physical(item);
    const state = snapshot(item.actor);
    const current = state.bySurface.get(old.backpack?.id);
    if (!grid && (old.worn || current?.occupants.length)) throw new Error("Сначала сними и освободи рюкзак.");
    if (grid && item.getFlag(moduleId, "attachment")?.slot) throw new Error("Обвес нельзя использовать как рюкзак.");
    if (grid && augmentData(item)) throw new Error("Аугмент нельзя использовать как рюкзак.");
    if (grid && old.placement) throw new Error("Сначала перемести предмет за пределы сетки.");
    const next = { ...old, ...dimensions(size) };
    const placed = old.placement && state.bySurface.get(old.placement.surface);
    if (placed && !canPlace(placed, placed.occupants, {
      id: item.id, ...old.placement, ...footprint(next, old.placement.rotated),
    })) throw new Error("Новый размер предмета пересекает соседние клетки.");
    next.backpack = grid ? { ...dimensions(grid), id: old.backpack?.id ?? foundry.utils.randomID() } : null;
    if (current && next.backpack && current.occupants.some(entry => !canPlace(next.backpack, current.occupants, entry))) {
      throw new Error("Сетка после изменения не вместит вещи на их текущих клетках.");
    }
    await item.setFlag(moduleId, "inventory", next);
  });
}

export function transferredData(item, inventory = physical(item)) {
  const data = item.toObject();
  delete data._id;
  delete data._stats;
  foundry.utils.setProperty(data, flagPath, inventory);
  if (data.flags?.starwarsffg) delete data.flags.starwarsffg.uuid;
  return data;
}

export function moveItem(item, target, destination) {
  return writeInventory(() => moveItemNow(item, target, destination));
}

function requireTransferAccess(item, target) {
  const source = item?.actor;
  if (!source?.items.has(item.id) || !item.isOwner || !source.isOwner || !target?.isOwner) {
    throw new Error("Для перемещения нужен доступ к обоим персонажам и предмету.");
  }
  return source;
}

export function itemTransferOperations(item, target, destination, { single = false } = {}) {
  const source = requireTransferAccess(item, target);
  const targetState = snapshot(target);
  const placement = placementFor(item, targetState, destination);
  const data = physical(item);
  if (data.backpack && targetState.bySurface.has(data.backpack.id)) throw new Error("У получателя уже есть экземпляр этого рюкзака.");
  const record = transferredData(item, placement);
  if (single && record.system?.equippable) record.system.equippable.equipped = false;
  const quantity = Number(item.system?.quantity?.value ?? 1);
  if (single && quantity > 1 && !data.backpack) {
    record.system.quantity.value = 1;
    return [
      { action: "create", documentName: "Item", parent: target, data: [record] },
      { action: "update", documentName: "Item", parent: source, updates: [{ _id: item.id, "system.quantity.value": quantity - 1 }] },
    ];
  }
  const contents = data.backpack ? snapshot(source).bySurface.get(data.backpack.id).occupants : [];
  const records = [record, ...contents.map(entry => transferredData(entry.item))];
  const ids = [item.id, ...contents.map(entry => entry.id)];
  return [
    { action: "create", documentName: "Item", parent: target, data: records },
    { action: "delete", documentName: "Item", parent: source, ids },
  ];
}

// Call inside writeInventory when the caller must validate another document before moving the item.
export async function moveItemNow(item, target, destination) {
  const source = requireTransferAccess(item, target);
  if (source.uuid === target.uuid) return item.setFlag(moduleId, "inventory", placementFor(item, snapshot(target), destination));
  const result = await foundry.documents.modifyBatch(itemTransferOperations(item, target, destination));
  if (!result?.[0]?.[0]) throw new Error("Foundry отклонил передачу. Проверь доступ к предметам.");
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
