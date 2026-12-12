const moduleId = "cyberpunk-ffg-ui";
const keyboardTarget = [
  ".cp-ui-sheet .sheet-tabs > a[data-tab]:not([href], [tabindex])",
  ".cp-ui-sheet .skill .roll-button:not([href], button, [tabindex])",
].join(", ");
const addedTabStop = "data-cp-ui-tab-stop";
const addedRollLabel = "data-cp-ui-roll-label";
const addedRollRole = "data-cp-ui-roll-role";
const textField = "form :is(input[type='text'],input:not([type]),textarea)[name]";
const tabControl = ".sheet-tabs > [data-tab], .sheet-tabs [data-cp-section]";
let keyboard;
let focused;
let railScroll;

function enableKeyboard(root) {
  for (const control of root.querySelectorAll(keyboardTarget)) {
    if (control.matches(".roll-button")) {
      if (!control.closest("form.editable")) continue;
      const skill = control.closest(".skill")?.querySelector(".skill-name")?.textContent.trim();
      if (skill && !control.hasAttribute("aria-label")) {
        control.setAttribute("aria-label", `${game.i18n.localize("SWFFG.SkillsRoll")} · ${skill}`);
        control.setAttribute(addedRollLabel, "");
      }
      if (!control.hasAttribute("role")) {
        control.setAttribute("role", "button");
        control.setAttribute(addedRollRole, "");
      }
    }
    control.setAttribute(addedTabStop, "");
    control.tabIndex = 0;
  }
}

function setTheme(enabled) {
  document.documentElement.classList.toggle("cp-ui", enabled);
  keyboard?.abort();
  keyboard = undefined;
  if (!enabled) {
    focused = undefined;
    railScroll = undefined;
    for (const control of document.querySelectorAll(`[${addedTabStop}]`)) {
      control.removeAttribute(addedTabStop);
      control.removeAttribute("tabindex");
      if (control.hasAttribute(addedRollLabel)) {
        control.removeAttribute(addedRollLabel);
        control.removeAttribute("aria-label");
      }
      if (control.hasAttribute(addedRollRole)) {
        control.removeAttribute(addedRollRole);
        control.removeAttribute("role");
      }
    }
    return;
  }
  enableKeyboard(document);
  keyboard = new AbortController();
  railScroll = new WeakMap();
  document.addEventListener("focusin", rememberFocus, { signal: keyboard.signal });
  document.addEventListener("scroll", event => {
    const nav = event.target;
    if (!nav.matches?.(".sheet-tabs")) return;
    const frame = nav.closest(".cp-ui-sheet.actor");
    if (frame) railScroll.set(frame, nav.scrollTop);
  }, { capture: true, signal: keyboard.signal });
  rememberFocus({ target: document.activeElement });
  document.addEventListener("keydown", event => {
    if (!["Enter", " "].includes(event.key) || event.repeat || event.defaultPrevented) return;
    const control = event.target.closest(`[${addedTabStop}]`);
    if (!control) return;
    event.preventDefault();
    control.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
    }));
  }, { signal: keyboard.signal });
}

function rememberFocus({ target }) {
  const frame = target?.closest(".cp-ui-sheet");
  const navigation = frame && target.matches(tabControl);
  focused = frame && (navigation || target.matches(textField)) ? { frame, field: target, navigation } : undefined;
}

function restoreFocus(frame) {
  if (focused?.frame !== frame || focused.field.isConnected || document.activeElement !== document.body) return;
  const { field, navigation } = focused;
  const tab = field.closest(".tab[data-tab]")?.dataset.tab;
  const replacement = navigation
    ? [...frame.querySelectorAll(tabControl)].find(candidate => !candidate.disabled && candidate.checkVisibility() &&
        candidate.dataset.tab === field.dataset.tab && candidate.dataset.cpSection === field.dataset.cpSection)
    : [...frame.querySelectorAll(textField)].find(candidate => !candidate.disabled && candidate.checkVisibility() &&
        candidate.name === field.name && candidate.closest(".tab[data-tab]")?.dataset.tab === tab);
  focused = undefined;
  if (!replacement) return;
  replacement.focus({ preventScroll: true });
  if (typeof field.selectionStart === "number" && typeof replacement.selectionStart === "number") {
    replacement.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection);
  }
}

function markSheet(sheet, html) {
  const content = html instanceof HTMLElement ? html : html?.[0];
  const frame = content?.closest(".app, .application, .window-app");
  if (!frame) return;
  const doc = sheet.document;
  if (!["Actor", "Item"].includes(doc?.documentName)) return;
  const registered = CONFIG[doc.documentName]?.sheetClasses?.[doc.type];
  const native = Object.entries(registered ?? {}).some(([id, definition]) =>
    id.startsWith("ffg.") && definition.cls === sheet.constructor
  );
  frame.classList.toggle("cp-ui-sheet", native);
  frame.classList.toggle("cp-ui-fallback", !native);
  if (keyboard && native) {
    enableKeyboard(frame);
    const nav = frame.querySelector(".sheet-tabs");
    if (nav && railScroll.has(frame)) {
      const top = railScroll.get(frame);
      nav.scrollTop = top;
      if (top && !nav.scrollTop) requestAnimationFrame(() => {
        if (keyboard && nav.isConnected && !nav.scrollTop) nav.scrollTop = top;
      });
    }
    restoreFocus(frame);
  }
}

Hooks.once("init", () => {
  if (game.system.id !== "starwarsffg") return;
  game.settings.register(moduleId, "enabled", {
    name: "CyberpunkUI.Enabled",
    hint: "CyberpunkUI.EnabledHint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: setTheme,
  });
  Hooks.on("renderActorSheet", markSheet);
  Hooks.on("renderItemSheet", markSheet);
  Hooks.on("renderDocumentSheetV2", markSheet);
  Hooks.on("renderChatLog", (app, html) => {
    const element = html instanceof HTMLElement ? html : app.element;
    element?.classList?.add("cp-ui-chat-log");
  });
  Hooks.once("ready", () => {
    // FFG's Mandar theme uses an unlayered stylesheet. Foundry's package
    // styles are layered, so the scoped overrides need an unlayered link too.
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = foundry.utils.getRoute(`modules/${moduleId}/styles/ui.css`);
    document.head.append(stylesheet);
    setTheme(game.settings.get(moduleId, "enabled"));
  });
});
