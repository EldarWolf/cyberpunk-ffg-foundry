import { openGridEditor, submitInventoryChange } from "./grid-editor.mjs";
import { canEditGeometry } from "./inventory.mjs";
import { configurePrimaryItem } from "./inventory-controls.mjs";
import { appendProfileTemplate } from "./profile-authoring.mjs";
import { moduleId } from "./profiles.mjs";
import { canAuthorItem, lockedAuthorItem } from "./item-authority.mjs";
import { categoryLabels, draftWorkshop, replacedCategories, saveWorkshop, workshopCategories } from "./workshop-draft.mjs";
import { categoryChoices, weaponWorkshopFields, workshopFields, workshopLists, workshopProfilesKey, workshopReferenceItems,
  workshopUsesProfiles } from "./workshop-fields.mjs";
import { bindWorkshopQualities } from "./workshop-qualities.mjs";

const overview = { id: "", label: "Предмет" };
const selectedProfile = '[data-action="selectProfile"][aria-pressed="true"]';

export function canOpenItemWorkshop(item, user) {
  return canAuthorItem(item, user) || lockedAuthorItem(item, user);
}

export function registerItemWorkshop(registry) {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new Map();
  const confirm = (title, content) => foundry.applications.api.DialogV2.confirm({ window: { title }, content, rejectClose: false });

  class ItemWorkshop extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cyberpunk-ffg-item-workshop"],
      position: { width: 860, height: 730 },
      window: { resizable: true },
      actions: {
        async selectPanel(_event, target) {
          const id = target.dataset.panelId;
          if (id === this.activeId || !canAuthorItem(this.item, game.user)) return;
          if (id && !this.panels().some(panel => panel.id === id)) return;
          this.activeId = id;
          return this.render();
        },
        editGeometry() {
          if (!this.dirty && canEditGeometry(this.item, game.user)) return openGridEditor(this.item);
        },
        editPrimary() {
          if (canAuthorItem(this.item, game.user)) return configurePrimaryItem(this.item);
        },
        selectCategory(_event, target) {
          if (!workshopCategories(this.item).includes(target.dataset.category)) return;
          this.draft.category = target.dataset.category;
          this.error = null;
          return this.render();
        },
        selectProfile(_event, target) {
          this.profileSelection[workshopProfilesKey(this.draft)] = Number(target.dataset.index);
          return this.renderProfileAction(selectedProfile);
        },
        useProfile() {
          if (this.profile) {
            this.draft.activeId = this.profile.id;
            return this.renderProfileAction(selectedProfile);
          }
        },
        addProfile() {
          const template = this.profiles.length ? "melee" : "native";
          const next = appendProfileTemplate(this.item, { profiles: this.profiles }, template).profiles.at(-1);
          this.profiles.push(next);
          this.profileSelection[workshopProfilesKey(this.draft)] = this.profiles.length - 1;
          return this.renderProfileAction('[name="profile.label"]');
        },
        duplicateProfile() {
          if (!this.profile) return;
          const id = appendProfileTemplate(this.item, { profiles: this.profiles }, "native").profiles.at(-1).id;
          this.profiles.push({ ...structuredClone(this.profile), id, label: `${this.profile.label} · копия` });
          this.profileSelection[workshopProfilesKey(this.draft)] = this.profiles.length - 1;
          return this.renderProfileAction('[name="profile.label"]');
        },
        async removeProfile() {
          if (!this.profile || !await confirm("Удалить профиль?", "Профиль будет удалён из черновика. Изменение вступит в силу после сохранения.")) return;
          const key = workshopProfilesKey(this.draft);
          this.profiles.splice(this.profileSelection[key], 1);
          this.profileSelection[key] = Math.max(0, this.profileSelection[key] - 1);
          return this.renderProfileAction(this.profile ? selectedProfile : '[data-action="addProfile"]');
        },
        selectSection(_event, target) {
          this.sectionIndex = Number(target.dataset.index);
          return this.render();
        },
        addSection() {
          const sections = this.draft.container.sections;
          sections.push({ id: foundry.utils.randomID(), label: `Секция ${sections.length + 1}`, w: 2, h: 2 });
          this.sectionIndex = sections.length - 1;
          return this.render();
        },
        async removeSection() {
          const sections = this.draft.container.sections;
          if (sections.length < 2 || !await confirm("Удалить секцию?", "Секция будет удалена из черновика. Изменение вступит в силу после сохранения.")) return;
          sections.splice(this.sectionIndex, 1);
          this.sectionIndex = Math.max(0, this.sectionIndex - 1);
          return this.render();
        },
        pickImage(_event, target) {
          const input = this.element.querySelector(`[name="${target.dataset.field}"]`);
          const Picker = foundry.applications.apps.FilePicker.implementation;
          new Picker({ type: "image", current: input.value, callback: path => {
            input.value = path;
            this.updateField(input);
          } }).browse();
        },
        async saveDraft() {
          const invalidRank = this.element.querySelector('[data-cp-quality-rank][aria-invalid="true"]');
          if (invalidRank) return invalidRank.focus();
          if (this.saving || !this.dirty) return;
          this.saving = true;
          try {
            const replacing = replacedCategories(this.draft);
            if (replacing.length && !await confirm("Сменить категорию?", "Перечисленные в мастерской настройки будут удалены при сохранении.")) return;
            await saveWorkshop(this.item, this.draft, Boolean(replacing.length));
            this.resetDraft({ keepSelection: true });
            await this.renderProfileAction(this.profile ? selectedProfile : '[data-action="addProfile"]');
          } catch (error) {
            this.error = error;
            if (error.profileIndex != null) this.profileSelection[workshopProfilesKey(this.draft)] = error.profileIndex;
            if (error.field === "profile.id") this.showId = true;
            await this.render();
          } finally {
            this.saving = false;
          }
        },
        async discardDraft() {
          await this.close();
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/item-workshop.hbs` } };

    constructor(item, sheet) {
      super({ window: { title: item.type === "weapon" ? "Мастерская" : `Мастерская · ${item.name}` } });
      this.item = item;
      this.sheet = sheet;
      this.activeId = "";
      this.mountedPanel = null;
      this.weaponDetails = {};
      this.resetDraft();
      if (this.weaponLayout) this.weaponFocus = selectedProfile;
    }

    resetDraft({ keepSelection } = {}) {
      const category = this.draft?.category;
      const previousId = keepSelection && this.profile?.id;
      this.draft = draftWorkshop(this.item);
      if (keepSelection && workshopCategories(this.item).includes(category)) this.draft.category = category;
      if (!keepSelection) {
        this.profileSelection = { platform: 0, attachment: 0 };
        this.sectionIndex = 0;
      }
      if (this.weaponLayout) this.profileSelection.platform = Math.max(0, this.profiles
        .findIndex(profile => profile.id === (previousId || this.draft.activeId)));
      this.initial = JSON.stringify(this.draft);
      this.error = null;
    }

    get dirty() { return this.initial !== JSON.stringify(this.draft); }

    get weaponLayout() { return this.item.type === "weapon" && this.draft.category === "weapon"; }

    get profiles() { return workshopProfilesKey(this.draft) === "attachment" ? this.draft.attachment.profiles : this.draft.profiles; }

    get profile() { return this.profiles[this.profileSelection[workshopProfilesKey(this.draft)]]; }

    get section() { return this.draft.container?.sections[this.sectionIndex]; }

    panels() {
      return canAuthorItem(this.item, game.user) ? registry.getItemSheetPanels(this.item, this.sheet) : [];
    }

    renderProfileAction(focus) {
      if (this.weaponLayout) this.weaponFocus = focus;
      return this.render();
    }

    async render(options) {
      for (const detail of this.element?.querySelectorAll("[data-cp-weapon-detail]") ?? []) {
        this.weaponDetails[detail.dataset.cpWeaponDetail] = detail.open;
      }
      return super.render(options);
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const available = this.panels();
      const panel = available.find(entry => entry.id === this.activeId);
      this.activeId = panel?.id ?? "";
      const tabs = [overview, ...available].map(({ id, label }) => ({ id, label, active: id === this.activeId }));
      const { draft, profile, section } = this;
      const editable = canAuthorItem(this.item, game.user);
      const profileIndex = this.profileSelection[workshopProfilesKey(draft)];
      const fields = workshopFields(draft, profile, section);
      const withError = fields => fields?.map(field => ({ ...field, error: this.error?.field === field.key ? this.error.message : null })) ?? [];
      const platformFields = withError(fields.fields);
      const profileFields = withError(fields.profiles);
      const references = workshopReferenceItems(this.item);
      const weaponWorkspace = this.weaponLayout && !panel && editable ? weaponWorkshopFields({ fields: platformFields, profiles: profileFields }) : null;
      const errorField = this.error?.field;
      return { ...context, tabs, panel, hasExtensions: available.length > 0, builtIn: !panel, editable,
        weaponWorkspace, weaponDetails: { ...this.weaponDetails,
          platform: this.weaponDetails.platform || errorField?.startsWith("stats.") || errorField?.startsWith("visual."),
          profile: this.weaponDetails.profile || errorField === "profile.id" || errorField?.startsWith("profile.houseRules."),
        },
        categories: categoryChoices(workshopCategories(this.item), draft.category), category: categoryLabels[draft.category],
        item: { name: this.item.name, img: this.item.img }, locked: Boolean(this.item.compendium?.locked),
        location: this.item.actor?.name ?? this.item.compendium?.title ?? "Предмет мира",
        augment: draft.category === "augment", simple: draft.category === "gear",
        fields: platformFields, profileFields, sectionFields: withError(fields.sectionFields),
        profilesVisible: workshopUsesProfiles(draft), canUseProfile: draft.category !== "attachment" && Boolean(profile),
        isActiveProfile: profile?.id === draft.activeId, profileRows: this.profiles.map(({ label, id }, index) => ({
          label: label || "Без названия", index, selected: index === profileIndex, active: draft.category !== "attachment" && id === draft.activeId,
        })),
        hasProfile: Boolean(profile), technicalId: profile?.id, showId: this.showId, idError: this.error?.field === "profile.id" ? this.error.message : null,
        sectionRows: draft.category === "container" ? draft.container?.sections.map(({ label }, index) => ({
          label: label || `Секция ${index + 1}`, index, selected: index === this.sectionIndex,
        })) : undefined,
        frame: draft.category === "container" && !draft.container, canRemoveSection: draft.container?.sections.length > 1,
        replacement: replacedCategories(draft).map(key => categoryLabels[key]).join(", "),
        lists: workshopLists(this.item, references), qualityReferences: references,
        listId: `cp-author-${this.id}`, dirty: this.dirty,
        error: this.error?.message, canEditGeometry: canEditGeometry(this.item, game.user), primary: this.item.type === "weapon",
      };
    }

    updateField(input) {
      this.updateDraftField(input.name, input.type === "checkbox" ? input.checked : input.value);
    }

    updateDraftField(key, value) {
      const { draft, profile, section } = this;
      if (key === "magazine") {
        if (value) profile.magazine ??= { family: "", capacity: 6, tracking: "perShot" };
        else delete profile.magazine;
      } else if (key.startsWith("profile.")) {
        if (key === "profile.id" && draft.activeId === profile.id) draft.activeId = value;
        foundry.utils.setProperty(profile, key.slice(8), value);
      } else if (key.startsWith("section.")) foundry.utils.setProperty(section, key.slice(8), value);
      else foundry.utils.setProperty(draft, key, value);
      const root = this.element;
      root.querySelector("[data-cp-author-status]").textContent = this.dirty ? "Есть несохранённые изменения" : "Все изменения сохранены";
      root.querySelector('[data-action="saveDraft"]').disabled = !this.dirty;
      const geometryStatus = root.querySelector("[data-cp-geometry-status]");
      if (geometryStatus) geometryStatus.hidden = !this.dirty;
      const geometry = root.querySelector('[data-action="editGeometry"]');
      if (geometry) geometry.disabled = this.dirty;
      if (key === "profile.label" || key === "section.label") {
        const row = root.querySelector(key === "profile.label" ? '[data-action="selectProfile"][aria-pressed="true"] span'
          : '[data-action="selectSection"][aria-pressed="true"] span');
        if (row) row.textContent = value || "Без названия";
      }
    }

    extensionContext(root) {
      return { root, item: this.item, sheet: this.sheet, user: game.user, app: this,
        editable: canAuthorItem(this.item, game.user), refresh: () => this.render(),
        run: submitInventoryChange };
    }

    async releasePanel() {
      const mounted = this.mountedPanel;
      this.mountedPanel = null;
      if (mounted?.panel.onClose) {
        await submitInventoryChange(() => mounted.panel.onClose(mounted.context));
      }
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.cleanQualities?.();
      this.cleanQualities = null;
      await this.releasePanel();
      const form = this.element.querySelector("[data-cp-author-form]");
      if (context.weaponWorkspace) {
        // Keep Foundry canvas shortcuts out of keyboard-operated workshop controls.
        for (const control of this.element.querySelectorAll(".cp-weapon-workshop :is(button, summary)")) {
          control.dataset.keyboardFocus = "true";
        }
      }
      if (form && context.editable) {
        this.cleanQualities = bindWorkshopQualities(form, [...context.fields, ...context.profileFields],
          context.qualityReferences, (key, value) => this.updateDraftField(key, value));
        form.addEventListener("input", event => {
          if (event.target.name) this.updateField(event.target);
        });
        form.addEventListener("change", async event => {
          if (!event.target.dataset.refresh) return;
          const key = event.target.name;
          await this.render();
          this.element.querySelector(`[name="${key}"]`)?.focus();
        });
        if (this.error?.field) {
          const invalid = form.querySelector(`[name="${this.error.field}"]`);
          (invalid ?? (context.weaponWorkspace && form.querySelector('[data-action="addProfile"]')))?.focus();
        } else if (context.weaponWorkspace && this.weaponFocus) {
          (form.querySelector(this.weaponFocus) ?? form.querySelector('[data-action="addProfile"]'))?.focus();
        }
        this.weaponFocus = null;
      }
      if (!context.panel || !canOpenItemWorkshop(this.item, game.user)) return;
      const root = this.element.querySelector("[data-cp-workshop-panel]");
      if (!root) return;
      const input = this.extensionContext(root);
      this.mountedPanel = { panel: context.panel, context: input };
      await submitInventoryChange(async () => {
        const content = await context.panel.render(input);
        if (this.mountedPanel?.context !== input || !root.isConnected) return;
        if (content instanceof HTMLElement) root.replaceChildren(content);
        else if (typeof (content?.html ?? content) === "string") root.innerHTML = content?.html ?? content;
        await context.panel.bind?.(input);
      });
    }

    async close(options) {
      if (!options?.discard && this.dirty
        && !await confirm("Закрыть мастерскую?", "Несохранённые изменения будут сброшены.")) return;
      open.delete(this.item.uuid);
      this.cleanQualities?.();
      this.cleanQualities = null;
      await this.releasePanel();
      const result = await super.close(options);
      if (this.item.type === "weapon" && !options?.discard) {
        const sheet = this.sheet?.element;
        (sheet?.[0] ?? sheet)?.querySelector?.(".cp-ffg-item-workshop")?.focus({ preventScroll: true });
      }
      return result;
    }
  }

  Hooks.on("deleteItem", item => {
    const app = open.get(item.uuid);
    if (app) void app.close({ discard: true });
  });

  return async (item, sheet = item?.sheet, { category } = {}) => {
    if (!canOpenItemWorkshop(item, game.user)) return;
    let app = open.get(item.uuid);
    if (!app) {
      app = new ItemWorkshop(item, sheet);
      open.set(item.uuid, app);
    }
    try {
      if (category && !app.dirty && canAuthorItem(item, game.user) && workshopCategories(item).includes(category)) {
        app.activeId = "";
        app.draft.category = category;
        if (!replacedCategories(app.draft).length && app.draft.savedCategories.includes(category)) app.initial = JSON.stringify(app.draft);
        await app.render({ force: true });
      } else if (!app.rendered) await app.render({ force: true });
      app.bringToFront();
      return app;
    } catch (error) {
      await app.close({ discard: true });
      throw error;
    }
  };
}
