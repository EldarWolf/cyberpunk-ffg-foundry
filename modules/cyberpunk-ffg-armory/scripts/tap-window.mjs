import { confirmDrop } from "./inventory-move.mjs";
import { gridSpritePath } from "./grid.mjs";
import { physical } from "./inventory.mjs";
import { bindInventoryPopovers, itemDescription } from "./inventory-popovers.mjs";
import { moduleId } from "./profiles.mjs";
import { setTapRailWindow, sheetAccess } from "./sheet-rail.mjs";
import { scopeMatches, watchStorageDocuments } from "./storage-updates.mjs";
import { tapKinds, tapLocation, tapLocations, tapRanges } from "./tap-data.mjs";
import { changeTapMount, planTapChange, setTapProgramActive, tapState } from "./tap-state.mjs";
import { openTapAttack, tapDefenseText } from "./tap-combat.mjs";
import { registerTapNodeWindow } from "./tap-node-window.mjs";
import { tapNodesChanged } from "./tap-node-service.mjs";

const tapGlyph = name => `modules/${moduleId}/assets/kontur-02/tap/${name}.svg`;
const glyphs = Object.fromEntries([
  "tap", "firewall", "ams", "core", "storage", "neural-toughness", "range", "attack", "defense", "breach",
].map(name => [name, tapGlyph(name)]));
const memoryLabels = { free: "Свободно", loaded: "Загружено без активации", active: "Активно" };
const destinationLabels = { tap: "Установить TAP", firewall: "Установить Firewall",
  core: "Загрузить в ядро", storage: "Положить в хранилище" };
function card(entry) {
  const { item, data, mount } = entry;
  const location = mount?.location ?? "inventory";
  const kind = tapKinds[data?.kind] ?? "Параметры отсутствуют";
  const detail = [
    kind, data?.ams ? `${data.ams} AMS` : null,
    data?.capacity != null ? `${data.capacity} AMS` : null,
    data?.bonus != null ? `+${data.bonus} к Firewall` : null,
    mount?.location === "core" ? (mount.active ? "Активна" : "Загружена") : null,
  ].filter(Boolean).join(" · ");
  const description = itemDescription(item, document);
  return { id: item.id, name: item.name, img: gridSpritePath(physical(item)) ?? item.img,
    icon: tapGlyph(data?.kind ?? "module"),
    active: mount?.active, isCore: location === "core", location: tapLocations[location], detail,
    tooltip: [item.name, detail, description].filter(Boolean).join(" · ") };
}

export function tapMemoryDisplay({ capacity, used, free, core }) {
  const active = core.reduce((sum, entry) => sum + (entry.mount.active ? entry.data.ams : 0), 0);
  const loaded = used - active;
  const length = Math.min(64, capacity);
  const filled = length ? Math.min(length, Math.ceil(used / capacity * length)) : 0;
  const activeMarks = active && filled
    ? Math.min(filled - Number(loaded > 0 && filled > 1), Math.max(1, Math.round(active / used * filled))) : 0;
  const cells = Array.from({ length }, (_, index) => {
    const state = index < activeMarks ? "active" : index < filled ? "loaded" : "free";
    return { state, icon: tapGlyph(`ams-${state}`), label: memoryLabels[state] };
  });
  return { columns: Math.max(1, Math.min(8, capacity)), cells,
    memoryText: `${used} из ${capacity} AMS. Активно ${active}, загружено без активации ${loaded}, свободно ${free}.` };
}

function view(actor, editable, tab) {
  const data = tapState(actor);
  const occupied = new Set([data.device, data.firewall, ...data.core, ...data.storage].filter(Boolean));
  return { editable, tab, actorUuid: actor.uuid, glyphs, ...tapMemoryDisplay(data), capacity: data.capacity,
    used: data.used, free: data.free, hasTap: Boolean(data.device), range: tapRanges[data.range] ?? "—",
    neuralToughness: data.neuralToughness ?? "—", firewall: data.firewallRating ?? "—", bonus: data.firewall?.data.bonus,
    equipment: ["tap", "firewall"].map(location => {
      const entry = location === "tap" ? data.device : data.firewall;
      return { location, label: tapLocations[location], icon: glyphs[location], item: entry && card(entry) };
    }),
    core: data.core.map(card), storage: data.storage.map(card), available: data.entries.filter(entry => !entry.mount).map(card),
    recovery: data.entries.filter(entry => entry.mount && !occupied.has(entry)).map(card),
  };
}

export function registerTapWindow(DockedPanel) {
  const templates = foundry.applications.handlebars.loadTemplates({
    cpTapCard: `modules/${moduleId}/templates/tap-card.hbs`,
  });
  const open = new Map();
  const tabs = new WeakMap();
  const HackSceneWindow = registerTapNodeWindow();

  class TapWindow extends DockedPanel {
    static DEFAULT_OPTIONS = { id: "cp-ffg-tap", classes: ["cyberpunk-ffg-tap"], position: { width: 900, height: 490 },
      dock: { matchHeight: false, releaseOnDetach: true },
      window: { title: "TAP", resizable: true }, actions: {
        async selectTapTab(_event, element) {
          this.tab = element.dataset.tab;
          tabs.set(this.sheet, this.tab);
          this.status = null;
          await this.render();
          this.element.querySelector("[data-action='selectTapTab'][aria-pressed='true']")?.focus({ preventScroll: true });
        },
        async tapAttack() {
          if (this.openingAttack || !this.editable) return;
          if (this.attack?.app.rendered) return this.attack.app.bringToFront();
          this.openingAttack = true;
          try {
            this.feedback("", false);
            this.attack = await openTapAttack(this.actor, () => this.editable && this.rendered);
          } catch (error) {
            this.feedback(error.message, true);
          } finally {
            this.openingAttack = false;
          }
        },
        tapDefense() {
          this.feedback(tapDefenseText(this.actor), false);
        },
        async beginHack() {
          await this.hackScene.openScene();
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/tap-window.hbs` } };

    constructor(sheet, options) {
      super(sheet, options);
      this.tab = tabs.get(sheet) ?? "core";
      this.hackScene = new HackSceneWindow(sheet);
    }

    get sheet() { return this.hostSheet; }
    get actor() { return this.sheet.actor; }
    get editable() { return sheetAccess(this.sheet, game.user) === "edit"; }
    get dockHeight() {
      const content = this.element?.querySelector(".cp-tap");
      const header = this.element?.querySelector(".window-header");
      return content && header ? Math.ceil(content.getBoundingClientRect().height + header.getBoundingClientRect().height + 2)
        : super.dockHeight;
    }

    async _prepareContext(options) {
      await templates;
      return { ...await super._prepareContext(options), ...view(this.actor, this.editable, this.tab),
        isCore: this.tab === "core", status: this.status, hackLabel: this.hackScene.accessLabel };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.cleanCards?.();
      this.contentResize?.disconnect();
      const root = this.element.querySelector(".cp-tap");
      this.hackListener ??= Hooks.on(tapNodesChanged, () => {
        const label = this.element?.querySelector("[data-tap-hack-label]");
        if (label) label.textContent = this.hackScene.accessLabel;
      });
      if (!this.checkedAdmission) {
        this.checkedAdmission = true;
        void this.hackScene.refreshAccess();
      }
      this.contentResize = new ResizeObserver(() => this.requestDockLayout());
      this.contentResize.observe(root);
      const updateArt = image => image.parentElement.toggleAttribute("data-loaded", image.complete && image.naturalWidth > 0);
      for (const event of ["load", "error"]) root.addEventListener(event, ({ target }) => {
        if (target.matches?.("[data-tap-art]")) updateArt(target);
      }, { capture: true });
      root.querySelectorAll("[data-tap-art]").forEach(updateArt);
      this.cleanCards = bindInventoryPopovers(root, { actor: this.actor, canEdit: () => this.editable, compact: true,
        inspectOnRead: true, choices: item => this.choices(item) });
      setTapRailWindow(this.sheet, this);
    }

    choices(item) {
      const entry = tapState(this.actor).entries.find(candidate => candidate.item === item);
      if (!entry || !this.editable || !item.isOwner) return [];
      const run = location => () => this.move(item, location);
      if (!entry.mount) {
        const location = tapLocation(entry.data.kind);
        return [[destinationLabels[location], run(location)]];
      }
      const choices = [[entry.mount.location === "core" ? "Выгрузить" : "Вернуть в инвентарь", run("inventory")]];
      if (entry.mount.location === "core" && entry.data) {
        const active = !entry.mount.active;
        choices.unshift([active ? "Активировать" : "Деактивировать", async () => {
          await setTapProgramActive(this.actor, item.id, active);
          await this.render();
        }]);
      }
      return choices;
    }

    feedback(message, error) {
      this.status = { message, error };
      const target = this.element?.querySelector("[data-tap-status]");
      if (target) {
        target.textContent = message;
        target.classList.toggle("cp-tap-error", error);
      }
    }

    preview(item, location, destination) {
      if (!this.editable) throw new Error("TAP доступен только для просмотра.");
      return planTapChange(this.actor, item, location, destination);
    }

    async move(item, location, destination, planned) {
      try {
        const plan = planned ?? this.preview(item, location, destination);
        if (!plan.updates.length) return;
        await confirmDrop(plan, async () => {
          if (!this.editable) throw new Error("TAP доступен только для просмотра.");
          this.tab = ["core", "storage"].includes(location) ? location : this.tab;
          tabs.set(this.sheet, this.tab);
          await changeTapMount(this.actor, item.id, location, JSON.stringify(plan.updates), destination);
          this.status = null;
          await this.render();
        });
      } catch (error) {
        this.feedback(error.message, true);
      }
    }

    async close(options) {
      if (open.get(this.actor.uuid) === this) open.delete(this.actor.uuid);
      this.contentResize?.disconnect();
      this.cleanCards?.();
      if (this.hackListener !== undefined) Hooks.off(tapNodesChanged, this.hackListener);
      this.hackListener = undefined;
      this.checkedAdmission = false;
      if (this.attack?.app.rendered) await this.attack.app.close();
      if (this.hackScene?.rendered) await this.hackScene.close();
      const sheet = this.sheet;
      setTapRailWindow(sheet, null);
      const result = await super.close(options);
      if (sheet.rendered) setTapRailWindow(sheet, null, true);
      return result;
    }
  }

  watchStorageDocuments(scope => {
    for (const app of open.values()) {
      const { attack } = app;
      const own = scopeMatches(scope, app.actor);
      if (attack?.app.rendered && (own || scopeMatches(scope, attack.token?.actor, attack.token?.document?.uuid))
        && !attack.isCurrent()) {
        void attack.app.close();
        app.feedback("Условия атаки изменились. Открой бросок заново.", true);
      }
      if (!own) continue;
      if (!sheetAccess(app.sheet, game.user)) void app.close();
      else if (!document.querySelector(".cp-drag-ghost")) void app.render();
    }
  });
  return {
    async open(sheet) {
      if (!sheet?.rendered || !sheetAccess(sheet, game.user)) return;
      let app = open.get(sheet.actor.uuid);
      if (app && app.sheet !== sheet) { await app.close(); app = null; }
      if (!app) app = await TapWindow.open(sheet);
      open.set(sheet.actor.uuid, app);
      app.bringToFront();
    },
    close(sheet) {
      const app = open.get(sheet.actor?.uuid);
      if (app?.sheet === sheet && app.dockMode === "floating") void app.close();
    },
    actorFor: uuid => open.get(uuid)?.actor,
    forActor: uuid => open.get(uuid),
    forDrop: zone => {
      const app = open.get(zone.closest("[data-tap-actor]")?.dataset.tapActor);
      return app?.element?.contains(zone) ? app : null;
    },
  };
}
