import { moduleId } from "./profiles.mjs";

const slotId = "cp-armory-rail";
const railSelector = "nav.sheet-tabs.tabs[data-group='primary']";
const mounts = new Map();
const pendingFocus = new WeakMap();
const tapWindows = new WeakMap();
const riggerWindows = new WeakMap();
const closeBindings = new WeakSet();

export const defaultInventoryDockWidth = 560;

export const panelSections = Object.freeze([
  Object.freeze({ id: "inventory", label: "Инвентарь", icon: "fa-box-open" }),
  Object.freeze({ id: "augments", label: "Аугменты", icon: "fa-microchip" }),
]);

export function sheetAccess(sheet, user) {
  const { actor } = sheet ?? {};
  if (actor?.isOwner && sheet.isEditable !== false) return "edit";
  if (actor?.isOwner || actor?.testUserPermission?.(user, "OBSERVER")) return "read";
  return null;
}

export function sheetUsesActor(sheet, actor) {
  const view = sheet.actor;
  return view?.uuid === actor.uuid || Boolean(!actor.isToken && view?.isToken && view.token?.actorId === actor.id);
}

export function hasSheetRail(sheet) {
  return mounts.get(sheet)?.group.isConnected === true;
}

export function bindImmediateSheetClose(sheet, button, states, nextFrame = requestAnimationFrame) {
  if (!button || !states || closeBindings.has(button)) return;
  closeBindings.add(button);
  let pending = false;
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pending) return;
    pending = true;
    // Foundry binds V1 header buttons after 500 ms and ignores ordinary close during a render.
    const closeWhenRendered = () => {
      if (!button.isConnected) return;
      if (sheet._state === states.RENDERING) {
        nextFrame(closeWhenRendered);
        return;
      }
      pending = false;
      if (sheet._state !== states.CLOSING && sheet._state !== states.CLOSED) {
        void sheet.close().catch(error => ui.notifications.error(error.message));
      }
    };
    closeWhenRendered();
  }, { capture: true });
}

export function refreshSheetRail(sheet, panel, restoreFocus = false) {
  const mount = mounts.get(sheet);
  if (!mount?.group.isConnected) return;
  for (const button of mount.group.children) {
    const section = button.dataset.cpSection;
    const app = section === "tap" ? tapWindows.get(sheet) : section === "rigger" ? riggerWindows.get(sheet)
      : panel?.navigation.section === section ? panel : null;
    setRailDisclosure(button, app);
  }
  if (restoreFocus) focusRail(mount, restoreFocus);
}

export function setTapRailWindow(sheet, app, restoreFocus = false) {
  setExternalRailWindow(sheet, "tap", tapWindows, app, restoreFocus);
}

export function setRiggerRailWindow(sheet, app, restoreFocus = false) {
  setExternalRailWindow(sheet, "rigger", riggerWindows, app, restoreFocus);
}

function setExternalRailWindow(sheet, section, windows, app, restoreFocus) {
  if (app) windows.set(sheet, app);
  else windows.delete(sheet);
  const mount = mounts.get(sheet);
  const button = mount?.group.querySelector(`[data-cp-section="${section}"]`);
  if (!button) return;
  setRailDisclosure(button, app);
  if (restoreFocus) focusRail(mount, section);
}

function setRailDisclosure(button, app) {
  button.setAttribute("aria-expanded", String(Boolean(app?.element)));
  if (app?.element) button.setAttribute("aria-controls", app.element.id);
  else button.removeAttribute("aria-controls");
}

function focusRail(mount, section) {
  [...mount.group.children].find(button => button.dataset.cpSection === section)?.focus();
}

function unmount(sheet, rememberFocus = false) {
  const mount = mounts.get(sheet);
  if (!mount) return;
  const active = mount.group.ownerDocument.activeElement;
  if (rememberFocus && mount.group.contains(active)) pendingFocus.set(sheet, active.dataset.cpSection);
  mount.nav.classList.remove("cp-armory-rail");
  mount.group.remove();
  mounts.delete(sheet);
}

export function registerSheetRail(registry, openPanel, getPanel, tap, rigger) {
  function mount(sheet, nav) {
    if (!nav || !sheetAccess(sheet, game.user)) return false;
    if (mounts.get(sheet)?.nav === nav) return true;
    unmount(sheet, true);
    const doc = nav.ownerDocument;
    const group = doc.createElement("div");
    group.className = "cp-armory-rail-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Cyberpunk FFG");
    const sections = [...panelSections, { id: "tap", label: "TAP", icon: "fa-network-wired" },
      { id: "rigger", label: "Риггер", icon: "fa-gamepad" }];
    for (const { id, label, icon } of sections) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "item cp-armory-rail-button";
      button.dataset.cpSection = id;
      button.title = label;
      button.setAttribute("aria-label", label);
      const glyph = doc.createElement("i");
      glyph.className = `fa-solid ${icon}`;
      glyph.setAttribute("aria-hidden", "true");
      button.append(glyph);
      button.addEventListener("click", event => {
        event.stopPropagation();
        const opening = id === "tap" ? tap.open(sheet) : id === "rigger" ? rigger.open(sheet)
          : openPanel(sheet, { section: id, fromRail: true });
        void opening.catch(error => ui.notifications.error(error.message));
      });
      group.append(button);
    }
    mounts.set(sheet, { nav, group });
    nav.classList.add("cp-armory-rail");
    nav.append(group);
    nav.closest(".window-app, .application")?.querySelector(".window-header .cp-ffg-inventory-button")?.remove();
    refreshSheetRail(sheet, getPanel(sheet));
    const section = pendingFocus.get(sheet);
    pendingFocus.delete(sheet);
    if (section) queueMicrotask(() => { if (group.isConnected) focusRail({ group }, section); });
    return true;
  }

  function eligible(sheet) {
    return sheet.options?.classes?.includes("starwarsffg") && sheet.options.classes.includes("v2");
  }

  registry.registerActorSheetTab({
    id: slotId,
    moduleId,
    label: "Cyberpunk FFG",
    visible: ({ sheet, user }) => eligible(sheet) && Boolean(sheetAccess(sheet, user)),
    render({ root, sheet }) {
      const nav = root.closest("form")?.querySelector(railSelector);
      if (!nav || !mount(sheet, nav)) return;
      nav.querySelector(`a.cm-slot-nav[data-tab="${slotId}"]`)?.remove();
      root.remove();
    },
    onClose: ({ sheet }) => unmount(sheet, true),
  });

  // The CM slot contract uses game.cm. An unrelated provider can own that namespace.
  Hooks.on("renderActorSheet", (sheet, html) => {
    const root = html?.querySelector ? html : html?.[0];
    if (eligible(sheet)) {
      bindImmediateSheetClose(sheet, root?.closest(".window-app")?.querySelector(".window-header .header-button.close"),
        foundry.appv1.api.Application.RENDER_STATES);
    }
    if (eligible(sheet) && mount(sheet, root?.querySelector(railSelector))) return;
    unmount(sheet);
  });

  Hooks.on("closeActorSheet", sheet => {
    const panel = getPanel(sheet);
    tap.close(sheet);
    rigger.close(sheet);
    unmount(sheet);
    pendingFocus.delete(sheet);
    if (panel?.dockMode === "floating") void panel.close();
  });

  Hooks.on("updateActor", actor => {
    for (const sheet of mounts.keys()) {
      if (sheetUsesActor(sheet, actor) && !sheetAccess(sheet, game.user)) unmount(sheet);
    }
  });
}
