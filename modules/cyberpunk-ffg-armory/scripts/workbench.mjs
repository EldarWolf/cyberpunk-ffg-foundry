import {
  applyBuild, attachment, attachmentBudget, attachmentFields, attachmentOptions, buildPlacement, effectiveProfile, installedAssignments,
  makeAttachmentFixture, missingAttachmentFixtures, previewBuild, resolveBuild, saveAttachment, saveWeaponVisual, weaponSprite, weaponVisual,
} from "./attachments.mjs";
import { attachmentCategories, attachmentCategory, attachmentPlatformLabels } from "./attachment-categories.mjs";
import { bindFittingDrag } from "./fitting-drag.mjs";
import { mountSprites } from "./sprite-renderer.mjs";
import { spriteLibraryChanged } from "./sprite-layout.mjs";
import { escapeHtml, promptForm, submitInventoryChange } from "./grid-editor.mjs";
import { requireInventoryAccess } from "./inventory.mjs";
import { makeShot, moduleId, platformState } from "./profiles.mjs";
import { mergeQualities, qualityEffects } from "./qualities.mjs";

const textField = (label, name, value) => `<label>${label}<input name="${name}" value="${escapeHtml(value ?? "")}"></label>`;

export function openAttachmentEditor(item) {
  const definition = attachment(item);
  const selected = attachmentCategory(definition)?.key;
  const categories = attachmentCategories.map(({ key, label, kind }) =>
    `<option value="${key}" ${selected === key ? "selected" : ""}>${attachmentPlatformLabels[kind]} · ${label}</option>`).join("");
  const fields = attachmentFields.map(({ key, label }) =>
    `<label>${label}<input type="number" step="1" name="${key}" value="${definition?.[key] ?? 0}" required></label>`).join("");
  return promptForm(`Обвес · ${item.name}`, `<fieldset class="cp-attachment-form">
    <label>Категория обвеса <select name="category"><option value="">Выбери категорию</option>${categories}</select></label>
    ${definition && !selected ? `<small>Старый ключ «${escapeHtml(definition.category ?? definition.slot)}». Категорию можно назначить вручную.</small>` : ""}
    ${textField("Совместимое семейство", "family", definition?.family)}
    ${textField("ID профиля (пусто для всех)", "profileId", definition?.profileId)}
    ${textField("Путь к слою", "layerImage", definition?.layerImage)}
    <label>Очки крепления <input type="number" min="0" name="hardpoints" value="${definition?.hardpoints ?? 0}"></label>
    ${textField("Добавить качества через запятую", "addQualities", definition?.addQualities?.map(entry => entry.rating ? `${entry.name} ${entry.rating}` : entry.name).join(","))}
    ${textField("Убрать качества через запятую", "removeQualities", definition?.removeQualities?.map(entry => entry.name).join(","))}
    <label>Добавляемые профили <textarea name="profiles" rows="5">${escapeHtml(JSON.stringify(definition?.profiles ?? [], null, 2))}</textarea></label>
    ${fields}
    <fieldset class="cp-attachment-form cp-attachment-dimensions">
      <legend>Габариты на сетке</legend>
      <label>Δ ширины, клетки <input type="number" step="1" name="widthDelta" value="${escapeHtml(definition?.widthDelta ?? 0)}" required></label>
      <label>Δ высоты, клетки <input type="number" step="1" name="heightDelta" value="${escapeHtml(definition?.heightDelta ?? 0)}" required></label>
    </fieldset></fieldset>`, "Сохранить", values => saveAttachment(item, values));
}

export function openWeaponSetup(weapon, state = platformState(weapon), visual = weaponVisual(weapon, state)) {
  const armour = visual.kind === "armour";
  const kinds = ["ranged", "melee"].map(kind => `<option value="${kind}" ${state?.workbench?.kind === kind ? "selected" : ""}>${attachmentPlatformLabels[kind]}</option>`).join("");
  return promptForm(`Настройка верстака · ${weapon.name}`, `<fieldset class="cp-attachment-form">
    ${textField(armour ? "Семейство брони" : "Семейство оружия", "family", visual.family)}
    ${textField(armour ? "Спрайт брони" : "Спрайт оружия", "baseImage", visual.baseImage)}
    ${armour ? "" : `<label>Тип платформы <select name="kind"><option value="">По основному профилю</option>${kinds}</select></label>`}
    ${armour ? "" : `<small>Профили: ${(state?.profiles ?? []).map(profile => `${escapeHtml(profile.label)} — ${escapeHtml(profile.id)}`).join(", ")}</small>`}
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
      boost: effective.attachmentBoost, setback: effective.attachmentSetback };
  });
  return { armour, profiles };
}

function buildEffects(before, after) {
  const effects = [];
  function add(label, delta, stat) {
    if (delta) effects.push(`${label}${delta > 0 ? "+" : "−"}${Math.abs(delta)} ${stat}`);
  }
  if (after.armour) {
    add("", after.armour.soak - before.armour.soak, "к поглощению");
    add("", after.armour.defence - before.armour.defence, "к защите");
  }
  for (const profile of after.profiles) {
    const prior = before.profiles.find(entry => entry.id === profile.id);
    if (!prior) {
      effects.push(`Добавится профиль «${profile.label}»`);
      continue;
    }
    const label = `${profile.label}: `;
    add(label, profile.damage - prior.damage, "к урону");
    add(label, profile.critical - prior.critical, "к порогу крита");
    add(label, profile.boost - prior.boost, "к усилению");
    add(label, profile.setback - prior.setback, "к помехам");
  }
  for (const prior of before.profiles) {
    if (!after.profiles.some(profile => profile.id === prior.id)) effects.push(`Снимется профиль «${prior.label}»`);
  }
  return effects;
}

export function planAttachmentDrop(draft, itemId) {
  const { weapon } = draft;
  const visual = weaponVisual(weapon);
  const options = attachmentOptions(weapon, visual);
  const candidate = options.find(({ item }) => item.id === itemId);
  if (!candidate) throw new Error("Модуль недоступен или несовместим с предметом.");
  const { item, definition } = candidate;
  const { key } = attachmentCategory(definition);
  const selections = { ...draft.selections, [key]: itemId };
  try {
    const plan = previewBuild(weapon, selections, draft.original);
    const text = [item.name, ...plan.returns.map(entry => `Снимется ${entry.name}`)].join(" · ");
    return { selections, returns: plan.returns, text };
  } catch (error) {
    const replaced = installedAssignments(visual).get(key);
    return { selections, text: [item.name, replaced && `Снимется ${replaced.name}`, error.message].filter(Boolean).join(" · ") };
  }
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

export class WorkbenchDraft {
  constructor(weapon) {
    this.weapon = weapon;
    this.reset();
  }

  reset() {
    const visual = weaponVisual(this.weapon);
    this.original = JSON.stringify(visual);
    const installed = installedAssignments(visual);
    this.selections = Object.fromEntries([
      ...visual.slots.map(({ key }) => [key, ""]), ...Array.from(installed.keys(), key => [key, "installed"]),
    ]);
    this.saved = { ...this.selections };
  }

  get dirty() {
    return Object.keys(this.saved).some(slot => this.selections[slot] !== this.saved[slot]);
  }

  view({ editable }) {
    const { weapon } = this;
    const state = platformState(weapon);
    const visual = weaponVisual(weapon, state);
    const candidates = editable ? attachmentOptions(weapon, visual) : [];
    const stale = JSON.stringify(visual) !== this.original || !state || !weapon.actor.items.has(weapon.id);
    let installed = visual.installed;
    let problem;
    let next = state;
    let dimensions;
    const dirty = this.dirty;
    if (!stale && editable) {
      try {
        installed = resolveBuild(visual, candidates, this.selections);
        if (dirty) {
          const { before, after } = buildPlacement(weapon, visual.installed, installed);
          if (before.w !== after.w || before.h !== after.h) {
            dimensions = `Габариты ${before.w}×${before.h} → ${after.w}×${after.h}`;
          }
          const plan = previewBuild(weapon, this.selections, this.original);
          ({ installed, next } = plan);
        }
      } catch (error) {
        problem = error.message;
      }
    }
    const saved = installedAssignments(visual);
    const savedKeys = new Map(Array.from(saved, ([key, entry]) => [entry, key]));
    const parts = installed.map(entry => {
      const { hardpoints = 0 } = entry.definition;
      const category = attachmentCategory(entry.definition);
      const slot = savedKeys.get(entry) ?? category.key;
      const current = saved.get(slot);
      return { slot, name: entry.name, cost: hardpoints, replaces: current !== entry && current?.name,
        category: category?.label ?? "Без категории", legacyKey: !category && (entry.definition.category ?? entry.definition.slot) };
    });
    const stats = buildStats(weapon, next, installed);
    const effects = buildEffects(buildStats(weapon, state, visual.installed), stats);
    if (dimensions) effects.push(dimensions);
    const fitting = editable && !stale;
    const budget = attachmentBudget(visual, installed);
    return { parts, ...stats, budget, dirty, problem, effects, fitting,
      fill: budget.capacity > 0 ? Math.min(100, 100 * budget.used / budget.capacity) : budget.used ? 100 : 0,
      available: fitting ? candidates.map(({ item, definition }) => ({
        id: item.id, name: item.name, img: item.img,
        cost: definition.hardpoints ?? 0, category: attachmentCategory(definition).label,
        selected: this.selections[attachmentCategory(definition).key] === item.id,
        effects: [
          ...attachmentFields.filter(({ key }) => definition[key]).map(({ key, label }) =>
            `${label} ${definition[key] > 0 ? "+" : ""}${definition[key]}`),
          ...(definition.profiles ?? []).map(({ label }) => `Профиль · ${label}`),
          ...(definition.addQualities ?? []).map(({ name }) => `Добавляет · ${name}`),
          ...(definition.removeQualities ?? []).map(({ name }) => `Снимает · ${name}`),
        ],
      })) : [],
      sprite: weaponSprite(visual, installed, weapon),
      editable, stale,
      canApply: editable && !problem && !stale && dirty,
      canSetup: editable && !stale && game.user.isGM,
      canMakeFixtures: editable && !stale && game.user.isGM && state?.fixture && missingAttachmentFixtures(weapon.actor).length > 0 };
  }
}

export const workbenchActions = {
  async stageAttachment(_event, element) {
    await submitInventoryChange(() => this.stage(element.dataset.itemId));
  },
  async removeAttachment(_event, element) {
    if (!this.canEditWorkbench || this.applying) return;
    const { slot } = element.dataset;
    const { saved, selections } = this.workbenchDraft;
    if (!Object.hasOwn(saved, slot)) return;
    selections[slot] = "";
    await this.render();
  },
  async applyWorkbench() {
    const draft = this.workbenchDraft;
    if (!this.canEditWorkbench || !draft?.dirty || this.applying) return;
    this.applying = true;
    try { await submitInventoryChange(async () => {
      const { original, selections: draftSelections } = draft;
      const selections = { ...draftSelections };
      const { returns, placement } = previewBuild(draft.weapon, selections, original);
      const replaced = returns.filter(({ slot }) => selections[slot]);
      if (replaced.length && await confirmReplacement(replaced) !== "replace") {
        this.element?.querySelector('[data-action="applyWorkbench"]')?.focus();
        return;
      }
      if (!this.canEditWorkbench || this.workbenchDraft !== draft) throw new Error("Предмет верстака изменился.");
      await applyBuild(draft.weapon, selections, original, returns, placement);
      draft.reset();
    }); } finally { this.applying = false; }
    await this.render();
  },
  async resetWorkbench() {
    if (!this.canEditWorkbench || !this.workbenchDraft || this.applying) return;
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

export function registerWorkbench() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new Map();

  class Workbench extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-workbench"],
      position: { width: 830, height: 645 },
      window: { resizable: true },
      actions: workbenchActions,
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/workbench.hbs` } };

    constructor(weapon) {
      super({ window: { title: `Модификация · ${weapon.name}` } });
      this.weapon = weapon;
      this.workbenchDraft = new WorkbenchDraft(weapon);
    }

    get canEditWorkbench() {
      const { actor, id, isOwner } = this.weapon;
      return Boolean(isOwner && actor?.isOwner && actor.items.has(id));
    }

    async stage(id) {
      if (!this.canEditWorkbench || this.applying) return;
      const draft = this.workbenchDraft;
      draft.selections = planAttachmentDrop(draft, id).selections;
      await this.render();
    }

    async _prepareContext(options) {
      return { ...await super._prepareContext(options), ...this.workbenchDraft.view({ editable: this.canEditWorkbench }) };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.cleanFitting?.();
      const root = this.element.querySelector(".cp-workbench");
      mountSprites(root);
      this.cleanFitting = context.fitting ? bindFittingDrag(root,
        id => planAttachmentDrop(this.workbenchDraft, id).text, id => this.stage(id)) : undefined;
    }

    refreshBuild() {
      if (this.refreshFrame) return;
      this.refreshFrame = requestAnimationFrame(() => {
        this.refreshFrame = undefined;
        if (this.rendered && !this.applying && !this.closingDraft) void this.render();
      });
    }

    async render(options) {
      const before = this.element?.querySelector(".cp-modification-scroll");
      const scrollTop = before?.scrollTop ?? 0;
      const active = before?.ownerDocument.activeElement;
      const focus = this.element?.contains(active) && active.dataset.focusKey;
      const result = await super.render(options);
      const after = this.element?.querySelector(".cp-modification-scroll");
      if (after) after.scrollTop = scrollTop;
      if (focus && !active.isConnected) {
        (this.element.querySelector(`[data-focus-key="${CSS.escape(focus)}"]:enabled`)
          ?? this.element.querySelector('[data-cp-modification-heading]'))?.focus({ preventScroll: true });
      }
      return result;
    }

    async close({ discardDraft = false, ...options } = {}) {
    if (this.closingDraft || this.applying && !discardDraft) return this;
    this.closingDraft = true;
      try {
        if (this.workbenchDraft.dirty && !discardDraft) {
          const result = await foundry.applications.api.DialogV2.wait({
            window: { title: "Закрыть черновик модификации?" },
            content: "<p>Несохранённые изменения сборки будут сброшены.</p>",
            rejectClose: false,
            buttons: [{ action: "continue", label: "Продолжить редактирование", default: true },
              { action: "discard", label: "Закрыть без сохранения" }],
          });
          if (result !== "discard") return this;
        }
        cancelAnimationFrame(this.refreshFrame);
        this.refreshFrame = undefined;
        this.cleanFitting?.();
        const result = await super.close(options);
        open.delete(this.weapon.uuid);
        this.restoreFocus?.(true);
        return result;
      } finally { this.closingDraft = false; }
    }
  }

  for (const event of ["createItem", "updateItem", "deleteItem"]) Hooks.on(event, item => {
    for (const app of open.values()) {
      if (app.weapon.actor?.uuid !== item.actor?.uuid || !app.rendered || app.applying || app.closingDraft) continue;
      if (event === "deleteItem" && app.weapon.id === item.id) void app.close({ discardDraft: true });
      else app.refreshBuild();
    }
  });
  Hooks.on(spriteLibraryChanged, () => {
    for (const app of open.values()) app.refreshBuild();
  });

  return async (weapon, { restoreFocus } = {}) => {
    if (!weapon?.isOwner || !weapon.actor?.isOwner || !weapon.actor.items.has(weapon.id) || !platformState(weapon)) return;
    requireInventoryAccess(weapon);
    let app = open.get(weapon.uuid);
    if (!app) {
      app = new Workbench(weapon);
      open.set(weapon.uuid, app);
    }
    app.restoreFocus = restoreFocus ?? app.restoreFocus;
    if (!app.rendered) await app.render({ force: true });
    app.bringToFront();
    app.element.querySelector('[data-cp-modification-heading]')?.focus({ preventScroll: true });
  };
}
