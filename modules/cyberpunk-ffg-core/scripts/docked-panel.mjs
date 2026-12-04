const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

function sheetElement(sheet) {
  const element = sheet.element;
  return element instanceof HTMLElement ? element : element?.[0];
}

export class DockedPanel extends HandlebarsApplicationMixin(ApplicationV2) {
  #sheet;
  #element;
  #resize;
  #mutation;
  #hooks = [];
  #frame = 0;
  #sync = () => {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#place();
    });
  };

  constructor(sheet, options) {
    super(options);
    this.#sheet = sheet;
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    if (!this.#resize) {
      this.#resize = new ResizeObserver(this.#sync);
      this.#mutation = new MutationObserver(this.#sync);
      const onClose = app => {
        if (app === this.#sheet) void this.close();
      };
      const onRender = app => {
        if (app === this.#sheet) this.#sync();
      };
      this.#hooks = [
        ["closeActorSheet", Hooks.on("closeActorSheet", onClose)],
        ["closeApplicationV2", Hooks.on("closeApplicationV2", onClose)],
        ["renderActorSheet", Hooks.on("renderActorSheet", onRender)],
        ["renderApplicationV2", Hooks.on("renderApplicationV2", onRender)],
      ];
      window.addEventListener("resize", this.#sync);
    }
    this.#place();
  }

  #place() {
    const host = sheetElement(this.#sheet);
    if (!host?.isConnected || !this.element?.isConnected) return;
    if (host !== this.#element) {
      this.#resize.disconnect();
      this.#mutation.disconnect();
      this.#resize.observe(host);
      this.#mutation.observe(host, { attributes: true, attributeFilter: ["class", "style"] });
      this.#element = host;
    }

    const minimized = host.classList.contains("minimized") || this.#sheet.minimized === true;
    this.element.hidden = minimized;
    if (minimized) return;

    const rect = host.getBoundingClientRect();
    const margin = 8;
    const rail = 54;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const available = viewportWidth - rect.width - rail - 2 * margin;
    const overlay = available < 280;
    const width = Math.min(380, overlay ? viewportWidth - 2 * margin : available);
    const top = clamp(rect.top + (overlay ? 30 : 0), margin, viewportHeight - 170);
    const hostLeft = clamp(rect.left, margin, viewportWidth - rect.width - rail - width - margin);
    if (!overlay && Math.abs(hostLeft - rect.left) > 1) this.#sheet.setPosition({ left: hostLeft });
    const left = overlay
      ? clamp(rect.right - width, margin, viewportWidth - width - margin)
      : hostLeft + rect.width + rail;
    const height = Math.min(Math.max(200, rect.height), viewportHeight - top - margin);
    this.element.dataset.dockMode = overlay ? "overlay" : "right";
    if (overlay) {
      const hostLayer = Number.parseInt(getComputedStyle(host).zIndex, 10) || 0;
      const panelLayer = Number.parseInt(getComputedStyle(this.element).zIndex, 10) || 0;
      if (panelLayer <= hostLayer) this.element.style.zIndex = String(hostLayer + 1);
    }
    const current = this.position;
    if (Object.entries({ left, top, width, height }).some(([key, value]) => Math.abs((current[key] ?? 0) - value) > 1)) {
      this.setPosition({ left, top, width, height });
    }
  }

  async close(options) {
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#resize?.disconnect();
    this.#mutation?.disconnect();
    this.#resize = this.#mutation = this.#element = undefined;
    for (const [hook, id] of this.#hooks) Hooks.off(hook, id);
    this.#hooks = [];
    window.removeEventListener("resize", this.#sync);
    return super.close(options);
  }
}
