import {
  applyBuild, attachment, attachmentFields, attachmentOptions, attachmentSlots, effectiveProfile,
  makeAttachmentFixture, missingAttachmentFixtures, previewBuild, saveAttachment, saveWeaponVisual, weaponSprite, weaponVisual,
} from "./attachments.mjs";
import { escapeHtml, promptForm, submitInventoryChange } from "./grid-editor.mjs";
import { makeShot, moduleId, platformState } from "./profiles.mjs";
import { mergeQualities, qualityEffects } from "./qualities.mjs";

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
    <label>Очки крепления <input type="number" min="0" name="hardpoints" value="${definition?.hardpoints ?? 0}"></label>
    ${textField("Добавить качества через запятую", "addQualities", definition?.addQualities?.map(entry => entry.rating ? `${entry.name} ${entry.rating}` : entry.name).join(","))}
    ${textField("Убрать качества через запятую", "removeQualities", definition?.removeQualities?.map(entry => entry.name).join(","))}
    <label>Добавляемые профили <textarea name="profiles" rows="5">${escapeHtml(JSON.stringify(definition?.profiles ?? [], null, 2))}</textarea></label>
    ${fields}</fieldset>`, "Сохранить", values => saveAttachment(item, values));
}

function openWeaponSetup(weapon, state, visual) {
  const slots = attachmentSlots.filter(entry => Boolean(entry.armour) === (weapon.type === "armour"))
    .map(({ key, label }) => `<label><input type="checkbox" name="${key}" ${visual.slots.some(slot => slot.key === key) ? "checked" : ""}> ${label}</label>`).join("");
  return promptForm(`Настройка верстака · ${weapon.name}`, `<fieldset class="cp-attachment-form">
    ${textField("Семейство оружия", "family", visual.family)}
    ${textField("Путь к спрайту оружия", "baseImage", visual.baseImage)}
    <div class="cp-slot-checks">${slots}</div>
    <small>Профили: ${state.profiles.map(profile => `${escapeHtml(profile.label)} — ${escapeHtml(profile.id)}`).join(", ")}</small>
    </fieldset>`, "Сохранить", values => saveWeaponVisual(weapon, values));
}

function buildStats(weapon, state, installed) {
  const defs = installed.map(entry => entry.definition);
  const qualities = mergeQualities(state?.armourQualities, defs);
  const effects = qualityEffects(qualities, weapon.system?.itemmodifier);
  const armour = weapon.type === "armour" && {
    soak: (Number(weapon.system.soak?.value) || 0) + effects.armourSoak + defs.reduce((total, entry) => total + (entry.soak ?? 0), 0),
    defence: Math.max(0, (Number(weapon.system.defence?.value) || 0) + effects.armourDefence
      + defs.reduce((total, entry) => total + (entry.defence ?? 0), 0)),
  };
  const profiles = (state?.profiles ?? []).map(profile => {
    const effective = effectiveProfile(profile, installed);
    const shot = makeShot(effective, { success: 0 });
    return { id: profile.id, label: profile.label, damage: shot.baseDamage, critical: shot.critical,
      boost: effective.attachmentBoost, setback: effective.attachmentSetback, mods: effective.attachmentNames.join(", ") };
  });
  return { armour, profiles, used: defs.reduce((sum, entry) => sum + (entry.hardpoints ?? 0), 0) };
}

function comparison(before, after) {
  const changes = [];
  function compare(label, left, right) {
    if (left !== right) changes.push(`${label} ${left} → ${right}`);
  }
  compare("Очки крепления", before.used, after.used);
  if (after.armour) {
    compare("Поглощение", before.armour.soak, after.armour.soak);
    compare("Защита", before.armour.defence, after.armour.defence);
  }
  for (const profile of after.profiles) {
    const prior = before.profiles.find(entry => entry.id === profile.id);
    if (!prior) {
      changes.push(`Профиль добавится · ${profile.label}`);
      continue;
    }
    compare(`${profile.label} · урон`, prior.damage, profile.damage);
    compare(`${profile.label} · крит`, prior.critical, profile.critical);
    compare(`${profile.label} · усиление`, prior.boost, profile.boost);
    compare(`${profile.label} · помеха`, prior.setback, profile.setback);
  }
  for (const prior of before.profiles) {
    if (!after.profiles.some(profile => profile.id === prior.id)) changes.push(`Профиль снимется · ${prior.label}`);
  }
  return changes;
}

export function planAttachmentDrop(draft, itemId, slot) {
  const { weapon } = draft;
  const item = weapon.actor.items.get(itemId);
  const visual = weaponVisual(weapon);
  const target = visual.slots.find(entry => entry.key === slot);
  if (!target) throw new Error("На предмете нет такой точки крепления.");
  const definition = attachment(item);
  if (!definition || definition.slot !== slot) throw new Error(`Обвес не подходит для точки «${target.label}».`);
  if (definition.family && definition.family !== visual.family) throw new Error("Обвес предназначен для другого семейства.");
  const selections = { ...draft.saved, [slot]: itemId };
  const other = Object.fromEntries(Object.entries(draft.selections)
    .filter(([key, value]) => key !== slot && value !== draft.saved[key]));
  const plan = previewBuild(weapon, selections, draft.original);
  const changes = comparison(buildStats(weapon, platformState(weapon), visual.installed),
    buildStats(weapon, plan.next, plan.installed));
  const text = [`${item.name} → ${target.label}`, ...changes,
    ...plan.returns.map(entry => `Возврат · ${entry.name} → ${entry.destination}`)].join(" · ");
  return { selections, other, returns: plan.returns, text };
}

function confirmReplacement(returns) {
  return foundry.applications.api.DialogV2.wait({
    window: { title: "Замена обвеса" },
    content: `<p>Установленный обвес вернётся в инвентарь.</p><ul>${returns
      .map(entry => `<li>${escapeHtml(entry.name)} → ${escapeHtml(entry.destination)}</li>`).join("")}</ul>`,
    rejectClose: false,
    buttons: [
      { action: "cancel", label: "Отмена", default: true },
      { action: "replace", label: "Заменить" },
    ],
  });
}

export const attachmentFitting = {
  preview(id, slot) { return planAttachmentDrop(this.workbenchDraft, id, slot).text; },
  async install(id, slot) {
    const draft = this.workbenchDraft;
    if (!this.canEditWorkbench || !draft) throw new Error("Верстак доступен только для просмотра.");
    const { selections, other, returns } = planAttachmentDrop(draft, id, slot);
    const original = draft.original;
    if (returns.length && await confirmReplacement(returns) !== "replace") {
      this.element?.querySelector(`[data-action="fitAttachment"][data-item-id="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    if (!this.canEditWorkbench || this.workbenchDraft !== draft) throw new Error("Предмет верстака изменился.");
    await applyBuild(draft.weapon, selections, original, returns);
    draft.reset();
    Object.assign(draft.selections, other);
    await this.render();
    this.element.querySelector(`select[data-slot="${CSS.escape(slot)}"]`)?.focus();
  },
};

export class WorkbenchDraft {
  constructor(weapon) {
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

  view({ editable, inline = false }) {
    const { weapon } = this;
    const state = platformState(weapon);
    const visual = weaponVisual(weapon, state);
    const candidates = editable ? attachmentOptions(weapon, visual) : [];
    const stale = JSON.stringify(visual) !== this.original || !state || !weapon.actor.items.has(weapon.id);
    const slots = visual.slots.map(slot => {
      const installed = visual.installed.find(entry => entry.definition.slot === slot.key);
      const choices = [{ value: "", label: "Без обвеса" }];
      if (installed) choices.push({ value: "installed", label: `${installed.name} · установлен` });
      choices.push(...candidates.filter(entry => entry.definition.slot === slot.key)
        .map(({ item }) => ({ value: item.id, label: item.name })));
      const selected = editable ? this.selections[slot.key] : installed ? "installed" : "";
      if (editable && !choices.some(({ value }) => value === selected)) this.selections[slot.key] = this.saved[slot.key] ?? "";
      return { ...slot, current: installed?.name, choices: choices.map(choice => ({
        ...choice, selected: choice.value === (editable ? this.selections[slot.key] : selected),
      })) };
    });
    let installed = visual.installed;
    let problem;
    let next = state;
    let returns;
    const dirty = slots.some(({ key }) => this.selections[key] !== this.saved[key]);
    if (!stale && editable && dirty) {
      try {
        const plan = previewBuild(weapon, this.selections, this.original);
        ({ installed, next, returns } = plan);
      } catch (error) {
        problem = error.message;
      }
    }
    const stats = buildStats(weapon, next, installed);
    const changes = comparison(buildStats(weapon, state, visual.installed), stats);
    const fitting = inline && editable && !stale;
    return { slots, ...stats, problem, returns, changes, fitting,
      available: fitting ? candidates.map(({ item, definition }) => ({
        id: item.id, name: item.name, img: item.img, slot: definition.slot,
        label: visual.slots.find(entry => entry.key === definition.slot).label,
      })) : [],
      capacity: visual.hardpoints, sprite: weaponSprite(visual, installed),
      editable, inline, stale, disabled: stale || !editable,
      canApply: editable && !problem && !stale && dirty,
      canSetup: editable && !stale && game.user.isGM,
      canMakeFixtures: editable && !stale && game.user.isGM && state?.fixture && missingAttachmentFixtures(weapon.actor).length > 0 };
  }
}

export const workbenchActions = {
  async fitAttachment(_event, element) {
    await submitInventoryChange(() => attachmentFitting.install.call(this, element.dataset.itemId, element.dataset.fitSlot));
  },
  async applyWorkbench() {
    const draft = this.workbenchDraft;
    if (!this.canEditWorkbench || !draft) return;
    await submitInventoryChange(async () => {
      const { original, selections: draftSelections } = draft;
      const selections = { ...draftSelections };
      const { returns } = previewBuild(draft.weapon, selections, original);
      const replaced = returns.filter(({ slot }) => selections[slot]);
      if (replaced.length && await confirmReplacement(replaced) !== "replace") {
        this.element?.querySelector('[data-action="applyWorkbench"]')?.focus();
        return;
      }
      if (!this.canEditWorkbench || this.workbenchDraft !== draft) throw new Error("Предмет верстака изменился.");
      await applyBuild(draft.weapon, selections, original, returns);
      draft.reset();
      await this.render();
    });
  },
  async resetWorkbench() {
    if (!this.canEditWorkbench || !this.workbenchDraft) return;
    this.workbenchDraft.reset();
    await this.render();
  },
  async setupWorkbench() {
    const draft = this.workbenchDraft;
    if (!this.canEditWorkbench || !game.user.isGM || !draft) return;
    const state = platformState(draft.weapon);
    if (!state) return;
    await openWeaponSetup(draft.weapon, state, weaponVisual(draft.weapon, state));
    draft.reset();
    await this.render();
  },
  async fixtureWorkbench() {
    const draft = this.workbenchDraft;
    if (!this.canEditWorkbench || !draft) return;
    await submitInventoryChange(() => makeAttachmentFixture(draft.weapon));
    await this.render();
  },
};

export function bindWorkbenchSelections(app) {
  const draft = app.workbenchDraft;
  for (const select of app.element.querySelectorAll(".cp-workbench select[data-slot]:enabled")) {
    select.onchange = async () => {
      if (!app.canEditWorkbench || app.workbenchDraft !== draft) return;
      const { slot } = select.dataset;
      draft.selections[slot] = select.value;
      await app.render();
      app.element?.querySelector(`select[data-slot="${CSS.escape(slot)}"]`)?.focus();
    };
  }
}

export function registerWorkbench() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new WeakMap();

  class Workbench extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-workbench"],
      position: { width: 580, height: "auto" },
      window: { resizable: true },
      actions: { ...workbenchActions, closeWorkbench() { return this.close(); } },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/workbench.hbs` } };

    constructor(weapon) {
      super({ window: { title: `Верстак · ${weapon.name}` } });
      this.weapon = weapon;
      this.workbenchDraft = new WorkbenchDraft(weapon);
    }

    get canEditWorkbench() { return this.weapon.isOwner && this.weapon.actor.isOwner; }

    async _prepareContext(options) {
      return { ...await super._prepareContext(options), ...this.workbenchDraft.view({ editable: this.canEditWorkbench }) };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      bindWorkbenchSelections(this);
    }

    async close(options) {
      open.delete(this.weapon);
      return super.close(options);
    }
  }

  Hooks.on("deleteItem", item => {
    const app = open.get(item);
    if (app) void app.close();
  });

  return async weapon => {
    if (!weapon.isOwner || !weapon.actor || !platformState(weapon)) return;
    let app = open.get(weapon);
    if (!app) {
      app = new Workbench(weapon);
      open.set(weapon, app);
    }
    await app.render({ force: true });
    app.bringToFront();
  };
}
