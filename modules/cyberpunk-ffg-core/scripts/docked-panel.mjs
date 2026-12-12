const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const active = new WeakMap();
const opening = new WeakMap();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function sheetElement(sheet) {
  const element = sheet.element;
  return element instanceof HTMLElement ? element : element?.[0];
}

async function queueDock(sheet, operation) {
  const previous = opening.get(sheet) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(operation);
  opening.set(sheet, queued);
  try {
    return await queued;
  } finally {
    if (opening.get(sheet) === queued) opening.delete(sheet);
  }
}

export function computeDockedLayout({
  viewportWidth, viewportHeight, hostRect, panelWidth = 400, panelHeight,
  railClearance = 48, gap = 6, margin = 8, minPanelWidth = 280, matchHeight = true,
}) {
  const { left, top, width, height } = hostRect;
  const viewportSpace = Math.max(1, viewportWidth - margin * 2);
  const dockedSpace = viewportSpace - width - railClearance - gap;
  const docked = dockedSpace >= Math.min(minPanelWidth, panelWidth);
  const w = Math.min(panelWidth, docked ? dockedSpace : viewportSpace);
  const hostLeft = clamp(left, margin, viewportWidth - margin - width - (docked ? w + railClearance + gap : 0));
  const hostTop = clamp(top, margin, viewportHeight - height - margin);
  const desired = matchHeight ? height - (docked ? 0 : 48) : panelHeight ?? height;
  const h = clamp(desired, 1, viewportHeight - margin * 2);
  const panelTop = clamp(hostTop + (docked ? 0 : 24), margin, viewportHeight - margin - h);
  const panelLeft = docked ? hostLeft + width + railClearance + gap
    : clamp(hostLeft + width - w - gap, margin, viewportWidth - margin - w);
  return {
    mode: docked ? "docked-right" : "overlay",
    host: { left: hostLeft, top: hostTop },
    panel: { left: panelLeft, top: panelTop, width: w, height: h },
    railClearance,
    tandemWidth: width + w + railClearance + gap,
    constrained: {
      horizontal: !docked || hostLeft !== left || w !== panelWidth,
      vertical: hostTop !== top || h !== desired,
    },
  };
}

export class DockedPanel extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "cp-ffg-docked-panel",
    tag: "section",
    position: { width: 400 },
    window: {
      frame: true, positioned: true, minimizable: false, resizable: true,
      title: "CMCORE.DockedPanel.Title",
    },
    actions: {
      cpRedock() { return this.redock(); },
      cpDetach() { this.detach(); },
    },
  };

  static PARTS = { body: { template: "modules/cyberpunk-ffg-core/templates/docked-panel.hbs" } };

  static async open(sheet, options = {}) {
    if (!sheet) throw new TypeError("Для панели нужен открытый лист.");
    return queueDock(sheet, async () => {
      const current = active.get(sheet);
      if (current?.constructor === this) {
        current.bringToFront();
        return current;
      }
      if (current) await current.close();
      const id = `${this.DEFAULT_OPTIONS.id ?? this.name}-${foundry.utils.randomID()}`;
      const panel = new this(sheet, { id, ...options });
      try {
        await panel.attach();
        active.set(sheet, panel);
        panel.bringToFront();
        return panel;
      } catch (error) {
        await panel.close();
        throw error;
      }
    });
  }

  static listActive(sheet) {
    const panel = active.get(sheet);
    return Object.freeze(panel ? [panel] : []);
  }

  #sheet;
  #host;
  #resize;
  #mutation;
  #hooks = [];
  #frame = 0;
  #mode = "docked-right";
  #focusing = false;

  #sync = () => {
    if (!this.#frame && this.#mode !== "floating") {
      this.#frame = requestAnimationFrame(() => {
        this.#frame = 0;
        this.#place();
      });
    }
  };

  #focus = () => this.bringToFront();

  constructor(sheet, options) {
    super(options);
    this.#sheet = sheet;
  }

  get hostSheet() { return this.#sheet; }
  get dockMode() { return this.#mode; }
  get dockWidth() { return this.options.position?.width; }
  get dockHeight() { return this.position?.height; }
  requestDockLayout() { this.#sync(); }

  _getFrameButtons(options) {
    return [
      { action: "cpRedock", icon: "fa-solid fa-thumbtack", label: "CMCORE.DockedPanel.Redock" },
      { action: "cpDetach", icon: "fa-solid fa-up-right-from-square", label: "CMCORE.DockedPanel.Detach" },
      ...super._getFrameButtons(options),
    ];
  }

  async attach() {
    this.#mode = "docked-right";
    await this.render({ force: true });
    this.#sync();
    return this;
  }

  detach() {
    this.#mode = "floating";
    if (this.options.dock?.releaseOnDetach && active.get(this.#sheet) === this) active.delete(this.#sheet);
    this.#stopObserving();
    this.#displayMode();
  }

  redock() {
    if (!this.options.dock?.releaseOnDetach) return this.attach();
    return queueDock(this.#sheet, async () => {
      if (!this.rendered) return;
      const current = active.get(this.#sheet);
      if (current !== this) await current?.close();
      await this.attach();
      active.set(this.#sheet, this);
      this.bringToFront();
      return this;
    });
  }

  bringToFront() {
    if (this.#focusing) return;
    this.#focusing = true;
    try {
      if (this.#mode !== "floating") {
        const raise = this.#sheet.bringToFront ?? this.#sheet.bringToTop;
        raise?.call(this.#sheet);
      }
      super.bringToFront?.();
    } finally {
      this.#focusing = false;
    }
  }

  async _prepareContext(options) {
    return { ...await super._prepareContext(options), ...await this._preparePanelContext(options) };
  }

  _preparePanelContext() { return {}; }

  async _onRender(context, options) {
    await super._onRender(context, options);
    if (this.#mode !== "floating" && !this.#resize) {
      this.#resize = new ResizeObserver(this.#sync);
      this.#mutation = new MutationObserver(this.#sync);
      const onClose = app => {
        if (app === this.#sheet) void this.close();
      };
      const onRender = app => {
        if (app === this.#sheet) this.#sync();
      };
      this.#hooks = [
        ...["closeActorSheet", "closeItemSheet", "closeApplication", "closeApplicationV2"]
          .map(hook => [hook, Hooks.on(hook, onClose)]),
        ...["renderActorSheet", "renderItemSheet", "renderApplication", "renderApplicationV2"]
          .map(hook => [hook, Hooks.on(hook, onRender)]),
      ];
      window.addEventListener("resize", this.#sync);
    }
    this.element?.addEventListener("pointerdown", this.#focus);
    this.#displayMode();
    if (this.#mode !== "floating") this.#place();
  }

  #displayMode() {
    if (!this.element) return;
    this.element.dataset.dockMode = this.#mode === "docked-right" ? "right" : this.#mode;
    if (this.#mode === "floating") this.element.hidden = false;
  }

  #place() {
    const host = sheetElement(this.#sheet);
    if (!this.element?.isConnected) return;
    if (!host?.isConnected) {
      this.detach();
      return;
    }
    if (host !== this.#host) {
      this.#resize.disconnect();
      this.#mutation.disconnect();
      this.#resize.observe(host);
      this.#mutation.observe(host, { attributes: true, attributeFilter: ["class", "style"] });
      this.#host = host;
    }

    this.element.hidden = host.classList.contains("minimized") || this.#sheet.minimized === true;
    if (this.element.hidden) return;
    const rect = host.getBoundingClientRect();
    const dock = this.options.dock ?? {};
    const layout = computeDockedLayout({
      viewportWidth: document.documentElement.clientWidth, viewportHeight: document.documentElement.clientHeight,
      hostRect: rect, panelWidth: this.dockWidth, panelHeight: this.dockHeight,
      railClearance: dock.railClearance, gap: dock.gap, margin: dock.viewportMargin,
      matchHeight: dock.matchHeight, minPanelWidth: dock.minPanelWidth,
    });
    this.#mode = layout.mode;
    this.#displayMode();
    if (Object.entries(layout.host).some(([key, value]) => Math.abs(rect[key] - value) > 1)) {
      this.#sheet.setPosition?.(layout.host);
    }
    if (layout.mode === "overlay") {
      const hostLayer = Number.parseInt(getComputedStyle(host).zIndex, 10) || 0;
      const panelLayer = Number.parseInt(getComputedStyle(this.element).zIndex, 10) || 0;
      if (panelLayer <= hostLayer) this.element.style.zIndex = String(hostLayer + 1);
    }
    if (Object.entries(layout.panel).some(([key, value]) => Math.abs((this.position[key] ?? 0) - value) > 1)) {
      this.setPosition(layout.panel);
    }
  }

  geometryStatus() {
    const host = sheetElement(this.#sheet)?.getBoundingClientRect();
    const panel = this.element?.getBoundingClientRect();
    if (!host || !panel) return { ok: false, mode: this.#mode, reason: "missing element" };
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const margin = this.options.dock?.viewportMargin ?? 8;
    return {
      ok: panel.left >= margin - 1 && panel.top >= margin - 1
        && panel.right <= width - margin + 1 && panel.bottom <= height - margin + 1,
      mode: this.#mode,
      fixedSide: "right",
      viewport: { width, height, margin },
      host: host.toJSON(),
      panel: panel.toJSON(),
      separation: panel.left - host.right,
    };
  }

  #stopObserving() {
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#resize?.disconnect();
    this.#mutation?.disconnect();
    this.#resize = this.#mutation = this.#host = undefined;
    for (const [hook, id] of this.#hooks) Hooks.off(hook, id);
    this.#hooks = [];
    window.removeEventListener("resize", this.#sync);
  }

  async close(options) {
    this.#stopObserving();
    this.element?.removeEventListener("pointerdown", this.#focus);
    if (active.get(this.#sheet) === this) active.delete(this.#sheet);
    return super.close(options);
  }
}
