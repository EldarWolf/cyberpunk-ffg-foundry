import { moduleId } from "./profiles.mjs";
import { rollSimple, newPool } from "./roller.mjs";
import { sheetAccess } from "./sheet-rail.mjs";
import { nodeDifficulty, protectionText, defenseRatings, generateNodeMap, manualNodeMap, protectionTypes, tapNodeTypes } from "./tap-node-map.mjs";
import { dragPoint, positionDraft, linkButtons, chartGlyph, chartStrip, inspectTapBoard, layoutNodeBoard, nextMapId } from "./tap-node-display.mjs";
import { registerTapNodeService, tapNodesChanged } from "./tap-node-service.mjs";
import { nodeProjection, retainedGates } from "./tap-node-session.mjs";
import { tapState } from "./tap-state.mjs";
import { newTapMapKey } from "./tap-node-vault.mjs";

const fit = () => ({ scale: 1, x: 0, y: 0 });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const generation = draft => ({ type: draft.type, difficulty: draft.difficulty, size: draft.size, seed: draft.seed });

export function draftView(map, live) {
  const known = new Map(live?.nodes.map(node => [node.id, node]) ?? []);
  const carried = live ? retainedGates(live, map, live.edges.filter(e => e.open).map(e => e.id)) : [];
  return {
    ...live, name: map.name, fog: 0, turn: live?.turn ?? { moves: 0, acted: false },
    positions: live?.positions ?? { player: null, sysop: map.sysop },
    exit: map.exit,
    nodes: map.nodes.map(node => ({ ...known.get(node.id), id: node.id, name: node.name, point: node.point, scout: node.scout,
      difficulty: nodeDifficulty(map, node) ?? undefined, flavor: protectionText(node),
      known: live ? Boolean(known.get(node.id)?.known) : true, player: node.id === live?.positions.player,
      sysop: node.id === (live?.positions.sysop ?? map.sysop) })),
    edges: map.edges.map(edge => ({ ...edge, flavor: protectionText(edge), open: edge.rating === null || carried.includes(edge.id) })),
  };
}

export function registerTapNodeWindow() {
  const service = registerTapNodeService();
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  let desk;
  function installDesk(root = ui.actors?.element) {
    if (!game.user.isGM || !root?.querySelector || root.querySelector("[data-tap-desk]")) return;
    const directory = root.querySelector(".directory-list");
    if (!directory) return;
    const button = root.ownerDocument.createElement("button");
    button.type = "button";
    button.dataset.tapDesk = "";
    button.textContent = "Карты TAP";
    button.addEventListener("click", () => { desk ??= new TapNodeWindow(); void desk.openScene(); });
    directory.before(button);
  }
  Hooks.on("renderActorDirectory", (_app, root) => installDesk(root));
  if (game.ready) queueMicrotask(() => installDesk());
  else Hooks.once("ready", () => installDesk());

  class TapNodeWindow extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      classes: ["cp-tap-node-window"], position: { width: 1080, height: 760 },
      window: { title: "Игровой взлом", resizable: true },
      actions: {
        async nodePanel(_event, element) {
          this.panel = element.dataset.panel || null;
          this.blank = false;
          this.anchor = null;
          if (!this.panel) this.restoreSelection();
          await this.render();
        },
        async nodeMenu(_event, element) {
          const rect = element.getBoundingClientRect();
          await this.openMenu(null, rect.left, rect.top, "more");
        },
        async nodeInvite() {
          const form = this.element.querySelector("[data-invite]");
          const [actorId, playerId] = form.elements.pair.value.split("/");
          const entryId = form.elements.start.value;
          await this.run(() => service.invite(service.groupId(), { actorId, playerId, entryId }));
        },
        async nodeMember(_event, element) {
          const id = element.dataset.member;
          const member = service.members().find(row => row.id === id);
          if (!member) return;
          const action = element.dataset.op;
          if (action === "focus") {
            this.panel = null;
            this.selection = { kind: "node", id: member.session.positions.player };
            this.recenter = true;
            await this.run(() => service.select(id));
          } else if (action === "entry") {
            const entry = element.closest("article").querySelector("select").value;
            await this.run(() => service.entry(service.groupId(), id, entry));
          } else if (action === "remove") {
            const ok = await foundry.applications.api.DialogV2.confirm({
              window: { title: "Отозвать допуск?" }, rejectClose: false,
              content: "<p>Карта закроется у этого участника. Его личный прогресс будет удалён.</p>",
              yes: { label: "Отозвать" }, no: { label: "Отмена" },
            });
            if (ok) await this.run(() => service.revoke(service.groupId(), id));
          }
        },
        async nodeShare(_event, element) {
          const users = [...this.element.querySelectorAll("[data-audience]:checked")].map(el => el.value);
          const target = this.selection.id;
          const mode = element.dataset.mode;
          const all = this.element.querySelector("[data-audience-all]").checked;
          await this.run(async () => {
            await service.knowledge(service.groupId(), all ? "all" : users, target, mode);
            this.panel = null;
            this.restoreSelection();
          });
        },
        async nodeDraftEntry() {
          this.editor.entryId = this.selection.id;
          this.panel = null;
          await this.render();
        },
        async nodeGenerateKey() {
          await this.run(() => { this.newKey = newTapMapKey(); });
        },
        async nodeUnlock() {
          const value = this.element.querySelector("[data-node-key]").value;
          await this.run(async () => {
            await service.unlock(value, !service.initialized());
            this.newKey = "";
          });
        },
        async nodeStart() {
          this.draft(manualNodeMap());
          await this.render();
        },
        async nodeLoad() {
          await this.run(() => {
            const id = this.element.querySelector("[data-map-library]").value;
            const template = service.loadMap(id);
            this.draft(template.map, template.entryId);
            this.panel = null;
            this.templateId = id;
          });
        },
        async nodeArchive() {
          await this.run(async () => {
            const { map, entryId } = this.editor;
            this.checkGeneration();
            const match = service.maps().find(row => row.name === map.name.trim());
            if (match && !await foundry.applications.api.DialogV2.confirm({
              window: { title: "Заменить сохранённую карту?" }, rejectClose: false,
              content: "<p>Карта с этим именем уже есть. Замена затронет только шаблон.</p>",
              yes: { label: "Заменить" }, no: { label: "Отмена" },
            })) return;
            this.templateId = await service.saveMap(map, entryId ?? this.record()?.entryId, match?.id);
            this.saved = "Сохранена карта «" + map.name + "».";
          });
        },
        async nodeWithdraw() {
          await this.run(() => service.withdraw(this.record().id));
        },
        async nodeEdit(_event, element) {
          this.startEdit();
          this.panel = element.dataset.panel || null;
          await this.render();
        },
        async nodeSource(_event, element) {
          this.editor.source = element.dataset.source;
          if (this.editor.source === "seed") this.editor.generated = null;
          else this.editor.map = { ...this.editor.map, type: this.editor.type, difficulty: this.editor.difficulty };
          this.error = "";
          await this.render();
        },
        async nodeGenerate() {
          await this.run(() => {
            const params = generation(this.editor);
            this.editor.map = generateNodeMap(params);
            this.editor.entryId = this.editor.map.start;
            this.selection = { kind: "node", id: this.editor.entryId };
            this.editor.generated = params;
            this.placements.clear();
            this.camera = fit();
          });
        },
        async nodeSave() {
          await this.run(async () => {
            const draft = this.editor;
            if (draft.kind === "new" && !draft.owner) {
              this.panel = "setup";
              this.focusAfter = "owner";
              throw Error("Выбери хакера и владельца для допуска.");
            }
            if (draft.kind === "active") await service.edit(draft.map, draft.recordId, draft.originalMap);
            else {
              this.checkGeneration();
              const [actorId, playerId] = (draft.owner ?? "").split("/");
              await service.start({ map: draft.map, actorId, playerId, entryId: draft.entryId });
            }
            this.editor = this.panel = this.returnTo = null;
          });
        },
        async nodeSetEntry() {
          await this.run(() => service.replaceEntry(this.record().actorId, this.selection.id));
        },
        async nodeRepublish() {
          const record = this.record();
          if (!record?.session?.done) return;
          await this.run(() => service.start({ ...record, entryId: this.selection.id }));
        },
        async nodeCancelEdit() {
          if (this.editor.originalSelection) this.selection = this.editor.originalSelection;
          this.editor = this.panel = null;
          this.error = "";
          await this.render();
        },
        async nodeAdd(_event, element) {
          this.startEdit();
          const { map } = this.editor;
          const current = this.selection?.kind === "node" ? this.selection.id : null;
          await this.run(() => {
            if (element.dataset.kind === "node") {
              if (map.nodes.length >= 9) throw Error("На карте может быть до девяти узлов.");
              const id = nextMapId(map.nodes, "node");
              map.nodes.push({ id, name: "Новый узел", reward: "" });
              this.selection = { kind: "node", id };
            } else {
              const from = current ?? map.nodes[0]?.id;
              const to = map.nodes.find(node => node.id !== from && !map.edges.some(edge =>
                (edge.from === from && edge.to === node.id) || (edge.to === from && edge.from === node.id)))?.id;
              if (!to || map.edges.length >= 18) throw Error("Выбери узел со свободным соседом для новой связи.");
              const id = nextMapId(map.edges, "link");
              map.edges.push({ id, from, to, rating: null });
              this.selection = { kind: "edge", id };
            }
            this.panel = "properties";
            this.focusAfter = "edit-field";
          });
        },
        async nodeRemove() {
          await this.run(() => {
            const { map } = this.editor;
            const { kind, id } = this.selection;
            if (kind === "edge") map.edges = map.edges.filter(edge => edge.id !== id);
            else {
              if ([map.start, map.sysop, map.exit].includes(id)) throw Error("Сначала переназначь вход, выход или старт сисопа.");
              map.nodes = map.nodes.filter(node => node.id !== id);
              map.edges = map.edges.filter(edge => edge.from !== id && edge.to !== id);
            }
            this.selection = { kind: "node", id: map.start };
            if (this.editor.entryId === id) this.editor.entryId = map.start;
            this.panel = null;
            this.focusAfter = "pick-node-" + map.start;
          });
        },
        async nodeFocusIntent() {
          const target = service.cursor() ?? service.cursors()[0];
          if (!target || this.editor) return;
          this.panel = null;
          this.recenter = true;
          this.selection = target.blocked ? { kind: "edge", id: target.edge } : { kind: "node", id: target.to };
          await this.render();
        },
        async nodePick(_event, element) {
          this.selection = { kind: element.dataset.kind, id: element.dataset.id };
          this.returnTo = null;
          const stage = element.closest("[data-node-stage]");
          const marker = element.getBoundingClientRect();
          const box = stage?.getBoundingClientRect();
          this.recenter = !box || marker.left < box.left + 42 || marker.right > box.right - 42
            || marker.top < box.top + 60 || marker.bottom > box.bottom - 66;
          this.panel = this.contextPick = null;
          this.focusAfter = this.focusId();
          if (!game.user.isGM && !this.editor) this.signalIntent(this.selection);
          await this.render();
        },
        nodeZoom(_event, element) {
          const op = element.dataset.op;
          if (op === "fit") return this.positionBoard(fit());
          const { scale, x, y } = this.camera;
          const next = clamp(scale * (op === "out" ? .8 : 1.25), .8, 2.5);
          this.positionBoard({ scale: next, x: x * next / scale, y: y * next / scale });
        },
        async nodeMove(_event, element) {
          const role = game.user.isGM ? "sysop" : "player";
          const from = element.dataset.from;
          if (role === "player" && (!this.intent || this.intent !== element.dataset.to)) return;
          await this.request({ op: "move", to: element.dataset.to, from });
        },
        async nodeGate(_event, element) {
          await this.request({ op: "gate", target: element.dataset.target, open: element.dataset.kind === "open" });
        },
        async nodeReveal(_event, element) {
          await this.request({ op: "reveal", target: element.dataset.target });
        },
        async nodeFreeRoll(_event, element) {
          const scout = element?.dataset.scout !== undefined;
          if (this.panel) await this.dismiss();
          if (this.rolling || !this.view() || this.view().done) return;
          this.rolling = true;
          try {
            await rollSimple({ title: scout ? "TAP · Разведка" : "TAP · Свободный бросок", source: "free", pool: await newPool(),
              actor: game.user.isGM ? undefined : this.actor,
              subtitle: "Собери пул вручную. Бросок не меняет карту." });
          } catch (error) { ui.notifications.warn(error.message); }
          finally { this.rolling = false; }
        },
        async nodeExit() {
          const proceed = await foundry.applications.api.DialogV2.confirm({
            window: { title: "Выйти из сеанса TAP" },
            content: game.user.isGM ? "<p>Завершить сеанс для всех участников?</p>" : "<p>Ты выйдешь из сеанса. Другие участники останутся на карте.</p>",
            yes: { label: "Подтвердить выход" }, no: { label: "Отмена" }, rejectClose: false,
          });
          if (proceed) await this.request({ op: "exit" });
        },
      },
    };

    static PARTS = { body: { template: `modules/${moduleId}/templates/tap-scene-window.hbs`, scrollable: [".cp-node-sheet"] } };

    constructor(sheet) {
      super();
      this.sheet = sheet;
      this.camera = fit();
      this.placements = new Map();
    }

    get actor() { return this.sheet?.actor; }
    owns() { return Boolean(this.actor && !this.actor.isToken && sheetAccess(this.sheet, game.user) === "edit"); }
    record() { return service.record(); }

    startEdit() {
      if (this.editor) return;
      const record = this.record();
      if (!game.user.isGM || !record || record.session?.done) throw Error("Карта недоступна для правки.");
      this.error = this.saved = "";
      this.editor = { kind: "active", map: structuredClone(record.map), originalSelection: this.selection, recordId: service.groupId(), originalMap: structuredClone(record.map) };
    }

    draft(map, entryId = map.start) {
      this.panel = "setup";
      this.error = this.saved = "";
      this.templateId = null;
      this.placements.clear();
      this.editor = { kind: "new", source: "manual", originalSelection: this.selection, map, seed: map.seed || "wolfs-lab-01",
        entryId, size: map.nodes.length, type: map.type, difficulty: map.difficulty };
      this.selection = { kind: "node", id: entryId };
    }

    checkGeneration() {
      const draft = this.editor;
      if (draft.source === "seed" && JSON.stringify(generation(draft)) !== JSON.stringify(draft.generated)) {
        throw Error("Сгенерируй карту с текущими параметрами.");
      }
    }

    signalIntent(selection) {
      const view = this.view();
      if (!view || view.done || game.user.isGM) return;
      const from = view.positions.player;
      const link = view.edges.find(edge => edge.id === selection?.id && [edge.from, edge.to].includes(from));
      const to = selection?.kind === "node" ? selection.id : link && (link.from === from ? link.to : link.from);
      this.intent = to !== from && view.edges.some(e => [e.from, e.to].includes(to) && [e.from, e.to].includes(from)) ? to : null;
      void service.request({ op: "intent", actorId: this.actor.id, session: view.id, from, to }).catch(() => undefined);
    }

    paintIntent() {
      if (!game.user.isGM || !this.rendered) return;
      const cursors = this.editor?.kind === "new" ? [] : service.cursors();
      const names = this.record()?.map.nodes;
      const name = id => names?.find(n => n.id === id)?.name;
      const line = this.element.querySelector("[data-node-intent]");
      const focus = this.element.querySelector("[data-action='nodeFocusIntent']");
      if (focus) focus.hidden = !cursors.length;
      const describe = row => name(row.from) + " → " + name(row.to) + (row.blocked ? " · гейт закрыт" : "");
      if (line) {
        const labels = cursors.map(row => game.actors.get(row.actorId)?.name + " · " + describe(row));
        line.textContent = labels.join("\n") || "Нет намерений";
        line.title = line.textContent;
      }
      for (const note of this.element.querySelectorAll("[data-member-intent]")) {
        const row = cursors.find(x => x.memberId === note.dataset.memberIntent);
        note.textContent = row ? describe(row) : "";
      }
      for (const wire of this.element.querySelectorAll("[data-wire]")) {
        wire.toggleAttribute("data-intended", cursors.some(row => row.edge === wire.dataset.wire));
      }
      for (const tile of this.element.querySelectorAll("[data-map-node]")) {
        tile.toggleAttribute("data-intended", cursors.some(row => row.to === tile.dataset.mapNode));
      }
    }

    view() {
      if (game.user.isGM) return nodeProjection(this.record()?.session, true);
      return this.owns() ? service.player(this.actor)?.view : null;
    }

    get accessLabel() {
      if (game.user.isGM) return "Карта TAP";
      const phase = this.owns() && service.player(this.actor)?.phase;
      if (phase === "entered") return "Продолжить взлом";
      if (phase === "ended") return "Открыть журнал взлома";
      return "Начать взлом";
    }

    async refreshAccess() {
      if (!game.user.isGM && this.owns() && game.users.activeGM) {
        await service.request({ op: "status", actorId: this.actor.id }).catch(() => undefined);
      }
    }

    async openScene() {
      if (this.opening) return;
      this.opening = true;
      try {
        this.error = "";
        if (!game.user.isGM && this.owns()) {
          this.awaitingOffer = false;
          try { await service.request({ op: "enter", actorId: this.actor.id }); }
          catch (error) { this.error = error.message; this.awaitingOffer = !service.player(this.actor); }
          // Re-entry clears the GM cursor. Don't offer a stale move from the previous window.
          const current = this.view()?.positions.player;
          this.intent = this.contextPick = this.panel = null;
          if (current) this.selection = { kind: "node", id: current };
        }
        await this.render({ force: true });
        this.bringToFront();
      } finally { this.opening = false; }
    }

    async _prepareContext(options) {
      const record = this.record(), full = record?.session;
      const setup = this.editor?.kind === "new";
      const view = setup ? null : this.view();
      if (!view && !this.editor && !record) this.contextPick = this.intent = this.selection = null;
      const isGM = game.user.isGM;
      const canHost = isGM && game.users.activeGM?.id === game.user.id && !this.actor?.isToken;
      const owner = !isGM && view?.playerId === game.user.id && this.owns();
      const role = isGM ? "sysop" : "player";
      const canPlay = owner || Boolean(canHost && full);
      const block = !view ? "Карта откроется после входа игрока."
        : view.done ? "Сеанс завершён." : !canPlay ? "Только просмотр."
          : !isGM && !tapState(this.actor).device ? "Для перемещения нужен TAP." : "";
      const canEnd = Boolean(canPlay && view && !view.done);
      const entryId = this.editor?.entryId ?? record?.entryId;
      const board = this.editor ? draftView(this.editor.map, view)
        : record && !view ? draftView(record.map, null) : view;
      if (!board && this.panel !== "library") this.panel = null;
      const key = setup ? "draft" : record?.id ?? view?.id;
      if (key !== this.boardKey) {
        this.boardKey = key;
        this.placements.clear();
        this.camera = fit();
        this.recenter = true;
        this.intent = null;
      }
      let data = {};
      if (board) {
        const nodes = this.selection?.kind === "edge" ? board.edges : board.nodes;
        if (!nodes.some(node => node.id === this.selection?.id)) {
          if (!isGM) this.intent = this.panel = null;
          this.selection = { kind: "node", id: board.positions[role] ?? board.nodes[0]?.id };
        }
        const { positions, points } = layoutNodeBoard(board.nodes, board.edges, board.nodes[0]?.id, this.placements);
        this.placements = positions;
        this.points = points;
        if (this.contextPick) {
          const collection = this.contextPick.kind === "node" ? board.nodes : board.edges;
          if (!collection.some(item => item.id === this.contextPick.id)) this.contextPick = this.panel = null;
        }
        const picked = this.contextPick ?? this.selection;
        if (this.intent === board.positions.player) this.intent = null;
        data = inspectTapBoard(board, role, picked, { block: this.editor ? "Правка карты" : block });
        data.strip = chartStrip(data, role, canEnd && !this.editor, this.intent);
        data.origin = board.positions[role];
        data.nodes = data.nodes.map(node => {
          const occupants = !setup && canHost ? service.members().filter(row => row.session && !row.session.done
            && row.session.positions.player === node.id).map(row => game.actors.get(row.actorId)?.name ?? "Игрок") : [];
          return { ...node, ...points.get(node.id), entry: node.id === entryId, exit: node.id === board.exit,
            player: occupants.length > 0 || node.player, players: occupants.length ? "Игрок · " + occupants.length : "Игрок",
            label: [node.label, ...occupants].join(" · "), glyph: chartGlyph(node.masked ? "mystery" : node.id) };
        });
        const badges = linkButtons(points, data.edges);
        data.edges = data.edges.map(edge => {
          const p = points.get(edge.from), q = points.get(edge.to);
          return { ...edge, p, q, route: data.strip.route === edge.id, gate: edge.masked ? !edge.open : edge.rating !== null,
            glyph: chartGlyph(!edge.open ? "lock" : edge.masked || edge.rating === null ? "pass" : "open"), ...badges.get(edge.id) };
        });
      }
      const editor = this.editor;
      const draftNode = editor?.map.nodes.find(node => this.selection?.kind === "node" && node.id === this.selection.id);
      const selectedEntry = board?.nodes.find(node => this.selection?.kind === "node" && node.id === this.selection.id);
      const draftEdge = editor?.map.edges.find(edge => this.selection?.kind === "edge" && edge.id === this.selection.id);
      const related = draftEdge && editor.map.nodes.map(node => ({
        ...node, from: node.id === draftEdge.from, to: node.id === draftEdge.to,
      }));
      const memberRows = !setup && canHost ? service.members() : [];
      const members = memberRows.map(row => {
        const state = row.session;
        const id = this.selection?.id;
        const pending = row.pending?.find(change => change.id === id)?.mode;
        const visibility = state ? !state.seen.includes(id) ? "hidden"
          : state.masks?.some(m => m.id === id) ? "masked" : "known" : pending;
        const name = game.actors.get(row.actorId)?.name || "Актор недоступен";
        return {
          id: row.id, name, owner: game.users.get(row.playerId)?.name, selected: row.id === record.id,
          waiting: !state, playing: state && !state.done, done: state?.done,
          where: state && record.map.nodes.find(n => n.id === state.positions.player)?.name,
          entry: record.map.nodes.find(n => n.id === row.entryId)?.name,
          nodes: record.map.nodes.map(n => ({ id: n.id, name: n.name, selected: row.entryId === n.id })),
          knowledge: { known: "Известно", masked: "?", hidden: "Скрыто" }[visibility] || "При входе",
        };
      });
      const eligible = canHost && (setup || this.panel === "members") ? [...game.actors].filter(actor => tapState(actor).device)
        .flatMap(actor => [...game.users].filter(user => !user.isGM && actor.testUserPermission(user, "OWNER")
          && !memberRows.some(row => row.actorId === actor.id && row.playerId === user.id))
          .map(user => ({ id: actor.id + "/" + user.id, name: actor.name + " · " + user.name,
            selected: editor?.owner === actor.id + "/" + user.id }))) : [];
      const difficulty = (label, value) => Number.isInteger(value) ? {
        name: label + " · " + value, dice: Array(value).fill(CONFIG.FFG.DIFFICULTY_ICON),
      } : null;
      const checks = [difficulty("Сложность узла", data.detailNode?.difficulty),
        difficulty("Гейт", data.gate?.rating), canHost && difficulty("Разведка", data.detailNode?.scout)].filter(Boolean);
      return {
        ...await super._prepareContext(options), ...data, board, view, editor, draftNode, draftEdge, related,
        members, eligible, checks, manage: Boolean(members.length && !editor && !full?.done),
        showMembers: this.panel === "members", showAudience: this.panel === "audience",
        protectionOptions: Object.entries(protectionTypes).map(([id, name]) =>
          ({ id, name, selected: id === ((draftNode ?? draftEdge)?.protection ?? "none") })),
        nodeChecks: draftNode && [["", "Без проверки"], ["inherit", "По сложности карты"],
          ...[0, 1, 2, 3, 4, 5].map(n => [n, "Сложность " + n])]
          .map(([value, name]) => ({ value, name, selected: value === (draftNode.check === "command" ? "" : draftNode.check ?? "") })),
        resetsGate: Boolean(draftEdge && draftEdge.rating !== null && !board.edges.find(e => e.id === draftEdge.id)?.open
          && view?.edges.some(e => e.id === draftEdge.id && e.open && e.rating !== null)),
        edgeGate: Boolean(draftEdge && draftEdge.rating !== null), setup,
        activeEdit: editor?.kind === "active", isSeed: editor?.source === "seed", advanced: this.advanced,
        lastNotice: view?.notice && !view.journal?.includes(view.notice) ? view.notice : "",
        panel: this.panel, menu: this.panel === "menu", showSetup: this.panel === "setup", blank: this.blank,
        properties: this.panel === "properties", mapSettings: this.panel === "settings",
        showLibrary: this.panel === "library", showInfo: this.panel === "info", history: this.panel === "history",
        isNode: this.selection?.kind === "node", canChange: canHost && (editor || record && !full?.done),
        chartStatus: setup ? "Черновик" : view?.done ? "Завершено" : !view ? "Ожидание" : isGM ? "ГМ" : "Игрок",
        title: board?.name || "Игровой взлом TAP", scale: Math.round(this.camera.scale * 100),
        canEnd, isPlayer: role === "player", error: this.error,
        canStart: canHost && service.unlocked() && !editor,
        canPublish: !record || Boolean(full?.done), canWithdraw: canHost && record && !full && !editor,
        saved: editor && this.saved,
        library: canHost && !editor ? service.maps().map(row => ({ ...row, selected: row.id === this.templateId })) : [],
        canEdit: canHost && !editor && record && !full?.done,
        canReplaceEntry: canHost && !editor && record && !full?.done && selectedEntry && selectedEntry.id !== entryId,
        canRepublish: canHost && !editor && full?.done && selectedEntry,
        entryName: board?.nodes.find(node => node.id === entryId)?.name,
        actualEntry: full?.entryId !== entryId && record?.map.nodes.find(node => node.id === full?.entryId)?.name,
        admitted: !setup && record && game.users.get(record.playerId)?.name,
        admittedActor: record && game.actors.get(record.actorId)?.name,
        admittedStatus: record && (!full ? "Ожидает входа" : full.done ? "Сеанс завершён" : "Вошёл в сеанс"),
        locked: canHost && !service.unlocked(), initialized: canHost && service.initialized(),
        newKey: this.newKey,
        offerReady: !isGM && this.owns() && service.player(this.actor)?.phase === "offered",
        types: Object.entries(tapNodeTypes).map(([id, name]) => ({ id, name, selected: editor?.type === id })),
        setupActors: editor?.kind === "new" && {
          users: eligible,
          anchors: editor.map.nodes.map(node => ({ ...node, start: node.id === editor.map.start,
            sysop: node.id === editor.map.sysop, exit: node.id === editor.map.exit })),
        },
      };
    }

    async render(options) {
      const before = this.element?.ownerDocument.activeElement;
      const focus = this.focusAfter ?? (this.element?.contains(before) && before?.dataset?.nodeFocus);
      this.focusAfter = null;
      const result = await super.render(options);
      const root = this.element, current = root?.ownerDocument.activeElement;
      if (focus && root && (current === root.ownerDocument.body || root.contains(current))) {
        const scope = root.querySelector(".cp-node-sheet") ?? root;
        const controls = [...scope.querySelectorAll("[data-node-focus]")];
        const same = controls.find(el => el.dataset.nodeFocus === focus);
        const fallback = controls.find(el => el.dataset.nodeFocus === `pick-${this.selection?.kind}-${this.selection?.id}`);
        (same ?? fallback)?.focus({ preventScroll: true });
      }
      return result;
    }

    focusId() { return "pick-" + this.selection?.kind + "-" + this.selection?.id; }

    restoreSelection() {
      this.contextPick = null;
      this.focusAfter = this.returnTo ?? this.focusId();
      this.returnTo = null;
    }

    async dismiss() {
      this.panel = null;
      this.restoreSelection();
      await this.render();
    }

    async openMenu(target, x, y, opener) {
      this.returnTo = opener ?? target?.dataset.nodeFocus ?? "stage";
      this.blank = !target && !opener;
      if (target) {
        const pick = { kind: target.dataset.kind, id: target.dataset.id };
        if (game.user.isGM) this.selection = pick;
        else this.contextPick = pick;
      }
      const root = this.element.querySelector(".cp-node-scene").getBoundingClientRect();
      this.anchor = { x: x - root.left, y: y - root.top };
      this.panel = "menu";
      await this.render();
    }

    bindLayer() {
      const scene = this.element.querySelector(".cp-node-scene");
      this.keys?.abort();
      const layer = scene.querySelector(".cp-node-layer");
      if (!layer) return;
      const sheet = layer.querySelector(".cp-node-sheet");
      const win = scene.ownerDocument.defaultView;
      const keys = this.keys = new win.AbortController();
      const position = () => {
        if (this.panel !== "menu" || !scene.isConnected) return;
        const { x, y } = this.anchor;
        const side = x + sheet.offsetWidth + 26 < scene.clientWidth ? x + 20 : x - sheet.offsetWidth - 20;
        sheet.style.left = clamp(side, 8, scene.clientWidth - sheet.offsetWidth - 8) + "px";
        sheet.style.top = clamp(y, 8, scene.clientHeight - sheet.offsetHeight - 8) + "px";
      };
      position();
      this.layerObserver = new ResizeObserver(position);
      this.layerObserver.observe(scene);
      keys.signal.addEventListener("abort", () => this.layerObserver.disconnect(), { once: true });
      layer.addEventListener("click", event => { if (event.target === layer) void this.dismiss(); });
      const items = () => [...sheet.querySelectorAll("button:not(:disabled),input,select,textarea,summary")]
        .filter(el => el.getClientRects().length);
      win.addEventListener("keydown", event => {
        if (!this.panel || !this.element.contains(event.target) && event.target !== scene.ownerDocument.body) return;
        const options = items();
        const index = options.indexOf(event.target);
        if (event.key === "Escape") void this.dismiss();
        else if (event.key === "Tab" || this.panel === "menu" && ["ArrowUp", "ArrowDown"].includes(event.key)) {
          const back = event.shiftKey || event.key === "ArrowUp";
          options[(index + (back ? -1 : 1) + options.length) % options.length]?.focus();
        } else return;
        event.preventDefault();
        event.stopImmediatePropagation();
      }, { capture: true, signal: keys.signal });
      // Focus inside the new panel even if Foundry just replaced the focused marker.
      const first = items()[0];
      if (first) first.focus({ preventScroll: true });
    }

    positionBoard(changes = {}) {
      const stage = this.element?.querySelector("[data-node-stage]");
      if (!stage || !stage.clientWidth) return;
      const plane = stage.querySelector("[data-node-plane]");
      const camera = this.camera = { ...this.camera, ...changes };
      const markers = [...plane.querySelectorAll("[data-map-node]")];
      if (!markers.length) return;
      const width = stage.clientWidth, height = stage.clientHeight;
      const cols = markers.map(el => parseFloat(el.style.getPropertyValue("--x")) / 100);
      const rows = markers.map(el => parseFloat(el.style.getPropertyValue("--y")) / 100);
      // In the GM editor, the coordinate frame must stay put as the extreme nodes move.
      const fixed = this.editor || (game.user.isGM && this.record()?.map.nodes.some(n => n.point));
      const left = fixed ? .1 : Math.min(...cols), right = fixed ? .9 : Math.max(...cols);
      const top = fixed ? .22 : Math.min(...rows), bottom = fixed ? .8 : Math.max(...rows);
      const span = right - left;
      // Expand a short, newly explored path around the centre without enlarging labels.
      plane.style.width = Math.max(740, Math.min(width * 2.1, (width - 166) / Math.max(.25, span))) + "px";
      const w = plane.offsetWidth * camera.scale, h = plane.offsetHeight * camera.scale;
      const dx = (width - w * (left + right)) / 2;
      const dy = (height - h * (top + bottom)) / 2;
      if (this.recenter) {
        this.recenter = false;
        const target = plane.querySelector('[aria-pressed="true"]');
        if (target) {
          camera.x = width / 2 - dx - target.offsetLeft * camera.scale;
          camera.y = height / 2 - dy - target.offsetTop * camera.scale;
        }
      }
      const limitX = Math.max(0, (w * span + 172 - width) / 2);
      const limitY = Math.max(0, (h * (bottom - top) + 205 - height) / 2);
      camera.x = clamp(camera.x, -limitX, limitX);
      camera.y = clamp(camera.y, -limitY, limitY);
      plane.style.transform = "translate(" + (dx + camera.x) + "px," + (dy + camera.y) + "px) scale(" + camera.scale + ")";
      this.element.querySelector("[data-node-scale]").textContent = Math.round(camera.scale * 100) + "%";
    }

    bindNodeDrag(stage) {
      if (!this.editor || !game.user.isGM) return;
      const plane = stage.querySelector("[data-node-plane]");
      const shift = (element, point) => {
        element.style.setProperty("--x", point.x + "%");
        element.style.setProperty("--y", point.y + "%");
      };
      for (const button of plane.querySelectorAll("[data-map-node]")) {
        const id = button.dataset.mapNode;
        let drag;
        button.addEventListener("pointerdown", event => {
          if (event.button !== 0 || !event.isPrimary) return;
          const rect = plane.getBoundingClientRect();
          drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, rect };
          button.setPointerCapture(event.pointerId);
        });
        button.addEventListener("pointermove", event => {
          if (event.pointerId !== drag?.pointer) return;
          const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
          if (!drag.point && Math.hypot(dx, dy) < 4) return;
          drag.point = dragPoint(this.points.get(id), dx, dy, drag.rect.width, drag.rect.height);
          shift(button, drag.point);
          button.toggleAttribute("data-dragging", true);
          for (const edge of this.editor.map.edges) {
            if (![edge.from, edge.to].includes(id)) continue;
            const key = edge.from === id ? "1" : "2";
            const wire = [...plane.querySelectorAll("[data-wire]")].find(el => el.dataset.wire === edge.id);
            wire.setAttribute("x" + key, drag.point.x);
            wire.setAttribute("y" + key, drag.point.y);
          }
          const badges = linkButtons(new Map(this.points).set(id, drag.point), this.editor.map.edges);
          for (const el of plane.querySelectorAll(".cp-node-link")) shift(el, badges.get(el.dataset.id));
        });
        button.addEventListener("pointerup", event => {
          if (event.pointerId !== drag?.pointer) return;
          const point = drag.point;
          drag = null;
          if (!point) return;
          button.addEventListener("click", e => e.stopPropagation(), { once: true });
          this.editor.map = positionDraft(this.editor.map, this.points, id, point);
          this.selection = { kind: "node", id };
          this.saved = "";
          this.focusAfter = this.focusId();
          void this.render();
        });
        button.addEventListener("lostpointercapture", () => {
          if (drag?.point) void this.render();
          drag = null;
        });
      }
    }

    bindBoard() {
      this.resize?.disconnect();
      const stage = this.element.querySelector("[data-node-stage]");
      if (!stage) return;
      this.positionBoard();
      this.bindNodeDrag(stage);
      this.resize = new ResizeObserver(() => {
        if (stage.clientWidth < 740 && this.stageWidth !== stage.clientWidth) this.recenter = true;
        this.stageWidth = stage.clientWidth;
        this.positionBoard();
      });
      this.resize.observe(stage);
      const context = (event, keyboard) => {
        const button = event.target.closest("[data-kind][data-id]");
        if (event.target.closest("[data-action]") && !button) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = (button || stage).getBoundingClientRect();
        void this.openMenu(button, keyboard ? rect.left + rect.width / 2 : event.clientX,
          keyboard ? rect.top + rect.height / 2 : event.clientY);
      };
      stage.addEventListener("contextmenu", event => context(event, false));
      stage.addEventListener("focusin", event => {
        if (!event.target.matches("[data-kind][data-id]:focus-visible")) return;
        const rect = event.target.getBoundingClientRect(), box = stage.getBoundingClientRect();
        const dist = (a, b) => a < 0 ? -a : b > 0 ? -b : 0;
        this.positionBoard({
          x: this.camera.x + dist(rect.left - box.left - 40, rect.right - box.right + 40),
          y: this.camera.y + dist(rect.top - box.top - 58, rect.bottom - box.bottom + 58),
        });
      });
      let drag;
      stage.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.target.closest("button")) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: { ...this.camera } };
        stage.setPointerCapture(event.pointerId);
      });
      stage.addEventListener("pointermove", event => {
        if (event.pointerId !== drag?.id) return;
        this.positionBoard({ x: drag.camera.x + event.clientX - drag.x, y: drag.camera.y + event.clientY - drag.y });
      });
      stage.addEventListener("lostpointercapture", () => { drag = null; });
      stage.addEventListener("keydown", event => {
        if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) return context(event, true);
        if (event.target !== stage) return;
        const directions = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
        if (event.key === "Home") this.positionBoard(fit());
        else if (directions[event.key]) {
          const [dx, dy] = directions[event.key];
          this.positionBoard({ x: this.camera.x + dx, y: this.camera.y + dy });
        } else return;
        event.preventDefault();
      });
    }

    bindEditor() {
      if (!this.editor) return;
      const root = this.element;
      const read = form => Object.fromEntries(new FormData(form));
      const setup = root.querySelector("[data-node-setup]");
      if (setup) {
        const sync = event => {
          if (event.target.name === "difficulty") this.editor.customDifficulty = true;
          if (event.target.name === "type" && !this.editor.customDifficulty) {
            setup.elements.difficulty.value = defenseRatings[setup.elements.type.value];
          }
          const { name, type, difficulty, size, seed, start, sysop, exit, ...data } = read(setup);
          const editor = this.editor;
          const rating = difficulty === "" ? NaN : Number(difficulty);
          Object.assign(editor, data, { type, difficulty: rating, size: Number(size || editor.size), seed: seed ?? editor.seed,
          });
          Object.assign(editor.map, { name, start, sysop, exit }, editor.source === "manual" ? { type, difficulty: rating } : {});
        };
        setup.addEventListener("input", sync);
        setup.addEventListener("change", sync);
      }
      const settings = root.querySelector("[data-node-map-settings]");
      settings?.addEventListener("input", () => {
        const { name, difficulty } = read(settings);
        Object.assign(this.editor.map, { name, difficulty: difficulty === "" ? NaN : Number(difficulty) });
      });
      const form = root.querySelector("[data-node-form]");
      if (!form) return;
      const entry = this.selection.kind === "node" ? this.editor.map.nodes.find(node => node.id === this.selection.id)
        : this.editor.map.edges.find(edge => edge.id === this.selection.id);
      const update = () => {
        const data = read(form);
        if (data.protection && data.protection !== "none") entry.protection = data.protection;
        else delete entry.protection;
        if (data.flavor) entry.flavor = data.flavor;
        else delete entry.flavor;
        if (this.selection.kind === "node") {
          Object.assign(entry, { name: data.name, reward: data.reward });
          if (data.scout === "") delete entry.scout;
          else entry.scout = Number(data.scout);
          if (!data.check) delete entry.check;
          else entry.check = /^\d$/.test(data.check) ? Number(data.check) : data.check;
          root.querySelector("[data-node-inspection-title]").textContent = entry.name;
          root.querySelector("[data-map-node][aria-pressed='true'] .cp-node-name").textContent = entry.name;
        } else {
          Object.assign(entry, { from: data.from, to: data.to,
            rating: data.kind === "gate" ? data.rating === "" ? NaN : Number(data.rating ?? 1) : null });
          // Replacing the whole form on blur swallows the next click on the map.
          const gate = root.querySelector(".cp-node-link[aria-pressed='true']");
          if (gate && Number.isInteger(entry.rating)) {
            const badge = gate.querySelector("span");
            if (badge) badge.textContent = entry.rating;
            gate.title = gate.title.replace(/Гейт \d+$/, "Гейт " + entry.rating);
            gate.setAttribute("aria-label", gate.title);
          }
        }
      };
      form.addEventListener("input", update);
      form.addEventListener("change", event => {
        update();
        if (["kind", "from", "to"].includes(event.target.name)) void this.render();
      });
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      this.listener ??= Hooks.on(tapNodesChanged, () => {
        if (this.awaitingOffer && !game.user.isGM && this.owns() && service.player(this.actor)?.phase === "offered") {
          this.error = "";
          this.awaitingOffer = false;
        }
        if (this.rendered && (!this.working || this.rolling)) void this.render();
      });
      this.actorListener ??= Hooks.on("updateActor", actor => {
        if (!this.working && this.rendered && [this.actor?.id, this.record()?.actorId].includes(actor.id)) void this.render();
      });
      const heading = this.element.querySelector(".window-title");
      const participant = context.view && context.admitted ? context.admitted + " · " + context.admittedStatus : "";
      heading.textContent = ["TAP", context.board ? context.title : "Карта", context.board && context.chartStatus, participant]
        .filter(Boolean).join("  /  ");
      heading.title = heading.textContent;
      this.bindBoard();
      this.bindLayer();
      this.element.querySelector("[data-audience-all]")?.addEventListener("change", event => {
        for (const option of this.element.querySelectorAll("[data-audience]")) option.disabled = event.target.checked;
      });
      this.bindEditor();
      this.cursorListener ??= Hooks.on("cyberpunk.tapCursor", () => this.paintIntent());
      this.paintIntent();
      this.element.querySelector(".cp-node-scene")?.addEventListener("input", () => {
        this.saved = "";
        this.element.querySelector("[data-template-saved]")?.remove();
      }, { once: true });
      const root = this.element;
      root.querySelectorAll("form").forEach(form => form.addEventListener("submit", event => event.preventDefault()));
      root.querySelector("[data-node-advanced]")?.addEventListener("toggle", event => { this.advanced = event.target.open; });
    }

    async _onClose(options) {
      this.resize?.disconnect();
      this.keys?.abort();
      this.panel = this.contextPick = this.returnTo = null;
      if (!game.user.isGM) this.signalIntent(null);
      if (this.cursorListener !== undefined) Hooks.off("cyberpunk.tapCursor", this.cursorListener);
      this.cursorListener = undefined;
      if (this.listener !== undefined) Hooks.off(tapNodesChanged, this.listener);
      if (this.actorListener !== undefined) Hooks.off("updateActor", this.actorListener);
      this.listener = this.actorListener = undefined;
      this.newKey = "";
      await super._onClose(options);
    }

    async request(input) {
      this.panel = this.contextPick = this.returnTo = null;
      await this.run(() => service.request({ actorId: this.actor?.id, session: this.view()?.id, ...input }));
    }

    async run(operation) {
      if (this.working) return;
      this.working = true;
      this.error = "";
      this.element?.setAttribute("aria-busy", "true");
      try {
        await operation();
        if (this.panel === "menu") this.panel = null;
      }
      catch (error) { this.error = error.message; }
      finally {
        this.working = false;
        this.element?.removeAttribute("aria-busy");
        if (this.rendered) await this.render();
      }
    }
  }
  return TapNodeWindow;
}
