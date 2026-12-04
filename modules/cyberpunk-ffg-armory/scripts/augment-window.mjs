import { augmentData, augmentSlots } from "./augment-state.mjs";
import { augmentEffects, canConfigureAugment, canMakeAugmentFixture, configureAugment, makeAugmentFixture, setAugmentInstalled } from "./augments.mjs";
import { escapeHtml, promptForm, submitInventoryChange } from "./grid-editor.mjs";
import { moduleId } from "./profiles.mjs";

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

export function registerAugmentWindow() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new Map();

  class AugmentWindow extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-augments"], position: { width: 440, height: "auto" },
      actions: {
        async install(_event, element) {
          await submitInventoryChange(() => setAugmentInstalled(this.actor.items.get(element.dataset.itemId), true));
        },
        async remove(_event, element) {
          await submitInventoryChange(() => setAugmentInstalled(this.actor.items.get(element.dataset.itemId), false));
        },
        async edit(_event, element) {
          this.actor.items.get(element.dataset.itemId)?.sheet?.render(true);
        },
        async setup() {
          await submitInventoryChange(() => openAugmentSetup(this.actor));
        },
        async fixture() {
          await submitInventoryChange(() => makeAugmentFixture(this.actor));
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/augment-window.hbs` } };

    constructor(actor) {
      super({ window: { title: `Аугменты · ${actor.name}` } });
      this.actor = actor;
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const installed = [];
      const available = [];
      for (const item of this.actor.items) {
        const data = augmentData(item);
        if (!data) continue;
        const slot = augmentSlots.find(({ id }) => id === data.slot);
        const entry = { id: item.id, name: item.name, img: item.img, slot: slot.label, modifiers: augmentEffects(item).length };
        (data.installed ? installed : available).push(entry);
      }
      return { ...context, installed, available, canSetup: game.user.isGM && augmentOptions(this.actor).length > 0,
        canMakeFixture: canMakeAugmentFixture(this.actor), canEdit: game.user.isGM };
    }

    async close(options) {
      open.delete(this.actor.uuid);
      return super.close(options);
    }
  }

  const refresh = item => {
    const app = open.get(item?.actor?.uuid);
    if (app?.rendered) void app.render();
  };
  for (const event of ["createItem", "updateItem", "deleteItem"]) Hooks.on(event, refresh);
  for (const event of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
    Hooks.on(event, effect => { if (augmentData(effect.parent)) refresh(effect.parent); });
  }

  return async actor => {
    if (!actor.isOwner) return;
    let app = open.get(actor.uuid);
    if (!app) {
      app = new AugmentWindow(actor);
      open.set(actor.uuid, app);
    }
    await app.render({ force: true });
    app.bringToFront();
  };
}
