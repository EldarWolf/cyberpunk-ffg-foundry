import { attackWeapon } from "./attack.mjs";
import { writeInventory } from "./inventory.mjs";
import { moduleId, weaponState } from "./profiles.mjs";
import { canTakeCraft, leasesKey, readAssignments, registerRiggerControl, resolveToken, riggerChanged } from "./rigger-control.mjs";
import { changeRoster, droneSkillSource, readCraft, rosterFor } from "./rigger-roster.mjs";
import { eligibleDrone, riggerSetting } from "./rigger-state.mjs";
import { canRollStoredCraft, droneKey, planStorageChange, readStorageDrop, readStoredCraft, registerStorageDrag,
  storageKey, storedCrafts, worldActorFor } from "./rigger-storage.mjs";
import { newPool, rollSimple } from "./roller.mjs";
import { defaultInventoryDockWidth, setRiggerRailWindow, sheetAccess, sheetUsesActor } from "./sheet-rail.mjs";

const status = { offline: "Связь отключена", online: "На связи", missing: "Аппарат недоступен",
  restricted: "Аппарат недоступен", reserve: "В резерве", deployed: "Активирован" };
const statusIcon = { offline: "offline", online: "link", missing: "offline", restricted: "offline",
  reserve: "hangar", deployed: "activate" };
const modeName = { basic: "Basic Mode", pilot: "Полное погружение" };
const textOf = value => value == null || value === "" ? "—" : String(value);

function summary(drone) {
  const system = drone.system;
  const stats = system.stats;
  const endurance = stats?.wounds ?? stats?.hullTrauma ?? stats?.hulltrauma ?? system.hullTrauma;
  const armour = stats?.defence;
  const speed = stats?.speed?.value ?? system.speed?.value;
  return {
    endurance: endurance ? `${textOf(endurance.value)} / ${textOf(endurance.max ?? endurance.threshold)}` : "—",
    armour: [stats?.soak?.value ?? stats?.armour?.value ?? stats?.armor?.value, armour?.melee, armour?.ranged].map(textOf).join(" / "),
    speed, hasSpeed: speed != null && speed !== "",
  };
}

function displayCraft(craft, selected, active) {
  const { entry, token, drone, code } = craft;
  return {
    id: entry.id, label: token?.name ?? drone?.name ?? "Недоступный аппарат",
    status: status[code], statusIcon: statusIcon[code], code, selected, active,
    role: drone && game.i18n.localize(CONFIG.Actor.typeLabels?.[drone.type] ?? drone.type),
    portrait: drone?.img, telemetry: drone && summary(drone),
  };
}

export function registerRiggerSetting() {
  for (const key of [riggerSetting, leasesKey]) {
    game.settings.register(moduleId, key, {
      scope: "world", config: false, type: Object, default: {}, onChange: () => Hooks.callAll(riggerChanged),
    });
  }
}

export function registerRiggerConsole(DockedPanel) {
  const control = registerRiggerControl();
  const windows = new Map();
  const syncDirectoryDrag = registerStorageDrag(() => [...windows.values()].some(app =>
    app.rendered && app.reserve && sheetAccess(app.sheet, game.user) === "edit"));
  const entries = actor => rosterFor(readAssignments(), actor.uuid);
  const views = actor => [...entries(actor), ...storedCrafts(actor)];
  const read = (actor, entry) => entry.actorUuid
    ? readStoredCraft({ actor, entry, user: game.user, actors: game.actors })
    : readCraft({ actor, entry, user: game.user, actors: game.actors, resolveToken });
  const ship = (actor, id) => {
    const entry = views(actor).find(row => row.id === id);
    return entry && read(actor, entry);
  };

  class RiggerConsole extends DockedPanel {
    static DEFAULT_OPTIONS = { id: "cp-ffg-rigger", classes: ["cp-rigger-window"],
      position: { width: defaultInventoryDockWidth, height: 600 }, dock: { releaseOnDetach: true },
      window: { title: "Консоль риггера", resizable: true }, actions: {
        async riggerTab(_event, element) {
          const previous = this.reserve;
          this.reserve = element.dataset.tab === "reserve";
          if (!this.reserve) this.solo = element.dataset.tab === "solo";
          if (previous !== this.reserve) {
            this.selectedByView[Number(previous)] = this.selected;
            this.selected = this.selectedByView[Number(this.reserve)];
            this.mode = "basic";
          }
          this.gmDraft = null;
          this.adding = false;
          await this.render();
        },
        async selectCraft(_event, element) {
          this.gmDraft = null;
          this.adding = false;
          if (this.selected !== element.dataset.id) this.mode = "basic";
          this.selected = element.dataset.id;
          await this.render();
        },
        async addCraft() { this.adding = true; this.gmDraft = null; await this.render(); },
        async saveCraft() { await this.save(false); },
        async removeCraft() { await this.save(true); },
        async markStoredDrone() { await this.markStoredDrone(); },
        async storedControl(_event, element) { await this.changeStored(element.dataset.command); },
        async riggerControl(_event, element) { await this.change(element.dataset.command); },
        async droneRoll(_event, element) { await this.check(element.dataset.skill, element.dataset.item, element.dataset.profile); },
      } };
    static PARTS = { console: { template: `modules/${moduleId}/templates/rigger-window.hbs`,
      scrollable: [".cp-rigger-roster", ".cp-rigger-summary"] } };

    constructor(sheet, options) {
      super(sheet, options);
      this.reserve = false;
      this.solo = false;
      this.selectedByView = [];
      this.mode = "basic";
    }

    get sheet() { return this.hostSheet; }
    get dockWidth() { return this.resizedWidth ?? super.dockWidth; }

    bindResize() {
      if (this.resizeBinding) return;
      const handle = this.element.querySelector(".window-resize-handle");
      if (!handle) return;
      this.resizeBinding = new AbortController();
      const { signal } = this.resizeBinding;
      let start;
      handle.addEventListener("pointerdown", event => {
        if (event.button === 0) start = { pointer: event.pointerId, width: this.position.width };
      }, { signal });
      const ownerWindow = handle.ownerDocument.defaultView;
      ownerWindow.addEventListener("pointercancel", event => {
        if (start?.pointer === event.pointerId) start = undefined;
      }, { signal, capture: true });
      ownerWindow.addEventListener("pointerup", event => {
        if (start?.pointer !== event.pointerId) return;
        const { width } = start;
        start = undefined;
        if (this.position.width === width) return;
        this.resizedWidth = this.position.width;
        this.requestDockLayout();
      }, { signal, capture: true });
    }

    async _prepareContext(options) {
      const { actor } = this.sheet;
      const rights = sheetAccess(this.sheet, game.user);
      const editable = rights === "edit";
      const ships = views(actor).filter(entry => Boolean(entry.reserve) === this.reserve).map(entry => read(actor, entry));
      const current = ships.find(craft => craft.entry.id === this.selected) ?? ships[0];
      if (current?.entry.id !== this.selected) this.mode = "basic";
      this.selected = current?.entry.id;
      const stored = Boolean(current?.entry.actorUuid);
      const rows = ships.map(craft => displayCraft(craft, craft === current,
        !craft.entry.actorUuid && control.isActive(actor, craft)));
      const active = !stored && current && control.isActive(actor, current);
      const canUseStored = editable && stored && current.canUse;
      const canCheck = editable && (stored ? canRollStoredCraft(current) : current?.code === "online");
      const canChooseMode = Boolean(editable && (stored ? canCheck : active));
      if (!canChooseMode) this.mode = "basic";
      const canTake = !stored && !game.user.isGM && editable && !active
        && canTakeCraft(current, game.user, actor, globalThis.canvas?.scene?.id);
      const canProfile = Boolean(canCheck && (active || stored));
      const canSkill = canCheck && (!stored || current.difficulty !== null);
      const drone = !this.reserve || stored ? current?.drone : null;
      const skills = drone ? Object.entries(drone.system.skills ?? {}).filter(([key, skill]) => key === "Perception" || Number(skill.rank) > 0)
        .map(([key, skill]) => ({ key, label: game.i18n.localize(skill.label ?? key), rank: skill.rank })) : [];
      const profiles = drone ? [...drone.items].flatMap(item => (weaponState(item)?.profiles ?? []).map(profile =>
        ({ item: item.id, name: item.name, id: profile.id, label: profile.label, rounds: profile.loaded?.rounds,
          hasRounds: profile.loaded?.rounds != null }))) : [];
      const isGM = game.user.isGM;
      const configure = isGM && (!stored || this.adding);
      const form = this.gmDraft ?? (!this.adding && !stored ? current?.entry : null) ?? { difficulty: "" };
      this.savedId = this.adding || stored ? null : current?.entry.id;
      this.savedRevision = this.adding || stored ? null : current?.entry.revision ?? null;
      const bases = configure ? game.actors.filter(drone => eligibleDrone(actor, drone)).sort((a, b) => a.name.localeCompare(b.name))
        .map(drone => ({ id: drone.id, name: drone.name, selected: drone.id === form.droneId })) : [];
      const tokens = configure ? [...game.scenes].flatMap(scene => [...scene.tokens].filter(token => !token.actorLink &&
        eligibleDrone(actor, token.baseActor)).map(token => ({ uuid: token.uuid, actorId: token.actorId,
        label: `${scene.name} · ${token.name}`, selected: token.uuid === form.tokenUuid }))) : [];
      return { ...await super._prepareContext(options), isGM, configure, stored, canUseStored,
        reserve: this.reserve, solo: this.solo, swarm: !this.solo && !this.reserve, canDrop: editable && this.reserve,
        rows, current: rows.find(row => row.selected), modeLabel: modeName[this.mode],
        drone: drone && { img: drone.img, ...summary(drone) }, canCheck, canSkill, canProfile, canTake, active, canChooseMode,
        ownChannel: control.current()?.actorUuid === actor.uuid, canManage: editable && Boolean(current),
        skills, profiles, pilot: this.mode === "pilot", form, bases, tokens, editing: this.savedId, error: this.error };
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.bindResize();
      windows.set(this.sheet, this);
      setRiggerRailWindow(this.sheet, this);
      syncDirectoryDrag();
      const drop = this.element.querySelector("[data-rigger-drop]");
      drop?.addEventListener("dragover", event => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        drop.classList.add("cp-rigger-drop-active");
      });
      drop?.addEventListener("dragleave", event => {
        if (!drop.contains(event.relatedTarget)) drop.classList.remove("cp-rigger-drop-active");
      });
      drop?.addEventListener("drop", event => {
        event.preventDefault();
        event.stopPropagation();
        drop.classList.remove("cp-rigger-drop-active");
        const data = readStorageDrop(event);
        void this.dropActor(data);
      });
      this.element.querySelector("[data-rigger-mode]")?.addEventListener("change", event => {
        this.mode = event.target.value;
        void this.render();
      });
      for (const image of this.element.querySelectorAll("[data-rigger-portrait]")) {
        if (image.complete && !image.naturalWidth) image.hidden = true;
        else image.addEventListener("error", () => { image.hidden = true; }, { once: true });
      }
      this.element.querySelector("[data-rigger-setup]")?.addEventListener("input", event => {
        const fields = event.currentTarget.elements;
        if (event.target.name === "tokenUuid" && fields.tokenUuid.value) {
          fields.droneId.value = fields.tokenUuid.selectedOptions[0].dataset.actor;
        }
        if (event.target.name === "droneId" && fields.tokenUuid.selectedOptions[0]?.dataset.actor !== fields.droneId.value) {
          fields.tokenUuid.value = "";
        }
        this.gmDraft = this.readForm();
      });
    }

    readForm() {
      const fields = this.element.querySelector("[data-rigger-setup]").elements;
      return { droneId: fields.droneId.value, tokenUuid: fields.tokenUuid.value || null, online: fields.online.checked,
        reserve: fields.reserve.checked, difficulty: fields.difficulty.value };
    }

    report(error) {
      this.error = error?.message ?? "";
      const node = this.element?.querySelector("[data-rigger-error]");
      if (node) node.textContent = this.error;
      if (error) ui.notifications.warn(error.message);
    }

    async markStoredDrone() {
      if (!game.user.isGM) return;
      this.report();
      const form = this.readForm();
      const drone = worldActorFor(game.actors, `Actor.${form.droneId}`);
      if (!eligibleDrone(this.sheet.actor, drone)) {
        return this.report(new Error("Выбери мирового актора с доступным Perception."));
      }
      const difficulty = form.difficulty === "" ? NaN : Number(form.difficulty);
      if (!Number.isSafeInteger(difficulty) || difficulty < 0) {
        return this.report(new Error("Укажи сложность проверки целым числом от 0."));
      }
      try {
        await drone.setFlag(moduleId, droneKey, { enabled: true, difficulty });
        ui.notifications.info(`«${drone.name}» доступен для хранилища владельца.`);
      } catch (error) { this.report(error); }
    }

    async dropActor(data) {
      if (data.type !== "Actor") return this.report(new Error("Перетащи актора из мирового каталога Actors."));
      if (this.reserve) await this.writeStorage("attach", data.uuid);
    }

    async changeStored(action) {
      const entry = storedCrafts(this.sheet.actor).find(row => row.id === this.selected);
      if (!entry) return;
      if (action === "detach") {
        const confirmed = await foundry.applications.api.DialogV2.confirm({
          window: { title: "Отвязать дрона" }, content: "<p>Убрать назначение из хранилища? Дрон останется в каталоге Actors.</p>",
          rejectClose: false, yes: { label: "Отвязать" }, no: { label: "Отмена" },
        });
        if (!confirmed) return;
      }
      await this.writeStorage(action, entry.actorUuid, entry.revision);
    }

    async writeStorage(action, craftUuid, expectedRevision) {
      this.report();
      try {
        await writeInventory(async () => {
          if (sheetAccess(this.sheet, game.user) !== "edit") throw new Error("Для хранилища нужны права владельца чарника.");
          const actor = this.sheet.actor;
          const change = planStorageChange({ actor, user: game.user, actors: game.actors, craftUuid, action,
            expectedRevision, revision: foundry.utils.randomID() });
          if (!change) return;
          const flag = `${storageKey}.${change.key}`;
          if (change.record) {
            await actor.setFlag(moduleId, flag, change.record);
            this.reserve = change.record.reserve;
            this.selected = `stored:${change.key}`;
            this.gmDraft = null;
            this.adding = false;
          } else await actor.unsetFlag(moduleId, flag);
        });
        await this.render();
      } catch (error) { this.report(error); }
    }

    async save(remove) {
      if (!game.user.isGM || this.saving) return;
      this.saving = true;
      this.report();
      const form = this.readForm();
      const existingId = this.savedId;
      const expectedRevision = this.savedRevision;
      try {
        await writeInventory(async () => {
          const actor = await foundry.utils.fromUuid(this.sheet.actor.uuid);
          if (!actor || !game.user.isGM) throw new Error("Назначения меняет ГМ.");
          const assignments = readAssignments();
          const revision = foundry.utils.randomID();
          const next = changeRoster({ actor, assignments, existingId, expectedRevision, revision, actors: game.actors, resolveToken,
            entry: { ...form, droneId: remove ? "" : form.droneId, difficulty: form.difficulty === "" ? NaN : Number(form.difficulty) } });
          this.gmDraft = null;
          this.adding = false;
          if (!remove) {
            this.reserve = form.reserve;
            this.selected = existingId ?? revision;
          }
          if (next !== assignments) await game.settings.set(moduleId, riggerSetting, next);
          else await this.render();
        });
      } catch (error) { this.report(error); }
      finally { this.saving = false; }
    }

    async change(action) {
      if (this.changing) return;
      const { actor } = this.sheet;
      const release = action === "release" ? control.current() : null;
      const entry = entries(actor).find(row => row.id === (release?.craftId ?? this.selected))
        ?? (release && { id: release.craftId, revision: release.revision });
      if (!entry || sheetAccess(this.sheet, game.user) !== "edit") return;
      this.changing = true;
      this.report();
      try {
        await control.change(action, actor, entry);
        if (action === "reserve" || action === "deploy") {
          this.reserve = action === "reserve";
          this.selected = entry.id;
        }
        await this.render();
      } catch (error) { this.report(error); }
      finally { this.changing = false; }
    }

    async check(key, itemId, profileId) {
      if (this.checking) return;
      this.checking = true;
      this.report();
      const uuid = this.sheet.actor.uuid;
      const id = this.selected;
      const stored = id?.startsWith("stored:");
      const mode = this.mode;
      const needsControl = mode === "pilot" || Boolean(itemId);
      const leaseId = control.current()?.id;
      const verify = async revision => {
        const actor = await foundry.utils.fromUuid(uuid);
        if (!actor?.testUserPermission(game.user, "OWNER") || !this.rendered || sheetAccess(this.sheet, game.user) !== "edit") {
          throw new Error("Для проверки нужны права владельца чарника.");
        }
        const craft = ship(actor, id);
        if (stored) {
          if (!canRollStoredCraft(craft)) throw new Error("Активируй дрона и проверь право владельца.");
        } else if (craft?.code !== "online") throw new Error("Проверь связь и назначение аппарата.");
        if (revision !== undefined && craft.entry.revision !== revision) throw new Error("Назначение или связь изменились.");
        if (!stored && needsControl && (!leaseId || !control.isActive(actor, craft, leaseId))) {
          throw new Error("Возьми управление этим жетоном для выбранного действия.");
        }
        return { actor, craft };
      };
      try {
        const { actor, craft } = await verify();
        const drone = craft.drone;
        const item = itemId && drone.items.get(itemId);
        const profile = item && weaponState(item)?.profiles.find(row => row.id === profileId);
        if (itemId && (!item?.isOwner || !profile)) throw new Error("Профиль дрона недоступен.");
        const source = droneSkillSource(drone, actor, profile?.skill ?? key, mode);
        if (!source.characteristic) throw new Error("У навыка дрона нет доступной характеристики.");
        const checkAgain = () => verify(craft.entry.revision);
        const label = modeName[mode];
        const name = craft.token?.name ?? drone.name;
        const speaker = stored ? { actor: actor.isToken ? actor.token.actorId : actor.id, alias: actor.name } : undefined;
        const card = { source: "rigger", subtitle: `${name} · ${label}`, mode, actorUuid: actor.uuid,
          droneUuid: drone.uuid, ...(craft.token ? { tokenUuid: craft.token.uuid } : {}) };
        if (profile) {
          await attackWeapon(item, { route: "rigger", profileId,
            control: { rigger: actor, source, card, label, verify: checkAgain, speaker } });
        } else {
          const difficulty = stored ? craft.difficulty : craft.entry.difficulty;
          if (difficulty === null) throw new Error("ГМ ещё не задал сложность проверки дрона.");
          const skill = source.skill;
          const value = Number(source.characteristic.value);
          const rank = Number(skill.rank);
          const pool = await newPool({ ...skill, ability: Math.max(value, rank), difficulty });
          pool.upgrade(Math.min(value, rank) + (Number(skill.upgrades) || 0));
          const title = key === "Perception" ? "Осмотр дроном · Perception" : `Дрон · ${game.i18n.localize(skill.label ?? key)}`;
          await rollSimple({ title, pool, actor, source: "rigger", cardDetails: card,
            subtitle: [name, label, source.manual].filter(Boolean).join(" · "), verify: checkAgain, speaker });
        }
      } catch (error) { this.report(error); }
      finally { this.checking = false; }
    }

    async _onClose(options) {
      this.resizeBinding?.abort();
      this.resizeBinding = undefined;
      if (windows.get(this.sheet) === this) {
        windows.delete(this.sheet);
        setRiggerRailWindow(this.sheet, null, this.restoreFocus !== false && this.sheet.rendered);
      }
      syncDirectoryDrag();
      await super._onClose(options);
    }
  }

  function refresh() {
    for (const [sheet, app] of windows) {
      if (!sheetAccess(sheet, game.user)) void app.close();
      else if (app.rendered) void app.render();
    }
  }
  for (const hook of [riggerChanged, "createActor", "updateActor", "updateToken", "deleteToken", "canvasReady", "userConnected",
    "createItem", "updateItem", "deleteItem"]) Hooks.on(hook, refresh);
  Hooks.on("deleteActor", actor => {
    for (const [sheet, app] of windows) if (sheetUsesActor(sheet, actor)) void app.close();
    refresh();
  });
  return {
    async open(sheet) {
      if (!sheet?.rendered || !sheetAccess(sheet, game.user)) throw new Error("Консоль недоступна.");
      const current = windows.get(sheet);
      const app = current?.rendered ? current : await RiggerConsole.open(sheet);
      app.bringToFront();
    },
    close(sheet) {
      const app = windows.get(sheet);
      if (!app) return;
      app.restoreFocus = false;
      if (app.dockMode === "floating") void app.close();
    },
  };
}
