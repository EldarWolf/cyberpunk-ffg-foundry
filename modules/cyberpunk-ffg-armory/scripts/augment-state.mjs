import { moduleId } from "./profiles.mjs";

export const augmentSlots = [
  { id: "head", label: "Голова" },
  { id: "eyes", label: "Глаза" },
  { id: "ears", label: "Уши" },
  { id: "jaw", label: "Челюсть" },
  { id: "neural", label: "Нейроинтерфейс" },
  { id: "leftArm", label: "Левая рука" },
  { id: "rightArm", label: "Правая рука" },
  { id: "torso", label: "Торс" },
  { id: "spine", label: "Позвоночник" },
  { id: "organs", label: "Внутренние органы" },
  { id: "leftLeg", label: "Левая нога" },
  { id: "rightLeg", label: "Правая нога" },
];

export const augmentPath = `flags.${moduleId}.augment`;
export const equippedPath = "system.equippable.equipped";

export function augmentData(item) {
  if (item?.type !== "gear") return null;
  const data = item.getFlag(moduleId, "augment");
  return augmentSlots.some(({ id }) => id === data?.slot) ? data : null;
}

export function augmentProvider() {
  return globalThis.game?.cm?.augmetics ?? null;
}

export function externalInstalledImplants(actor) {
  const result = actor?.isOwner ? augmentProvider()?.actors?.installedItems?.(actor) : null;
  return Array.isArray(result) ? result.map(entry => entry?.item ?? entry).filter(item =>
    item?.documentName === "Item" && item.actor?.uuid === actor.uuid) : [];
}

export function implantInstalled(item) {
  return Boolean(augmentData(item)?.installed || item?.actor
    && externalInstalledImplants(item.actor).some(entry => entry.uuid === item.uuid));
}
