import { openMagazineEditor, openReload } from "./ammo-dialogs.mjs";
import { attackWeapon } from "./attack.mjs";
import { primaryLoadout, selectEquipmentProfile } from "./equipment.mjs";
import { submitInventoryChange } from "./grid-editor.mjs";
import { requireInventoryAccess, snapshot } from "./inventory.mjs";
import { activeProfile, magazineFor, moduleId, weaponState } from "./profiles.mjs";
import { sheetAccess, sheetUsesActor } from "./sheet-rail.mjs";

const tabId = "cp-weapon-sheet";
const label = "Оружие";
const template = `modules/${moduleId}/templates/weapon-sheet-tab.hbs`;
const commandSelector = "button[data-cp-weapon-action]";

export function weaponSheetCards(actor, { editable, isGM, worldTime }) {
  const inventory = snapshot(actor);
  const { main, offhand } = primaryLoadout(actor);
  return Array.from(actor.items).flatMap(item => {
    const state = weaponState(item);
    if (!state) return [];
    try { requireInventoryAccess(item, inventory); } catch { return []; }
    const profile = activeProfile(state);
    const magazine = magazineFor(state, profile);
    const ready = item === main || item === offhand;
    return [{
      id: item.id, name: item.name, img: item.img, ready, profile,
      editable: editable && item.isOwner, canEditMagazine: isGM,
      profiles: state.profiles.map(entry => ({ id: entry.id, label: entry.label, active: entry.id === state.activeId })),
      ammo: magazine ? {
        type: profile.loaded?.label || (profile.loaded ? magazine.family : "Разряжено"),
        rounds: profile.loaded?.rounds ?? 0,
        capacity: magazine.capacity,
        cooldown: profile.loaded?.backpack ? Math.max(0, Math.ceil(profile.loaded.backpack.readyAt - worldTime)) : 0,
        status: { jammed: "Задержка", depleted: "Израсходовано" }[profile.ammoState],
      } : null,
    }];
  }).sort((left, right) => Number(right.ready) - Number(left.ready) || left.name.localeCompare(right.name));
}

export function registerWeaponSheetTab(registry) {
  const mounts = new Map();
  const commands = {
    profile: (item, button) => selectEquipmentProfile(item, button.dataset.profileId),
    reload: openReload,
    attack: item => attackWeapon(item, { route: "sheet" }),
    magazine: item => game.user.isGM && openMagazineEditor(item),
  };

  async function paint(mount) {
    const { sheet, actor, root } = mount;
    const revision = ++mount.revision;
    const access = sheetAccess(sheet, game.user);
    const options = { editable: access === "edit", isGM: game.user.isGM, worldTime: game.time.worldTime };
    const html = access && await foundry.applications.handlebars.renderTemplate(template, {
      label, ...options, weapons: weaponSheetCards(actor, options),
    });
    if (mounts.get(sheet) !== mount || revision !== mount.revision) return;
    const focused = root.ownerDocument.activeElement;
    const action = root.contains(focused) && focused.matches(commandSelector) ? focused.dataset : null;
    root.innerHTML = html || "";
    if (action) {
      const replacement = [...root.querySelectorAll(commandSelector)].find(button =>
        button.dataset.itemId === action.itemId && button.dataset.cpWeaponAction === action.cpWeaponAction
        && button.dataset.profileId === action.profileId);
      replacement?.focus({ preventScroll: true });
    }
  }

  registry.registerActorSheetTab({
    id: tabId, moduleId, label, icon: "fa-solid fa-gun", order: 90,
    actorTypes: ["character", "minion", "rival", "nemesis", "adversary"],
    visible: ({ sheet, user }) => sheet.options?.classes?.includes("starwarsffg")
      && sheet.options.classes.includes("v2") && Boolean(sheetAccess(sheet, user)),
    render({ root, actor, sheet }) {
      const nav = root.closest("form")?.querySelector(`.cm-slot-nav[data-tab="${tabId}"]`);
      if (nav) {
        nav.setAttribute("role", "button");
        nav.setAttribute("aria-label", label);
        nav.tabIndex = 0;
        nav.addEventListener("keydown", event => {
          if (!["Enter", " "].includes(event.key)) return;
          event.preventDefault();
          nav.click();
        });
      }
      const mount = { root, sheet, actor, revision: 0 };
      mounts.set(sheet, mount);
      root.addEventListener("click", async event => {
        const button = event.target.closest(commandSelector);
        if (!button || sheetAccess(sheet, game.user) !== "edit") return;
        const item = actor.items.get(button.dataset.itemId);
        const command = commands[button.dataset.cpWeaponAction];
        if (!item?.isOwner || !weaponState(item) || !command) return;
        button.disabled = true;
        await submitInventoryChange(() => {
          requireInventoryAccess(item);
          return command(item, button);
        });
        button.disabled = false;
      });
      return paint(mount);
    },
    onClose: ({ sheet }) => mounts.delete(sheet),
  });

  for (const hook of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, item => {
      if (!item.actor) return;
      for (const mount of mounts.values()) {
        if (mount.root.isConnected && sheetUsesActor(mount.sheet, item.actor)) void submitInventoryChange(() => paint(mount));
      }
    });
  }
}
