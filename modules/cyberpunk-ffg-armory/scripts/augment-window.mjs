import { augmentData, augmentSlots } from "./augment-state.mjs";
import { augmentEffects, canConfigureAugment, canMakeAugmentFixture, configureAugment, makeAugmentFixture,
  planAugmentTarget, setAugmentInstalled } from "./augments.mjs";
import { escapeHtml, promptForm, submitInventoryChange } from "./grid-editor.mjs";
import { moduleId } from "./profiles.mjs";

const anatomy = {
  head: [50, 8, "head"], eyes: [80, 14, "head"], ears: [22, 16, "head"], jaw: [80, 23, "head"],
  neural: [21, 26, "head"], torso: [50, 32, "body"], spine: [81, 52, "body"], organs: [50, 44, "body"],
  leftArm: [82, 39, "left"], rightArm: [18, 39, "right"], leftLeg: [75, 70, "left"], rightLeg: [25, 70, "right"],
};

function installIssue(actor, item, slot) {
  try { planAugmentTarget(actor, item, slot); }
  catch (error) { return error.message; }
  return "";
}

export const augmentFitting = {
  async install(itemId, slot) {
    if (!this.canEditActor) throw new Error("Этот персонаж доступен только для просмотра.");
    const item = this.actor.items.get(itemId);
    await setAugmentInstalled(item, true, { actor: this.actor, slot });
    this.navigation.augmentSlot = slot;
    await this.render();
    this.element.querySelector(`[data-action="removeAugment"][data-item-id="${CSS.escape(itemId)}"]`)?.focus();
  },
  preview(itemId, slot) {
    const item = this.actor.items.get(itemId);
    const issue = installIssue(this.actor, item, slot);
    if (issue) throw new Error(issue);
    return `${item.name} → ${augmentSlots.find(entry => entry.id === slot).label}`;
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
    this.navigation.augmentSlot = element.dataset.cpFitZone;
    await this.render();
    this.element.querySelector(`[data-cp-fit-zone="${CSS.escape(this.navigation.augmentSlot)}"]`)?.focus();
  },
  async installAugment(_event, element) {
    if (this.canEditActor) await submitInventoryChange(() => augmentFitting.install.call(this,
      element.dataset.itemId, element.dataset.augmentSlot));
  },
  async removeAugment(_event, element) {
    if (!this.canEditActor) return;
    const { itemId } = element.dataset;
    await submitInventoryChange(async () => {
      await setAugmentInstalled(this.actor.items.get(itemId), false);
      await this.render();
      this.element.querySelector(`[data-action="installAugment"][data-item-id="${CSS.escape(itemId)}"]`)?.focus();
    });
  },
  editAugment(_event, element) {
    if (this.canEditActor) this.actor.items.get(element.dataset.itemId)?.sheet?.render(true);
  },
  async setupAugment() {
    if (this.canEditActor) await submitInventoryChange(() => openAugmentSetup(this.actor));
  },
  async fixtureAugment() {
    if (this.canEditActor) await submitInventoryChange(() => makeAugmentFixture(this.actor));
  },
};

export function augmentView(actor, editable, selectedSlot = "head") {
  const installed = [];
  const available = [];
  for (const item of actor.items) {
    const data = augmentData(item);
    if (!data) continue;
    const slot = augmentSlots.find(({ id }) => id === data.slot);
    const issue = editable && !data.installed ? installIssue(actor, item, slot.id) : "";
    const entry = { id: item.id, name: item.name, img: item.img, slot: slot.label, slotId: slot.id,
      modifiers: augmentEffects(item).length, issue, draggable: editable && !issue && !data.installed };
    (data.installed ? installed : available).push(entry);
  }
  const zones = augmentSlots.map(({ id, label }) => {
    const [x, y, group] = anatomy[id];
    return { id, label, x, y, group, selected: id === selectedSlot,
      count: installed.filter(entry => entry.slotId === id).length };
  });
  const selection = zones.find(zone => zone.selected) ?? zones[0];
  return { installed, available, editable, zones, selection,
    installedInZone: installed.filter(entry => entry.slotId === selection.id).map(entry => entry.name).join(", "),
    image: `modules/${moduleId}/assets/augment/anatomy.png`,
    canSetup: editable && game.user.isGM && augmentOptions(actor).length > 0,
    canMakeFixture: editable && canMakeAugmentFixture(actor), canEdit: editable && game.user.isGM };
}
