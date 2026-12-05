import { descendants } from "./containers.mjs";
import { snapshot, writeInventory } from "./inventory.mjs";
import { moduleId } from "./profiles.mjs";

const kit = "armory-c";
const ranged = { id: "main", label: "Основной", skill: "Ranged: Light", range: "Short", damage: 5, critical: 3 };
const melee = { id: "integrated", label: "Встроенный", skill: "Melee", range: "Engaged", damage: 3, critical: 3 };
const platform = (profile, extras = {}) => ({ activeId: profile.id, profiles: [profile], ...extras });
const quantity = { quantity: { value: 1 } };
const placement = (surface, x, y = 0) => ({ surface, x, y, rotated: false });
const longGrid = "qa-c-wide/main";

const kitItems = [
  ["rifle", "QA C · Оружие", "weapon", { hardpoints: { value: 2 }, ...quantity }, {
    weapon: platform(ranged), inventory: { w: 2, h: 1, placement: placement("personal", 0) },
  }],
  ["barrel", "QA C · Встроенный обвес", "gear", quantity, { attachment: {
    slot: "underbarrel", hardpoints: 1, damage: 1, layerImage: `modules/${moduleId}/assets/workbench/muzzle.png`,
    profiles: [melee],
  } }],
  ["vest", "QA C · Броня", "armour", { soak: { value: 2 }, defence: { value: 0 }, hardpoints: { value: 2 },
    encumbrance: { value: 5 }, ...quantity }, { weapon: platform(melee) }],
  ["plate", "QA C · Вставка брони", "gear", quantity, { attachment: { slot: "plate", hardpoints: 1, soak: 2, defence: 1 } }],
  ["shield", "QA C · Защитное оружие", "weapon", { hardpoints: { value: 1 }, ...quantity }, {
    weapon: platform({ ...ranged, qualities: ["Defensive 1", "Deflection 2"] }),
  }],
  ["draft", "QA C · Заготовка", "gear", quantity, {}],
  ["case", "QA C · Широкая секция", "gear", quantity, { inventory: { w: 2, h: 2,
    container: { id: "qa-c-wide", kind: "case", accessTier: "quick", sections: [{ id: "main", w: 16, h: 2 }] } } }],
  ["tile", "QA C · Плитка", "gear", quantity, { inventory: { w: 2, h: 1, placement: placement(longGrid, 0) } }],
];

export function fixtureList() {
  return kitItems.map(([role, name, type, system, flags]) => ({
    name, type, system: structuredClone(system), flags: { [moduleId]: { ...structuredClone(flags), qaFixture: { kit, role } } },
  }));
}

function assertHarness(actor, mutate = false) {
  if (game.world.id !== "swtest" || !actor?.isOwner || actor.getFlag(moduleId, "qaHarness") !== kit
    || (mutate && !game.user.isGM)) throw new Error("Выбери тестового актёра Armory C в SWTEST.");
}

function fixtureItems(actor) {
  return Array.from(actor.items).filter(item => item.getFlag(moduleId, "qaFixture")?.kit === kit);
}

export function inspectFixtures(actor) {
  assertHarness(actor);
  return fixtureItems(actor).map(item => ({ id: item.id, name: item.name, role: item.getFlag(moduleId, "qaFixture").role }));
}

export function installFixtures(actor) {
  return writeInventory(async () => {
    assertHarness(actor, true);
    const present = new Set(fixtureItems(actor).map(item => item.getFlag(moduleId, "qaFixture").role));
    const missing = fixtureList().filter(record => !present.has(record.flags[moduleId].qaFixture.role));
    const created = missing.length ? await actor.createEmbeddedDocuments("Item", missing) : [];
    if (created.length !== missing.length) throw new Error("Foundry принял не весь тестовый комплект.");
    return { created: created.length, items: inspectFixtures(actor) };
  });
}

export function removeFixtures(actor) {
  return writeInventory(async () => {
    assertHarness(actor, true);
    const items = fixtureItems(actor);
    const selected = new Set(items.map(item => item.id));
    const inventory = snapshot(actor);
    if (items.some(item => descendants(inventory, item).some(child => !selected.has(child.id)))) {
      throw new Error("Сначала вынеси из тестовой секции посторонние предметы.");
    }
    if (!selected.size) return 0;
    const removed = await actor.deleteEmbeddedDocuments("Item", [...selected], { cpInventoryTransfer: true });
    if (removed.length !== selected.size) throw new Error("Foundry удалил не весь тестовый комплект.");
    return removed.length;
  });
}
