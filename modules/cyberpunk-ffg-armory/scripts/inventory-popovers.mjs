import { footprint } from "./grid.mjs";
import { submitInventoryChange } from "./grid-editor.mjs";
import { physical } from "./inventory.mjs";
import { activeProfile, magazineFor, weaponState } from "./profiles.mjs";

const cardSelector = "[data-cp-item-card]";
const inspectSelector = "[data-cp-inspect]";
const menuSelector = "[data-cp-item-menu]";
const menuTrigger = card => card.querySelector(menuSelector) ?? card.querySelector(inspectSelector);

export function placeInventoryPopover(anchor, box, viewport, gap = 8) {
  const { width, height } = viewport;
  const clamp = (value, limit) => Math.max(gap, Math.min(value, limit - gap));
  const right = anchor.right + gap;
  const left = anchor.left - gap - box.width;
  if (right + box.width + gap <= width || left >= gap) {
    return { x: right + box.width + gap <= width ? right : left, y: clamp(anchor.top, height - box.height) };
  }
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - box.height;
  const y = below + box.height + gap <= height || above < gap ? below : above;
  return { x: clamp(anchor.left, width - box.width), y: clamp(y, height - box.height) };
}

export function itemDescription(item, document) {
  const description = item.system?.description;
  const html = typeof description === "string" ? description : description?.value;
  if (typeof html !== "string") return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("script, style, template, [data-visibility='gm'], section.secret").forEach(element => element.remove());
  template.content.querySelectorAll("p, li, div, br").forEach(element => element.append("\n"));
  return template.content.textContent.trim();
}

function itemStats(item, location) {
  const data = physical(item);
  const { w, h } = footprint(data, data.placement?.rotated);
  const state = weaponState(item);
  const profile = state && activeProfile(state);
  const magazine = profile && magazineFor(state, profile);
  const attrs = Object.values(item.system?.attributes ?? {}).filter(entry => entry?.mod && entry.value != null);
  return [
    ["Место", location], ["Размер", `${w} × ${h}`], ["Количество", item.system?.quantity?.value],
    ["Профиль", profile?.label], ["Урон", profile?.damage ?? item.system?.damage?.value],
    ["Боеприпасы", magazine ? `${profile.loaded?.rounds ?? 0}/${magazine.capacity}` : null],
    ["Поглощение", item.system?.soak?.value], ["Защита", item.system?.defence?.value ?? item.system?.defense?.value],
    ...attrs.map(({ mod, value }) => [mod, value]),
  ].filter(([, value]) => value != null && value !== "");
}

export function bindInventoryPopovers(root, { actor, canEdit, choices, compact = false, inspectOnRead = false }) {
  const document = root.ownerDocument;
  const window = document.defaultView;
  const application = root.closest(".application");
  const abort = new AbortController();
  const { signal } = abort;
  let current;

  function node(tag, value, className) {
    const element = document.createElement(tag);
    if (value) element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function focusCard({ card, opener, id }) {
    const replacement = [...(application ?? root).querySelectorAll(cardSelector)]
      .find(element => element.isConnected && element.dataset.cpItemCard === id);
    const mounted = card.isConnected ? card : replacement;
    const target = opener.isConnected ? opener : mounted?.querySelector(opener.matches(menuSelector) ? menuSelector : inspectSelector);
    const fallback = application?.querySelector("[data-cp-panel-heading]") ?? application?.querySelector(".window-header button");
    (target ?? fallback)?.focus({ preventScroll: true });
  }

  function dismiss(restore = false) {
    const old = current;
    if (!old) return;
    current = undefined;
    old.opener.setAttribute("aria-expanded", "false");
    old.panel.remove();
    if (restore) focusCard(old);
  }

  function position() {
    if (!current) return;
    const { card, panel } = current;
    const anchor = card.getBoundingClientRect();
    if (!card.isConnected || anchor.bottom <= 0 || anchor.top >= window.innerHeight) return dismiss();
    const box = panel.getBoundingClientRect();
    const { x, y } = placeInventoryPopover(anchor, box, { width: window.innerWidth, height: window.innerHeight });
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  function inspection(panel, item, card) {
    const title = node("h3", item.name);
    title.id = `${panel.id}-title`;
    panel.setAttribute("aria-labelledby", title.id);
    const close = node("button", "×", "cp-popover-close");
    close.type = "button";
    close.setAttribute("aria-label", "Закрыть осмотр");
    close.addEventListener("click", () => dismiss(true));
    const header = node("header");
    header.append(title, close);
    panel.append(header);
    const description = itemDescription(item, document);
    if (description) panel.append(node("p", description, "cp-popover-description"));
    const stats = node("dl");
    for (const [label, value] of itemStats(item, card.dataset.cpLocation)) stats.append(node("dt", label), node("dd", String(value)));
    panel.append(stats);
    const effects = [...(item.effects ?? [])].filter(effect => effect.name);
    if (effects.length) {
      const list = node("ul");
      list.setAttribute("aria-label", "Эффекты");
      for (const effect of effects) list.append(node("li", effect.disabled ? `${effect.name} · выключен` : effect.name));
      panel.append(list);
    }
    if (compact && canEdit() && choices(item).length) {
      const actions = node("button", "Действия …", "cp-popover-more");
      actions.type = "button";
      actions.setAttribute("aria-haspopup", "menu");
      actions.addEventListener("click", () => show(card, "menu", menuTrigger(card)));
      panel.append(actions);
    }
    return close;
  }

  function show(card, kind, opener) {
    const id = card.dataset.cpItemCard;
    const item = actor.items.get(id);
    if (!item || !opener) return;
    if (current?.card === card && current.kind === kind) return dismiss(true);
    const options = kind === "menu" && canEdit() ? choices(item) : [];
    if (kind === "menu" && !options.length) return;
    dismiss();
    const panel = node("div", "", `cp-inventory-popover cp-inventory-popover-${kind}`);
    panel.id = `cp-item-${foundry.utils.randomID()}`;
    panel.setAttribute("popover", "manual");
    panel.setAttribute("role", kind === "menu" ? "menu" : "dialog");
    let focus;
    if (kind === "inspect") focus = inspection(panel, item, card);
    else {
      panel.setAttribute("aria-label", `Действия · ${item.name}`);
      for (const [label] of options) {
        const button = node("button", label);
        button.type = "button";
        button.tabIndex = -1;
        button.setAttribute("role", "menuitem");
        button.addEventListener("click", async () => {
          const target = actor.items.get(id);
          const restoreFocus = (force = false) => {
            if (!current && (force || document.activeElement === document.body)) focusCard({ id, card, opener });
          };
          const action = target && canEdit() && choices(target, restoreFocus).find(([name]) => name === label)?.[1];
          dismiss(true);
          if (action) await submitInventoryChange(action);
          restoreFocus();
        });
        panel.append(button);
      }
      focus = panel.firstElementChild;
    }
    current = { id, panel, card, opener, kind };
    opener.setAttribute("aria-expanded", "true");
    root.append(panel);
    panel.showPopover();
    position();
    focus?.focus({ preventScroll: true });
  }

  root.addEventListener("click", event => {
    const trigger = event.target.closest(`${inspectSelector}, ${menuSelector}`);
    const card = trigger?.closest(cardSelector);
    if (card && root.contains(card)) show(card, trigger.matches(menuSelector) ? "menu" : "inspect", trigger);
  }, { signal });

  root.addEventListener("contextmenu", event => {
    const card = event.target.closest(cardSelector);
    if (!card) return;
    event.preventDefault();
    event.stopPropagation();
    show(card, inspectOnRead && !canEdit() ? "inspect" : "menu", menuTrigger(card));
  }, { signal });

  root.addEventListener("keydown", event => {
    const card = event.target.closest(cardSelector);
    if (card && (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      show(card, inspectOnRead && !canEdit() ? "inspect" : "menu", event.target);
    }
  }, { signal });

  document.addEventListener("keydown", event => {
    if (!current) return;
    const { panel, kind } = current;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      return dismiss(true);
    }
    if (event.key === "Tab" && (kind === "menu" || !compact)) return dismiss(true);
    if (kind !== "menu" || !panel.contains(event.target) || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...panel.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }, { capture: true, signal });

  document.addEventListener("focusin", event => {
    if (compact && current?.kind === "inspect" && !current.panel.contains(event.target) && current.opener !== event.target) dismiss();
  }, { signal });

  document.addEventListener("pointerdown", event => {
    if (!current || current.panel.contains(event.target) || current.opener.contains(event.target)) return;
    const old = current;
    dismiss();
    window.requestAnimationFrame(() => { if (!current && document.activeElement === document.body) focusCard(old); });
  }, { capture: true, signal });
  root.addEventListener("cp-inventory-drag", () => dismiss(), { signal });
  window.addEventListener("resize", position, { signal });
  document.addEventListener("scroll", position, { capture: true, signal });

  return (restore = false) => {
    dismiss(restore);
    abort.abort();
  };
}
