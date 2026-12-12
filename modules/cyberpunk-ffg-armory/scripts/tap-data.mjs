import { moduleId } from "./profiles.mjs";

export const tapKinds = Object.freeze({
  tap: "TAP", firewall: "Firewall", program: "Программа", sprite: "Спрайт", module: "Модуль",
  subscription: "Подписка", service: "Сервис", software: "Бытовой софт",
});
export const tapLocations = Object.freeze({
  inventory: "Инвентарь", tap: "TAP", firewall: "Firewall", core: "Ядро", storage: "Хранилище",
});
export const tapRanges = Object.freeze({
  engaged: "Вплотную", short: "Ближняя", medium: "Средняя", long: "Дальняя", extreme: "Экстремальная",
});

const coreKinds = new Set(["program", "sprite", "module"]);
const storageKinds = new Set(["subscription", "service", "software"]);
const whole = value => Number.isSafeInteger(value) && value >= 0;

export function tapLocation(kind) {
  if (coreKinds.has(kind)) return "core";
  if (storageKinds.has(kind)) return "storage";
  return ["tap", "firewall"].includes(kind) ? kind : null;
}

export function tapDefinition(item) {
  if (item?.type !== "gear") return null;
  return normalizeTapDefinition(item.getFlag(moduleId, "tap"));
}

export function normalizeTapDefinition(flag) {
  if (!flag || !tapLocation(flag.kind)) return null;
  const { kind } = flag;
  if (kind === "tap") {
    if (!whole(flag.capacity) || (flag.firewall != null && !whole(flag.firewall))
      || (flag.range != null && !Object.hasOwn(tapRanges, flag.range))) return null;
    return { kind, capacity: flag.capacity, firewall: flag.firewall ?? null, range: flag.range ?? null };
  }
  if (kind === "firewall") return whole(flag.bonus) ? { kind, bonus: flag.bonus } : null;
  if (coreKinds.has(kind)) {
    if (!whole(flag.ams) || flag.ams < 1 || (flag.neuralArmor != null && !whole(flag.neuralArmor))) return null;
    return { kind, ams: flag.ams, neuralArmor: flag.neuralArmor ?? 0 };
  }
  return { kind };
}

export function tapMount(item) {
  const flag = item?.getFlag?.(moduleId, "tapMount");
  if (!flag || !item.actor || flag.actorUuid !== item.actor.uuid || flag.itemId !== item.id
    || !["tap", "firewall", "core", "storage"].includes(flag.location)) return null;
  return { location: flag.location, active: flag.location === "core" && flag.active === true,
    returnPlacement: flag.returnPlacement ?? null };
}
