import { containerData } from "./containers.mjs";
import { ammunition } from "./ammo.mjs";
import { openAmmoEditor } from "./ammo-dialogs.mjs";
import { augmentData } from "./augment-state.mjs";
import { attachment } from "./attachments.mjs";
import { consumable, saveConsumable, useConsumable } from "./consumables.mjs";
import { equipItem, primaryLoadout, readyWeapon, setPrimaryCapacity, setPrimaryCost, slotOf, suitableSlots } from "./equipment.mjs";
import { askForRecipient, escapeHtml, itemRecipients, openGridEditor, promptForm } from "./grid-editor.mjs";
import { importItem, importLibrary, listSources, planLibraryImport, previewIntake } from "./intake.mjs";
import { canAuthorContainer, canEditGeometry, moveItem, physical, placementFor, requireInventoryAccess, saveContainer, setContainerOpen, snapshot } from "./inventory.mjs";
import { openProfileEditor, openQualityEditor } from "./profile-authoring.mjs";
import { mergeStacks, splitStack, stackOf } from "./stacks.mjs";
import { platformState, weaponState } from "./profiles.mjs";
import { confirmDrop, openMoveDialog, previewMove, submitMove } from "./inventory-move.mjs";
import { openAttachmentEditor, openWeaponSetup } from "./workbench.mjs";
import { canAuthorItem } from "./item-authority.mjs";

const option = (value, label, selected = false) =>
  `<option value="${escapeHtml(value)}" ${selected ? "selected" : ""}>${escapeHtml(label)}</option>`;
const textArea = (name, value) =>
  `<textarea name="${name}" rows="13" spellcheck="false">${escapeHtml(JSON.stringify(value, null, 2))}</textarea>`;

function openContainerEditor(item) {
  const prior = containerData(physical(item));
  const template = { id: foundry.utils.randomID(), kind: "case", accessTier: "closed",
    sections: [{ id: "main", label: "Основная", w: 2, h: 2 }],
    nesting: { maxDepth: 0, allowKinds: [] } };
  return promptForm(`Контейнер · ${item.name}`,
    `<label>Секции, доступ, тип и допустимое вложение ${textArea("container", prior ?? template)}</label>`,
    "Сохранить", values => saveContainer(item, JSON.parse(values.get("container"))));
}

export function configurePrimary(actor) {
  const bonus = primaryLoadout(actor).capacity - 2;
  return promptForm("Ёмкость Primary", `<label>Дополнение к базовым 2 позициям <input name="bonus"
    type="number" value="${bonus}" min="0" step="1" required></label>`,
  "Сохранить", values => setPrimaryCapacity(actor, [Number(values.get("bonus"))]));
}

export function configurePrimaryItem(item) {
  const cost = physical(item).primaryCost;
  const choices = [option("", "По профилю или данным CM", cost == null), ...[1, 2].map(value =>
    option(value, String(value), cost === value))];
  return promptForm(`Цена Primary · ${item.name}`, `<label>Цена <select name="cost">${choices.join("")}</select></label>`,
    "Сохранить", values => setPrimaryCost(item, Number(values.get("cost")) || null));
}

function openStack(item, stack) {
  const same = Array.from(item.actor.items).filter(entry => entry.id !== item.id && stackOf(entry)?.key === stack.key);
  return promptForm(`Стопка · ${item.name}`, `<label>Отделить вне сетки <input name="amount" type="number" step="1" min="1" max="${stack.quantity - 1}"></label>
    <label>Или объединить с <select name="merge"><option value="">Не объединять</option>
    ${same.map(entry => option(entry.id, `${entry.name} · ${stackOf(entry).quantity}`)).join("")}</select></label>`,
  "Применить", values => {
    const target = same.find(entry => entry.id === values.get("merge"));
    return target ? mergeStacks(item, target, stack.quantity, stackOf(target).quantity)
      : splitStack(item, Number(values.get("amount")), stack.quantity, { kind: "loose" });
  });
}

function configureConsumable(item, config) {
  const fallback = { mode: "manual", units: 1, key: "", label: "", stacking: "refresh", duration: { value: 1, unit: "rounds" } };
  return promptForm(`Расходник · ${item.name}`,
    `<label>Режим manual, effect или attack ${textArea("config", config ?? fallback)}</label>`,
    "Сохранить", values => saveConsumable(item, JSON.parse(values.get("config"))));
}

export function openConsumable(item, attack) {
  const use = consumable(item);
  if (!use) return;
  if (use.mode === "attack") return attack(item);
  const expected = Number(item.system.quantity?.value);
  const id = foundry.utils.randomID();
  return promptForm(`Применить · ${item.name}`,
    `<p>Расход ${use.units} шт. Проверь эффект и цель по правилам FFG.</p>`,
    "Применить", () => useConsumable(item, { mode: use.mode, expected, id }));
}

export function itemActionChoices(item, { openWorkbench, attack, openWorkshop, openContainer, restoreFocus, inventory = false }) {
  const data = physical(item);
  const box = containerData(data);
  const use = consumable(item);
  const stack = stackOf(item);
  const canAuthor = canAuthorItem(item, game.user) && !box && !augmentData(item);
  const author = (category, fallback) => () => openWorkshop ? openWorkshop(item, item.sheet, { category }) : fallback();
  if (inventory && (!item.isOwner || !item.actor?.isOwner || !item.actor.items.has(item.id))) return [];
  const current = inventory ? snapshot(item.actor) : undefined;
  if (current) {
    try { requireInventoryAccess(item, current); } catch { return []; }
  }
  const turn = data.placement && { ...data.placement, kind: "grid", rotated: !data.placement.rotated };
  let canTurn = Boolean(turn);
  if (inventory && turn) {
    try {
      placementFor(item, current, turn);
      canTurn = Boolean(data.w !== data.h || data.mask);
    } catch { canTurn = false; }
  }
  const choices = [
    ...(item.actor ? [[ "Переместить", () => openMoveDialog(item, { close: restoreFocus }) ]] : []),
    ...(item.actor && openContainer && box ? [[ "Открыть контейнер", () => openContainer(item) ]] : []),
    ...(canEditGeometry(item, game.user) ? [[ "Сетка и маски клеток", () => openGridEditor(item) ]] : []),
    ...(canTurn ? [[ "Повернуть в сетке", () => moveItem(item, item.actor, turn) ]] : []),
    ...(canAuthor && item.type === "gear" && !attachment(item) ? [[ "Настроить патроны", author("ammo", () => openAmmoEditor(item)) ]] : []),
    ...(canAuthor && ["gear", "itemattachment"].includes(item.type) && !ammunition(item)
      ? [[ "Настроить обвес", author("attachment", () => openAttachmentEditor(item)) ]] : []),
    ...(game.user.isGM && suitableSlots(item).includes("primary") ? [[ "Настроить цену Primary", () => configurePrimaryItem(item) ]] : []),
    ...(item.actor && stack ? [[ "Разделить или объединить стопку", () => openStack(item, stack) ]] : []),
    ...(item.actor && use ? [[ "Использовать", () => openConsumable(item, attack) ]] : []),
    ...(item.actor && platformState(item) ? [[ "Модификация", () => openWorkbench(item, { restoreFocus }) ]] : []),
    ...(canAuthorItem(item, game.user) ? (openWorkshop ? [[ "Мастерская", () => openWorkshop(item) ]]
      : [[ "Профили и качества", () => openProfileEditor(item) ]]) : []),
    ...(game.user.isGM && platformState(item) ? [[ "Редактор качеств", () => openQualityEditor(item) ]] : []),
    ...(canAuthorItem(item, game.user) && ["weapon", "armour"].includes(item.type) && !item.actor
      ? [[ "Параметры платформы", () => openWeaponSetup(item) ]] : []),
    ...(canAuthorContainer(item, game.user) ? [[ "Настроить контейнер", author("container", () => openContainerEditor(item)) ]] : []),
    ...(canAuthor && ["gear", "weapon"].includes(item.type)
      ? [[ "Настроить расходник", author("consumable", () => configureConsumable(item, use)) ]] : []),
  ];
  if (!inventory) return choices;
  const slot = slotOf(item);
  const primary = primaryLoadout(item.actor);
  const profiles = use ? [] : weaponState(item)?.profiles ?? [];
  const equipment = [];
  if (primary.items.includes(item) && primary.main !== item) equipment.push(["Подготовить", () => readyWeapon(item)]);
  if (slot) equipment.push(["Снять", () => equipItem(item, null)]);
  if (data.backpack && !slot && !data.worn) equipment.push(["Надеть рюкзак", () => {
    const destination = { kind: "slot", slot: "backpack" };
    const plan = previewMove(item, item.actor, destination);
    return confirmDrop(plan, () => submitMove(item, item.actor, destination, plan.expected));
  }]);
  if (data.container?.accessTier === "closed") {
    equipment.push([data.container.open ? "Закрыть крышку" : "Открыть крышку", () => setContainerOpen(item, !data.container.open)]);
  }
  if (box && itemRecipients(item).length) equipment.push(["Передать контейнер", () => askForRecipient(item)]);
  const attacks = profiles.map(profile => [
    `Атака · ${profile.label}`, () => attack(item, { route: "panel", profileId: profile.id }),
  ]);
  return [choices[0], ...equipment, ...attacks, ...choices.slice(1)];
}

export function openItemActions(item, openWorkbench, attack, openWorkshop, openContainer) {
  const choices = itemActionChoices(item, { openWorkbench, attack, openWorkshop, openContainer });
  if (!choices.length) return;
  return promptForm(item.name, `<label>Действие <select name="action">${choices.map(([label], index) => option(index, label)).join("")}</select></label>`,
    "Открыть", values => choices[Number(values.get("action"))]?.[1]());
}

export function openSourceBrowser(actor) {
  const packs = Array.from(game.packs).filter(pack => pack.visible && pack.documentName === "Item");
  return promptForm("Источники предметов",
    `<label>Источник <select name="pack">${option("", "Мир")}${packs.map(pack => option(pack.collection, pack.title)).join("")}${game.user.isGM ? option("json", "Пакет JSON") : ""}</select></label>
    <label>Имя предмета <input name="query"></label>`, "Найти", async values => {
      if (values.get("pack") === "json" && game.user.isGM) {
        return promptForm("Пакет Item", '<label>JSON <textarea name="json" rows="12"></textarea></label>',
          "Проверить", values => {
            const payload = JSON.parse(values.get("json"));
            const plan = planLibraryImport(payload, Array.from(game.items));
            return promptForm("Предпросмотр импорта", `<p>Новых предметов ${plan.records.length}. Повторов ${plan.duplicates.length}.</p>`,
              "Добавить в мир", () => importLibrary(payload));
          });
      }
      const results = await listSources(values.get("query"), values.get("pack"));
      if (!results.length) throw new Error("Предметы не найдены.");
      return promptForm("Предметы", `<label>Найдено <select name="item">${results.map(value => option(value.uuid, value.name)).join("")}</select></label>`,
        "Предпросмотр", async selection => {
          const item = await foundry.utils.fromUuid(selection.get("item"));
          const id = foundry.utils.randomID();
          const intake = previewIntake(item, actor, { id });
          const position = intake?.flags?.["cyberpunk-ffg-armory"]?.inventory?.placement;
          return promptForm(`Импорт · ${item.name}`,
            `<p>${actor.name ? escapeHtml(actor.name) : ""} · ${position ? escapeHtml(position.surface) : "Вне сетки"}</p>`,
            "Забрать в инвентарь", () => importItem(item, actor, { id }));
        });
    });
}
