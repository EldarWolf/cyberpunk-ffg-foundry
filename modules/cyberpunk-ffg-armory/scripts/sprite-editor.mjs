import { attachment, compatibleAttachment, spriteBaseImage, weaponSprite, weaponVisual } from "./attachments.mjs";
import { moduleId } from "./profiles.mjs";
import { canEditSprite, composeSprite, pictureLayerKey, pngAnchors, readSpriteLayout, saveSpriteLayout, spriteLayout,
  upgradeLayerKey, upgradeMaskKey } from "./sprite-layout.mjs";
import { bindSpriteMask } from "./sprite-mask-tool.mjs";
import { renderSpriteCanvas } from "./sprite-renderer.mjs";

const basename = path => path.split("/").at(-1);
const transformFields = [
  { key: "x", label: "X основы", min: -8192, max: 8192 },
  { key: "y", label: "Y основы", min: -8192, max: 8192 },
  { key: "scale", label: "Масштаб", min: 0.05, max: 8 },
  { key: "rotation", label: "Поворот, °", min: -360, max: 360 },
];
const anchorFields = [{ key: "x", label: "X в PNG" }, { key: "y", label: "Y в PNG" }];
const zoomLevels = [25, 50, 75, 100, 150, 200];
const normalize = (field, value) => Math.min(field.max, Math.max(field.min, value));

export function registerSpriteEditor() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  const open = new Map();

  class SpriteEditor extends HandlebarsApplicationMixin(ApplicationV2) {
    static PARTS = { body: { template: `modules/${moduleId}/templates/sprite-editor.hbs` } };
    static DEFAULT_OPTIONS = {
      classes: ["cp-sprite-author-window"],
      position: { width: 940, height: 740 },
      window: { resizable: true },
      actions: {
        browse(_event, button) {
          const field = this.element.querySelector(`[data-sprite-${button.dataset.field}]`);
          return this.pickImage(field.value || (button.dataset.field === "base" ? field.placeholder : ""), src => {
            if (!field.isConnected) return;
            field.value = src;
            field.dispatchEvent(new Event("change", { bubbles: true }));
          });
        },
        addImage() {
          const current = this.picture?.src ?? `worlds/${game.world.id}`;
          return this.pickImage(current, src => {
            if (!/\.png(?:[?#].*)?$/i.test(src)) return ui.notifications.warn("Выбери изображение PNG.");
            const id = foundry.utils.randomID();
            this.draft.images.push({ id, src, name: basename(src).replace(/\.png$/i, ""),
              visible: true, x: 0, y: 0, scale: 1, rotation: 0, mask: null });
            this.selected = pictureLayerKey(id);
            this.draft.order.push(this.selected);
            this.target = "overlay";
            this.brush = null;
            void this.render();
          });
        },
        pickLayer(_event, button) {
          this.selected = button.dataset.layerKey;
          this.target = "overlay";
          this.brush = null;
          return this.render();
        },
        addLayer() {
          const src = this.element.querySelector("[data-sprite-add]").value.trim();
          if (!src) return ui.notifications.warn("Укажи путь к PNG.");
          const key = upgradeLayerKey(src);
          if (!this.draft.order.includes(key)) {
            this.draft.layers.push({ src, x: 0, y: 0, scale: 1, rotation: 0, mask: null });
            this.draft.order.push(key);
          }
          this.selected = key;
          this.hidden.delete(key);
          this.target = "overlay";
          this.brush = null;
          return this.render();
        },
        removeLayer() {
          const index = this.draft.order.indexOf(this.selected);
          if (index < 0) return;
          if (this.picture) this.draft.images = this.draft.images.filter(row => row !== this.picture);
          else this.draft.layers = this.draft.layers.filter(row => row !== this.upgrade);
          this.draft.order.splice(index, 1);
          this.hidden.delete(this.selected);
          this.selected = this.draft.order[index] ?? this.draft.order.at(-1) ?? "base";
          this.target = "overlay";
          this.brush = null;
          return this.render();
        },
        toggleLayer() {
          if (this.picture) this.picture.visible = !this.picture.visible;
          else if (this.hidden.has(this.selected)) this.hidden.delete(this.selected);
          else this.hidden.add(this.selected);
          this.brush = null;
          return this.render();
        },
        moveLayer(_event, button) {
          const rows = this.draft.order;
          const index = rows.indexOf(this.selected);
          const target = index + Number(button.dataset.direction);
          if (index < 0 || !rows[target]) return;
          [rows[index], rows[target]] = [rows[target], rows[index]];
          return this.render();
        },
        maskTools() {
          this.maskToolsOpen = !this.maskToolsOpen;
          this.brush = null;
          return this.render();
        },
        shape(_event, button) {
          if (!this.maskGeometry()) return ui.notifications.warn("Для маски нужен видимый PNG выбранного слоя.");
          this.brush = button.dataset.shape;
          return this.render();
        },
        finishMask() {
          if (!this.maskTool?.finish()) ui.notifications.warn("Поставь хотя бы три вершины многоугольника.");
        },
        cancelMask() { return this.cancelMask(); },
        toggleMask() {
          if (this.mask) this.mask.enabled = !this.mask.enabled;
          return this.render();
        },
        removeMask() {
          this.mask = null;
          return this.cancelMask();
        },
        reset() {
          this.reset();
          return this.render();
        },
        cancel() { return this.close({ discard: true }); },
        async save() {
          if (this.saving || !this.dirty) return;
          this.saving = true;
          this.updateSave();
          try {
            await saveSpriteLayout(this.item, this.draft, this.original, this.changedAnchors, this.originalAnchors);
            await this.close({ discard: true });
          } catch (error) {
            ui.notifications.warn(error.message);
          } finally {
            this.saving = false;
            this.updateSave();
          }
        },
      },
    };

    constructor(item) {
      super({ window: { title: `Спрайт · ${item.name}` } });
      this.item = item;
      this.original = readSpriteLayout(item);
      this.originalAnchors = pngAnchors();
      this.zoom = 75;
      this.reset();
    }

    reset() {
      this.draft = structuredClone(this.original);
      this.changedAnchors = new Map();
      this.hidden = new Set();
      this.selected = "base";
      this.target = "overlay";
      this.maskToolsOpen = false;
      this.brush = null;
    }

    pickImage(current, callback) {
      const { implementation: FilePicker } = foundry.applications.apps.FilePicker;
      return new FilePicker({ type: "image", current,
        callback: src => { if (this.rendered && canEditSprite(this.item, game.user)) callback(src); },
      }).render({ force: true });
    }

    get picture() { return this.draft.images.find(row => pictureLayerKey(row.id) === this.selected); }
    get upgrade() { return this.draft.layers.find(row => upgradeLayerKey(row.src) === this.selected); }
    get layer() { return this.picture ?? this.upgrade; }
    get targetLayer() { return this.target === "underlay" ? this.upgrade?.underlay : this.layer; }
    get mask() { return this.selected === "base" ? this.draft.baseMask : this.targetLayer?.mask; }
    set mask(value) {
      if (this.selected === "base") this.draft.baseMask = value;
      else if (this.targetLayer) this.targetLayer.mask = value;
    }
    get layerHidden() { return this.hidden.has(this.selected) || this.picture?.visible === false; }
    get dirty() {
      return this.changedAnchors.size > 0 || JSON.stringify(this.draft) !== JSON.stringify(this.original);
    }

    setAnchor(key, value) {
      const src = this.upgrade.src;
      const current = this.originalAnchors.get(src) ?? { x: 0, y: 0 };
      const next = { ...(this.changedAnchors.get(src) ?? current), [key]: value };
      if (next.x === current.x && next.y === current.y) this.changedAnchors.delete(src);
      else this.changedAnchors.set(src, next);
    }

    upgradeChoices(visual) {
      const choices = new Map(visual.installed.map(entry => [
        upgradeMaskKey(entry.name, entry.definition), { name: entry.name, src: entry.definition.layerImage },
      ]));
      for (const candidate of [...game.items, ...(this.item.actor?.items ?? [])]) {
        const definition = attachment(candidate);
        if (!compatibleAttachment(definition, visual)) continue;
        choices.set(upgradeMaskKey(candidate.name, definition), { name: candidate.name, src: definition.layerImage });
      }
      return choices;
    }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const { item, draft, layer } = this;
      const visual = weaponVisual(item);
      const library = new Map([...this.originalAnchors.keys()].map(src => [src, basename(src)]));
      for (const candidate of [...game.items, ...(item.actor?.items ?? [])]) {
        const src = attachment(candidate)?.layerImage;
        if (src) library.set(src, candidate.name);
      }
      for (const entry of visual.installed) {
        const { layerImage: src } = entry.definition;
        if (src) library.set(src, entry.name);
      }
      const upgrade = this.upgrade;
      const index = draft.order.indexOf(this.selected);
      const rows = new Map([
        ...draft.layers.map(row => [upgradeLayerKey(row.src), { ...row, name: library.get(row.src) ?? basename(row.src),
          kind: "Апгрейд", hidden: this.hidden.has(upgradeLayerKey(row.src)) }]),
        ...draft.images.map(row => [pictureLayerKey(row.id), { ...row, name: row.name || basename(row.src),
          kind: "PNG", hidden: !row.visible }]),
      ]);
      const choices = this.upgradeChoices(visual);
      if (this.mask?.upgrade && !choices.has(this.mask.upgrade)) choices.set(this.mask.upgrade, { name: "Сохранённый апгрейд" });
      return { ...context, id: this.id, baseImage: draft.baseImage, defaultBase: spriteBaseImage(item, visual),
        library: Array.from(library, ([src, name]) => ({ src, name })),
        layers: draft.order.map(key => ({ ...rows.get(key), key, selected: key === this.selected })),
        base: this.selected === "base", layer, picture: this.picture, upgrade, hidden: this.layerHidden, underlay: this.target === "underlay",
        lower: index > 0, raise: index >= 0 && index < draft.order.length - 1,
        transform: transformFields.map(field => ({ ...field, value: this.targetLayer?.[field.key] })),
        anchor: anchorFields.map(field => ({ ...field, value:
          (this.changedAnchors.get(upgrade?.src) ?? this.originalAnchors.get(upgrade?.src))?.[field.key] ?? 0 })),
        zoom: zoomLevels.map(value => ({ value, selected: this.zoom === value })), dirty: this.dirty,
        mask: this.mask, maskTools: this.maskToolsOpen, brush: this.brush, polygon: this.brush === "polygon",
        conditionPreview: this.conditionPreview ?? true,
        conditions: Array.from(choices, ([key, option]) => ({ key, ...option, selected: key === this.mask?.upgrade })),
      };
    }

    updateSave() {
      const button = this.element?.querySelector('[data-action="save"]');
      if (button) button.disabled = this.saving || !this.dirty;
    }

    maskGeometry() {
      const result = this.previewGeometry;
      const key = this.target === "underlay" ? `${this.selected}:underlay` : this.selected;
      const target = result?.targets?.get(key);
      return target && !result.missingBase ? { frame: result.frame, target } : null;
    }

    cancelMask() {
      this.brush = null;
      return this.render();
    }

    async draw() {
      const stage = this.element.querySelector("[data-sprite-stage]");
      if (!stage) return;
      const visual = weaponVisual(this.item);
      const layout = spriteLayout(this.draft);
      const legacy = weaponSprite(visual).layers.filter(entry => !layout.layers.some(row => row.src === entry.src));
      const layers = [...legacy, ...layout.layers.filter(row => !this.hidden.has(upgradeLayerKey(row.src)))
        .map(row => ({ src: row.src, name: basename(row.src), slot: "preview" }))];
      const selectedCondition = this.mask?.upgrade;
      const conditions = new Set(visual.installed
        .filter(entry => !this.hidden.has(upgradeLayerKey(entry.definition.layerImage)))
        .map(entry => upgradeMaskKey(entry.name, entry.definition)));
      if (selectedCondition) {
        if (this.conditionPreview !== false) conditions.add(selectedCondition);
        else conditions.delete(selectedCondition);
      }
      const image = composeSprite({ baseImage: spriteBaseImage(this.item, visual), layers }, layout,
        new Map([...this.originalAnchors, ...this.changedAnchors]), this.item.img, conditions);
      image.fallbackImage = this.item.img;
      const draw = this.drawNumber = (this.drawNumber ?? 0) + 1;
      const current = () => this.drawNumber === draw && stage.isConnected;
      const result = await renderSpriteCanvas(stage.querySelector("canvas"), image, { current });
      if (!result || !current()) return;
      this.previewGeometry = result;
      const { frame, missing, missingBase } = result;
      this.element.querySelector("[data-sprite-status]").textContent = [
        missingBase && "Базовый спрайт недоступен. Проверь путь к файлу.",
        ...missing.map(src => `PNG недоступен · ${basename(src)}`),
      ].filter(Boolean).join(" ");
      stage.hidden = !frame;
      if (!frame) return;
      const scale = this.zoom / 100;
      stage.style.width = `${frame.width * scale}px`;
      stage.style.height = `${frame.height * scale}px`;
      const marker = stage.querySelector("[data-sprite-marker]");
      const target = this.targetLayer;
      marker.hidden = !target || this.layerHidden || missingBase || Boolean(this.brush);
      if (!marker.hidden) {
        marker.style.left = `${(target.x - frame.left) * scale}px`;
        marker.style.top = `${(target.y - frame.top) * scale}px`;
      }
      this.maskTool?.refresh();
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      const root = this.element.querySelector(".cp-sprite-author");
      this.previewGeometry = null;
      this.maskTool = bindSpriteMask(root.querySelector("[data-sprite-stage]"), {
        geometry: () => this.maskGeometry(), shape: this.brush, savedMask: () => this.mask,
        commit: mask => { this.mask = mask; void this.cancelMask(); },
        cancel: () => this.cancelMask(),
      });
      const update = ({ target, type }) => {
        const { spriteField: key, spriteAnchor: anchor } = target.dataset;
        if (type === "input" && !key && !anchor && !target.matches("[data-sprite-name]")) return;
        if (type === "focusout" && !target.matches("[data-sprite-base], [data-sprite-underlay]")) return;
        if (target.matches("[data-sprite-zoom]")) this.zoom = Number(target.value);
        else if (target.matches("[data-sprite-base]")) this.draft.baseImage = target.value.trim();
        else if (target.matches("[data-sprite-name]") && this.picture) {
          this.picture.name = target.value.trim() || basename(this.picture.src).replace(/\.png$/i, "");
          const row = root.querySelector(`[data-layer-key="${CSS.escape(this.selected)}"] [data-sprite-layer-name]`);
          if (row) row.textContent = this.picture.name;
        } else if (target.matches("[data-sprite-mask-condition]") && this.mask) {
          this.mask.upgrade = target.value;
          this.conditionPreview = true;
          void this.render();
          return;
        } else if (target.matches("[data-sprite-mask-preview]")) this.conditionPreview = target.checked;
        else if (target.matches("[data-sprite-underlay]") && this.upgrade) {
          const src = target.value.trim();
          if (src === (this.layer.underlay?.src ?? "")) return;
          if (src) this.layer.underlay = { x: 0, y: 0, scale: 1, rotation: 0, ...this.layer.underlay, src };
          else delete this.layer.underlay;
          this.target = src ? "underlay" : "overlay";
          this.brush = null;
          void this.render();
          return;
        } else if (target.matches("[data-sprite-target]") && this.upgrade) {
          this.target = target.value;
          this.brush = null;
          void this.render();
          return;
        } else if (anchor && this.upgrade && Number.isFinite(target.valueAsNumber)) {
          this.setAnchor(anchor, normalize({ min: -8192, max: 8192 }, target.valueAsNumber));
        } else if (key && this.targetLayer && Number.isFinite(target.valueAsNumber)) {
          this.targetLayer[key] = normalize(transformFields.find(field => field.key === key), target.valueAsNumber);
          if (type !== "input") target.value = this.targetLayer[key];
        } else return;
        this.updateSave();
        void this.draw();
      };
      for (const event of ["input", "change", "focusout"]) root.addEventListener(event, update);

      const marker = root.querySelector("[data-sprite-marker]");
      let drag;
      marker.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !this.targetLayer || this.brush) return;
        marker.setPointerCapture(event.pointerId);
        const { x, y } = this.targetLayer;
        drag = { x, y, left: event.clientX, top: event.clientY };
        event.preventDefault();
      });
      marker.addEventListener("pointermove", event => {
        if (!drag || !marker.hasPointerCapture(event.pointerId)) return;
        const target = this.targetLayer;
        const scale = this.zoom / 100;
        for (const [index, [key, delta]] of [["x", event.clientX - drag.left], ["y", event.clientY - drag.top]].entries()) {
          target[key] = normalize(transformFields[index], Math.round((drag[key] + delta / scale) * 100) / 100);
          root.querySelector(`[data-sprite-field="${key}"]`).value = target[key];
        }
        this.updateSave();
        void this.draw();
      });
      marker.addEventListener("lostpointercapture", () => { drag = undefined; });
      void this.draw();
    }

    async close({ discard = false, ...options } = {}) {
      if (this.saving && !discard || this.closingDraft) return this;
      this.closingDraft = true;
      try {
        if (!discard && this.dirty && !await foundry.applications.api.DialogV2.confirm({
          window: { title: "Закрыть редактор спрайта?" }, content: "<p>Несохранённые привязки будут сброшены.</p>",
          rejectClose: false,
        })) return this;
        const result = await super.close(options);
        open.delete(this.item.uuid);
        return result;
      } finally { this.closingDraft = false; }
    }
  }

  return async item => {
    if (!canEditSprite(item, game.user)) return;
    let app = open.get(item.uuid);
    if (!app) {
      app = new SpriteEditor(item);
      open.set(item.uuid, app);
    }
    if (!app.rendered) await app.render({ force: true });
    app.bringToFront();
  };
}
