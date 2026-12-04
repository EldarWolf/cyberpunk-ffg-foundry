import {
  applyBuild, attachment, attachmentFields, attachmentOptions, attachmentSlots, effectiveProfile,
  makeAttachmentFixture, missingAttachmentFixtures, resolveBuild, saveAttachment, saveWeaponVisual, weaponSprite, weaponVisual,
} from "./attachments.mjs";
import { escapeHtml, promptForm, submitInventoryChange } from "./grid-editor.mjs";
import { makeShot, moduleId, weaponState } from "./profiles.mjs";

const textField = (label, name, value) => `<label>${label}<input name="${name}" value="${escapeHtml(value ?? "")}"></label>`;

export function openAttachmentEditor(item) {
  const definition = attachment(item);
  const slots = attachmentSlots.map(({ key, label }) => `<option value="${key}" ${definition?.slot === key ? "selected" : ""}>${label}</option>`).join("");
  const fields = attachmentFields.map(({ key, label }) =>
    `<label>${label}<input type="number" step="1" name="${key}" value="${definition?.[key] ?? 0}" required></label>`).join("");
  return promptForm(`Обвес · ${item.name}`, `<fieldset class="cp-attachment-form">
    <label>Слот <select name="slot">${slots}</select></label>
    ${textField("Семейство оружия", "family", definition?.family)}
    ${textField("ID профиля (пусто для всех)", "profileId", definition?.profileId)}
    ${textField("Путь к слою", "layerImage", definition?.layerImage)}
    ${fields}</fieldset>`, "Сохранить", values => saveAttachment(item, values));
}

function openWeaponSetup(weapon, state, visual) {
  const slots = attachmentSlots.map(({ key, label }) => `<label><input type="checkbox" name="${key}" ${visual.slots.some(slot => slot.key === key) ? "checked" : ""}> ${label}</label>`).join("");
  return promptForm(`Настройка верстака · ${weapon.name}`, `<fieldset class="cp-attachment-form">
    ${textField("Семейство оружия", "family", visual.family)}
    ${textField("Путь к спрайту оружия", "baseImage", visual.baseImage)}
    <div class="cp-slot-checks">${slots}</div>
    <small>Профили: ${state.profiles.map(profile => `${escapeHtml(profile.label)} — ${escapeHtml(profile.id)}`).join(", ")}</small>
    </fieldset>`, "Сохранить", values => saveWeaponVisual(weapon, values));
}

export function registerWorkbench() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new WeakMap();

  class Workbench extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-workbench"],
      position: { width: 580, height: "auto" },
      window: { resizable: true },
      actions: {
        async apply() {
          await submitInventoryChange(async () => {
            await applyBuild(this.weapon, this.selections, this.original);
            this.reset();
            await this.render();
          });
        },
        async cancel() {
          await this.close();
        },
        async setup() {
          const state = weaponState(this.weapon);
          await openWeaponSetup(this.weapon, state, weaponVisual(this.weapon, state));
          this.reset();
          await this.render();
        },
        async fixtures() {
          await submitInventoryChange(() => makeAttachmentFixture(this.weapon));
          await this.render();
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/workbench.hbs` } };

    constructor(weapon) {
      super({ window: { title: `Верстак · ${weapon.name}` } });
      this.weapon = weapon;
      this.reset();
    }

    reset() {
      const visual = weaponVisual(this.weapon);
      this.original = JSON.stringify(visual);
      this.selections = Object.fromEntries(visual.slots.map(({ key }) => [key,
        visual.installed.some(entry => entry.definition.slot === key) ? "installed" : "",
      ]));
      this.saved = { ...this.selections };
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const state = weaponState(this.weapon);
      const visual = weaponVisual(this.weapon, state);
      const candidates = attachmentOptions(this.weapon, visual);
      const stale = JSON.stringify(visual) !== this.original || !state || !this.weapon.actor.items.has(this.weapon.id);
      const slots = visual.slots.map(slot => {
        const installed = visual.installed.find(entry => entry.definition.slot === slot.key);
        const choices = [{ value: "", label: "Без обвеса" }];
        if (installed) choices.push({ value: "installed", label: `${installed.name} · установлен` });
        choices.push(...candidates.filter(entry => entry.definition.slot === slot.key)
          .map(({ item }) => ({ value: item.id, label: item.name })));
        if (!choices.some(({ value }) => value === this.selections[slot.key])) this.selections[slot.key] = this.saved[slot.key] ?? "";
        return { ...slot, choices: choices.map(choice => ({ ...choice, selected: choice.value === this.selections[slot.key] })) };
      });
      const installed = stale ? visual.installed : resolveBuild(visual, candidates, this.selections);
      const profiles = (state?.profiles ?? []).map(profile => {
        const effective = effectiveProfile(profile, installed);
        const shot = makeShot(effective, { success: 0 });
        return { label: profile.label, damage: shot.baseDamage, critical: shot.critical,
          boost: effective.attachmentBoost, setback: effective.attachmentSetback, mods: effective.attachmentNames.join(", ") };
      });
      return { ...context, slots, profiles, sprite: weaponSprite(visual, installed),
        stale, canApply: !stale && slots.some(({ key }) => this.selections[key] !== this.saved[key]),
        canSetup: !stale && game.user.isGM,
        canMakeFixtures: !stale && game.user.isGM && state?.fixture && missingAttachmentFixtures(this.weapon.actor).length > 0 };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.element.querySelectorAll("select[data-slot]").forEach(select => select.addEventListener("change", async () => {
        const { slot } = select.dataset;
        this.selections[slot] = select.value;
        await this.render();
        this.element.querySelector(`select[data-slot="${slot}"]`)?.focus();
      }));
    }

    async close(options) {
      open.delete(this.weapon);
      return super.close(options);
    }
  }

  return async weapon => {
    if (!weapon.isOwner || !weaponState(weapon)) return;
    let app = open.get(weapon);
    if (!app) {
      app = new Workbench(weapon);
      open.set(weapon, app);
    }
    await app.render({ force: true });
    app.bringToFront();
  };
}
