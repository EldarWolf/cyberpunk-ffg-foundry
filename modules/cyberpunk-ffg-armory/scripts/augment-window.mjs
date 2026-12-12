import { augmentData, augmentSlots } from "./augment-state.mjs";
import { augmentEffectChanges, augmentEffects, canConfigureAugment, canMakeAugmentFixture, configureAugment, makeAugmentFixture,
  planAugmentTarget, setAugmentInstalled } from "./augments.mjs";
import { escapeHtml, promptForm, submitInventoryChange } from "./grid-editor.mjs";
import { itemDescription } from "./inventory-popovers.mjs";
import { moduleId } from "./profiles.mjs";

const anatomy = {
  head: [50, 8], ears: [18, 12], eyes: [82, 12], neural: [18, 29], jaw: [82, 29], torso: [50, 26], organs: [50, 43],
  rightArm: [18, 46], leftArm: [82, 46], spine: [82, 63], rightLeg: [22, 80], leftLeg: [78, 80],
};
const maxZoneIcons = 6;
const zoneById = id => augmentSlots.find(entry => entry.id === id);
const characteristics = { Brawn: "Сила", Agility: "Ловкость", Intellect: "Интеллект", Cunning: "Хитрость",
  Willpower: "Воля", Presence: "Харизма" };

function effectsView(item) {
  const add = globalThis.CONST?.ACTIVE_EFFECT_CHANGE_TYPES?.ADD ?? globalThis.CONST?.ACTIVE_EFFECT_MODES?.ADD ?? 2;
  return augmentEffects(item).map(effect => ({
    name: effect.name,
    disabled: effect.disabled,
    changes: augmentEffectChanges(effect).map(({ key, value, mode }) => {
      const property = /^system\.characteristics\.(\w+)\.value$/.exec(key)?.[1];
      const name = characteristics[property];
      const amount = Number(value);
      if (!name || !Number.isFinite(amount) || mode !== add) return { label: name ?? key, value };
      return { label: name, value: amount > 0 ? `+${amount}` : String(amount) };
    }),
  }));
}

export function previewAugmentInstallation(actor, item, slot, editable) {
  if (!editable) throw new Error("Этот персонаж доступен только для просмотра.");
  if (augmentData(item)?.installed) throw new Error("Этот аугмент уже установлен.");
  planAugmentTarget(actor, item, slot);
  return { itemId: item.id, slot };
}

function installIssue(actor, item, slot) {
  try { previewAugmentInstallation(actor, item, slot, true); }
  catch (error) { return error.message; }
  return "";
}

export const augmentFitting = {
  async stage(itemId, slot) {
    const item = this.actor.items.get(itemId);
    this.navigation.augmentDraft = previewAugmentInstallation(this.actor, item, slot, this.canEditActor);
    this.navigation.augmentSlot = slot;
    this.navigation.augmentItem = itemId;
    await this.render();
    this.element.querySelector("[data-cp-augment-preview]")?.focus();
  },
  preview(itemId, slot) {
    const item = this.actor.items.get(itemId);
    previewAugmentInstallation(this.actor, item, slot, this.canEditActor);
    return `${item.name} → ${zoneById(slot).label}`;
  },
};

function augmentOptions(actor) {
  return Array.from(actor.items).filter(item => item.isOwner && canConfigureAugment(item) && !augmentData(item)?.installed);
}

function openAugmentSetup(actor) {
  const items = augmentOptions(actor);
  if (!items.length) throw new Error("В инвентаре нет подходящего снаряжения.");
  const options = items.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("");
  const slots = augmentSlots.map(({ id, label }) => `<option value="${id}">${label}</option>`).join("");
  return promptForm("Настроить аугмент", `<fieldset class="cp-attachment-form">
    <label>Снаряжение <select name="item">${options}</select></label>
    <label>Слот <select name="slot">${slots}</select></label>
    <small>Эффекты настраиваются во вкладке Modifiers штатного листа предмета.</small>
    </fieldset>`, "Сохранить", values => configureAugment(actor.items.get(values.get("item")), values.get("slot")));
}

export const augmentActions = {
  async selectAugmentSlot(_event, element) {
    this.navigation.augmentSlot = element.closest("[data-cp-fit-zone]").dataset.cpFitZone;
    this.navigation.augmentItem = null;
    this.navigation.augmentDraft = null;
    await this.render();
    if (element.hasAttribute("data-cp-augment-overflow")) {
      this.element.querySelector("[data-cp-augment-zone-detail-heading]")?.focus();
    }
  },
  async selectAugment(_event, element) {
    const item = this.actor.items.get(element.dataset.itemId);
    const data = augmentData(item);
    if (!data) return;
    if (this.canEditActor && !data.installed && !installIssue(this.actor, item, data.slot)) {
      return augmentFitting.stage.call(this, item.id, data.slot);
    }
    this.navigation.augmentSlot = data.slot;
    this.navigation.augmentItem = item.id;
    this.navigation.augmentDraft = null;
    await this.render();
  },
  async cancelAugment() {
    const itemId = this.navigation.augmentDraft?.itemId;
    this.navigation.augmentDraft = null;
    await this.render();
    this.element.querySelector(`[data-action="selectAugment"][data-item-id="${CSS.escape(itemId ?? "")}"]`)?.focus();
  },
  async confirmAugment(_event, element) {
    const draft = this.navigation.augmentDraft;
    if (!this.canEditActor || !draft || this.applyingAugment) return;
    this.applyingAugment = true;
    element.disabled = true;
    try {
      await submitInventoryChange(async () => {
        const { itemId, slot } = draft;
        const item = this.actor.items.get(itemId);
        previewAugmentInstallation(this.actor, item, slot, this.canEditActor);
        await setAugmentInstalled(item, true, { actor: this.actor, slot });
        if (this.navigation.augmentDraft === draft) this.navigation.augmentDraft = null;
      });
      await this.render();
      this.element.querySelector(`[data-action="selectAugment"][data-item-id="${CSS.escape(draft.itemId)}"]`)?.focus();
    } finally { this.applyingAugment = false; }
  },
  async setupAugment() {
    if (this.canEditActor) await submitInventoryChange(() => openAugmentSetup(this.actor));
  },
  async fixtureAugment() {
    if (this.canEditActor) await submitInventoryChange(() => makeAugmentFixture(this.actor));
  },
};

export function bindAugmentIcons(root) {
  const bindings = new AbortController();
  const { signal } = bindings;
  const icon = ".cp-anatomy button[data-tooltip-text]";
  const updateImage = image => image.parentElement.toggleAttribute("data-loaded", image.complete && image.naturalWidth > 0);
  for (const event of ["load", "error"]) root.addEventListener(event, ({ target }) => {
    if (target.matches?.("[data-cp-augment-image]")) updateImage(target);
  }, { capture: true, signal });
  root.querySelectorAll("[data-cp-augment-image]").forEach(updateImage);
  root.addEventListener("focusin", ({ target }) => {
    if (target.matches(`${icon}:focus-visible`)) game.tooltip.activate(target);
  }, { signal });
  root.addEventListener("focusout", ({ target }) => {
    if (target.matches(icon) && game.tooltip.element === target && !target.matches(":hover")) game.tooltip.deactivate();
  }, { signal });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && event.target.matches(icon) && game.tooltip.element === event.target) {
      event.stopPropagation();
      event.preventDefault();
      game.tooltip.deactivate();
    }
  }, { signal });
  return () => {
    bindings.abort();
    if (game.tooltip.element && root.contains(game.tooltip.element)) game.tooltip.deactivate();
  };
}

export function augmentItemActions(item) {
  const data = augmentData(item);
  if (!data || !item.isOwner || !this.canEditActor) return [];
  const choices = [];
  if (data.installed) choices.push(["Снять", async () => {
    await setAugmentInstalled(item, false);
    this.navigation.augmentDraft = null;
    await this.render();
  }]);
  if (game.user.isGM) choices.push(["Лист предмета", () => item.sheet.render(true)]);
  return choices;
}

export function augmentView(actor, editable, selectedSlot = "head", selectedItem, draft) {
  const gm = editable && game.user.isGM;
  const installed = [];
  const available = [];
  for (const item of actor.items) {
    const data = augmentData(item);
    if (!data) continue;
    const slot = zoneById(data.slot);
    const issue = editable && !data.installed ? installIssue(actor, item, slot.id) : "";
    const entry = { id: item.id, name: item.name, img: item.img, slot: slot.label, slotId: slot.id,
      installed: data.installed, selected: item.id === selectedItem, issue, menu: editable && item.isOwner && (gm || data.installed),
      draggable: editable && !issue && !data.installed };
    (data.installed ? installed : available).push(entry);
  }
  const zones = Object.entries(anatomy).map(([id, [x, y]]) => {
    const { label } = zoneById(id);
    const items = installed.filter(entry => entry.slotId === id);
    const glyphArt = `modules/${moduleId}/assets/kontur-02/anatomy/${id}.svg`;
    return { id, label, glyphArt, x, y, selected: id === selectedSlot, count: items.length, items,
      icons: items.slice(0, maxZoneIcons), columns: Math.min(3, Math.max(1, items.length)),
      overflow: Math.max(0, items.length - maxZoneIcons) };
  });
  const selection = zones.find(zone => zone.selected) ?? zones[0];
  const entry = [...installed, ...available].find(entry => entry.id === selectedItem && entry.slotId === selection.id);
  const item = entry && actor.items.get(entry.id);
  const pending = entry && !entry.installed && editable && draft?.itemId === entry.id;
  const issue = pending ? installIssue(actor, item, draft.slot) : entry?.issue;
  const detail = entry && { ...entry, effects: effectsView(item), preview: pending,
    description: globalThis.document ? itemDescription(item, globalThis.document) : "",
    canConfirm: pending && !issue, issue, target: pending ? zoneById(draft.slot)?.label : undefined };
  return { installed, available, editable, zones, selection,
    detail, installedInZone: selection.items,
    image: `modules/${moduleId}/assets/augment/anatomy.png`,
    canSetup: gm && augmentOptions(actor).length > 0,
    canMakeFixture: editable && canMakeAugmentFixture(actor) };
}
