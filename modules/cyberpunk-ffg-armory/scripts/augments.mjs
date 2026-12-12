import { augmentData, augmentPath, augmentSlots, equippedPath } from "./augment-state.mjs";
import { canPlace, footprint } from "./grid.mjs";
import { basePhysical, physical, snapshot, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";

const inventoryPath = `flags.${moduleId}.inventory`;
const fixtureName = "QA — Нейропривод";

export function canConfigureAugment(item) {
  return item?.type === "gear" && !physical(item).backpack
    && !item.getFlag(moduleId, "ammo")?.family && !item.getFlag(moduleId, "attachment")?.slot;
}

export function augmentEffectChanges(effect) {
  return Array.from(effect.system?.changes ?? effect.changes ?? []).filter(change => change.key && change.key !== "(none)");
}

function isMechanicalTransfer(effect) {
  return effect.transfer === true && augmentEffectChanges(effect).length > 0;
}

export function augmentEffects(item) {
  return Array.from(item.effects ?? []).filter(isMechanicalTransfer);
}

function originalPlacement(item, data) {
  const placement = data.returnPlacement;
  if (!placement) return null;
  const surface = snapshot(item.actor).bySurface.get(placement.surface);
  const box = { ...placement, ...footprint(physical(item), placement.rotated) };
  return canPlace(surface, surface?.occupants ?? [], box) ? placement : null;
}

export function planAugmentInstallation(item, installed) {
  const data = augmentData(item);
  if (!data) throw new Error("У предмета не настроен слот аугмента.");
  const inventory = basePhysical(item);
  if (installed && !data.installed && Number(item.system.quantity?.value ?? 1) !== 1) {
    throw new Error("Для установки нужна отдельная единица аугмента.");
  }
  if (Boolean(data.installed) === installed) return [];
  const next = { ...data, installed, returnPlacement: installed ? inventory.placement ?? null : null };
  const placement = installed ? null : originalPlacement(item, data);
  return augmentUpdates(item, next, { ...inventory, placement });
}

function augmentUpdates(item, data, inventory) {
  const operations = [{ action: "update", documentName: "Item", parent: item.actor, updates: [{
    _id: item.id, [augmentPath]: data, [equippedPath]: data.installed, [inventoryPath]: inventory,
  }] }];
  const updates = augmentEffects(item).filter(effect => effect.disabled === data.installed)
    .map(effect => ({ _id: effect.id, disabled: !data.installed }));
  if (updates.length) operations.push({ action: "update", documentName: "ActiveEffect", parent: item, updates });
  return operations;
}

async function applyUpdates(operations) {
  if (!operations.length) return;
  const result = await foundry.documents.modifyBatch(operations);
  if (!result?.[0]?.[0]) throw new Error("Foundry отклонил изменение аугмента.");
}

export function planAugmentTarget(actor, item, slot) {
  if (!actor?.isOwner || !item?.isOwner || actor.uuid !== item.actor?.uuid || actor.items.get(item.id) !== item) {
    throw new Error("Аугмент можно установить только на персонажа, в чьём инвентаре он находится.");
  }
  const data = augmentData(item);
  if (!canConfigureAugment(item) || !data) throw new Error("У предмета не настроена область аугмента.");
  const target = augmentSlots.find(entry => entry.id === slot);
  if (!target) throw new Error("Выбери область установки.");
  if (data.slot !== slot) {
    const assigned = augmentSlots.find(entry => entry.id === data.slot);
    throw new Error(`Область аугмента — «${assigned.label}», выбрана «${target.label}».`);
  }
  return planAugmentInstallation(item, true);
}

export function setAugmentInstalled(item, installed, target) {
  return writeInventory(async () => {
    if (installed && target) return applyUpdates(planAugmentTarget(target.actor, item, target.slot));
    if (!item?.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id)) throw new Error("Аугмент недоступен.");
    if (!canConfigureAugment(item)) throw new Error("Этот предмет нельзя использовать как аугмент.");
    await applyUpdates(planAugmentInstallation(item, installed));
  });
}

export function configureAugment(item, slot) {
  return writeInventory(async () => {
    if (!game.user.isGM || !item?.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id) || !canConfigureAugment(item)) {
      throw new Error("Настройка этого предмета недоступна.");
    }
    if (augmentData(item)?.installed) throw new Error("Сначала сними аугмент.");
    if (!augmentSlots.some(entry => entry.id === slot)) throw new Error("Выбери слот аугмента.");
    await applyUpdates(augmentUpdates(item, { slot, installed: false, returnPlacement: null }, basePhysical(item)));
  });
}

export function registerAugmentHooks() {
  Hooks.on("preCreateActiveEffect", effect => {
    const data = augmentData(effect.parent);
    if (data && isMechanicalTransfer(effect)) {
      effect.updateSource({ disabled: !data.installed });
    }
  });
  Hooks.on("preCreateItem", item => {
    const data = augmentData(item);
    if (!data) return;
    const effects = Array.from(item.effects).map(effect => ({
      ...effect.toObject(), disabled: isMechanicalTransfer(effect) ? true : effect.disabled,
    }));
    item.updateSource({ [augmentPath]: { ...data, installed: false, returnPlacement: null }, [equippedPath]: false, effects });
  });
}

export function canMakeAugmentFixture(actor) {
  return game.user.isGM && !actor.items.some(item => item.name === fixtureName && augmentData(item));
}

export function makeAugmentFixture(actor) {
  return writeInventory(async () => {
    if (!actor.isOwner || !canMakeAugmentFixture(actor)) return;
    const attribute = `attr${Date.now()}`;
    await actor.createEmbeddedDocuments("Item", [{
      name: fixtureName, type: "gear", img: "icons/svg/eye.svg",
      system: { quantity: { value: 1 }, price: { value: 750 },
        equippable: { equipped: false, value: true },
        attributes: { [attribute]: { key: attribute, modtype: "Characteristic", mod: "Agility", value: 1 } },
      },
      flags: { [moduleId]: { augment: { slot: "neural", installed: false } } },
      effects: [{ name: attribute, disabled: true, transfer: true, showIcon: 0,
        changes: [{ key: "system.characteristics.Agility.value", value: 1,
          mode: CONST.ACTIVE_EFFECT_CHANGE_TYPES?.ADD ?? CONST.ACTIVE_EFFECT_MODES.ADD }],
      }],
    }]);
  });
}
