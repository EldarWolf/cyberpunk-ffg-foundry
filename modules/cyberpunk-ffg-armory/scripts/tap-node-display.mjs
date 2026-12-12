import { protectionTypes } from "./tap-node-map.mjs";

const status = {
  current: "Текущий узел", reachable: "Доступен", gate: "Закрытый гейт",
  distant: "Вне перехода", hidden: "Скрыт от игрока",
};

// A staggered backbone leaves space for the gate badges and compact branches.
// The layout only receives nodes in this user's projection.
function nodeCell(positions, neighbors) {
  const base = neighbors[0] ?? { col: 0, row: 1 };
  const cells = Array.from({ length: 15 }, (_, i) => ({ col: i % 5, row: Math.floor(i / 5) }));
  const occupied = cell => [...positions.values()].some(p => p.col === cell.col && p.row === cell.row);
  const preferred = { col: base.col + 1, row: base.row === 1 ? 0 : 1 };
  if (base.col < 4 && !occupied(preferred)) return preferred;
  // On the far edge, bend the route back instead of putting a lock over a two-line caption.
  if (base.col === 4 && base.row === 1 && !occupied({ col: 3, row: 2 })) return { col: 3, row: 2 };
  const cost = p => Math.hypot(p.col - base.col, p.row - base.row)
    + (p.col < base.col ? .4 : 0) + (p.row < base.row ? .2 : 0);
  return cells.filter(p => !occupied(p)).sort((a, b) => cost(a) - cost(b))[0];
}

const drawings = {
  "entry": "M3 5H21V17H3Z M9 21H15 M7 9L10 11L7 13 M13 13H17",
  "cctv": "M3 7H14V17H3Z M14 10L21 6V18L14 14Z M6 10H8",
  "guard": "M12 2L21 6V11Q21 17 12 22Q3 17 3 11V6Z M9 12L11 14L16 9",
  "lift": "M4 3H20V21H4Z M8 10L12 6L16 10 M8 14L12 18L16 14",
  "research": "M5 3H14L19 8V21H5Z M14 3V9H19 M9 13H15 M9 17H13",
  "secret": "M3 6H10L12 8H21V20H3Z M9 14H15 M12 11V17",
  "exit": "M11 4H4V20H11 M9 12H21 M16 7L21 12L16 17",
  "mystery": "M7 8A5 5 0 1 1 14 12L12 13V15 M12 19V20",
  "other": "M12 2L21 7V17L12 22L3 17V7Z M3 7L12 12L21 7 M12 12V22",
  "lock": "M5 10H19V21H5Z M8 10V7A4 4 0 0 1 16 7V10 M12 14V17",
  "open": "M5 10H19V21H5Z M8 10V7A4 4 0 0 1 16 7 M12 14V17",
  "pass": "M3 12H21 M8 7L3 12L8 17 M16 7L21 12L16 17"
};
export function chartGlyph(id) {
  return Object.hasOwn(drawings, id) ? drawings[id] : drawings.other;
}

// Inspection and intent stay distinct. In particular a right click does not arm a move.
export function chartStrip(data, role, playable, intent) {
  const move = data.actions.find(a => a.action === "nodeMove");
  const ready = playable && role === "player" && move && intent === move.to;
  const gate = data.gate;
  const tag = text => Object.values(protectionTypes).find(type => text === type || text?.startsWith(type + " · "));
  const info = [
    gate && (gate.open ? "Гейт открыт" : "Гейт закрыт") + (gate.masked ? "" : " · " + gate.rating),
    tag(gate?.flavor),
    data.objectiveText,
    !data.detailEdge && tag(data.flavor),
  ].filter(Boolean);
  return {
    move: ready ? move : null,
    action: !playable ? null : ready ? "Перейти" : "Бросок",
    route: role === "player" && data.edges.find(e => e.adjacent && [e.from, e.to].includes(intent))?.id,
    note: [gate?.flavor, !data.detailEdge && data.flavor].filter(Boolean).join(" · "),
    description: info.join(" · ") || (ready ? "Открытый проход" : data.reason || data.subtitle || "Связь"),
    blocked: Boolean(gate && !gate.open),
    menuActions: data.actions.filter(a => a.action !== "nodeMove" || role === "sysop"),
  };
}

export function layoutNodeBoard(nodes, edges, start, previous = new Map()) {
  const ids = new Set(nodes.map(node => node.id));
  const positions = new Map([...previous].filter(([id]) => ids.has(id)));
  if (!positions.size && ids.size) positions.set(ids.has(start) ? start : nodes[0].id, { col: 0, row: 1 });
  const adjacency = id => edges.filter(edge => edge.from === id || edge.to === id)
    .map(edge => edge.from === id ? edge.to : edge.from);
  const pending = nodes.filter(node => !positions.has(node.id));
  while (pending.length) {
    const adjacent = pending.findIndex(node => adjacency(node.id).some(id => positions.has(id)));
    const [node] = pending.splice(Math.max(0, adjacent), 1);
    positions.set(node.id, nodeCell(positions, adjacency(node.id).map(id => positions.get(id)).filter(Boolean)));
  }
  const point = cell => ({ x: 10 + 20 * cell.col, y: 22 + 29 * cell.row });
  return { positions, points: new Map([...positions].map(([id, cell]) => [id, nodes.find(n => n.id === id)?.point ?? point(cell)])) };
}

// Work only with projected points, in the minimum plane (740 × 425 CSS px).
// Keep the midpoint unless a marker or another edge button would swallow the click.
export function linkButtons(points, edges) {
  const result = new Map();
  const gap = (p, q, w, h) => Math.max(Math.abs(p.x - q.x) * 7.4 / w, Math.abs(p.y - q.y) * 4.25 / h);
  for (const edge of edges) {
    const a = points.get(edge.from), b = points.get(edge.to);
    const halfWidth = edge.rating != null || edge.open === false ? 26 : 14;
    let winner, best = -1;
    for (const t of [.5, .45, .55, .4, .6, .35, .65, .3, .7, .25, .75, .2, .8, .15, .85]) {
      const p = t === .5 ? {x: (a.x+b.x)/2, y: (a.y+b.y)/2}
        : {x: a.x + (b.x-a.x)*t, y: a.y + (b.y-a.y)*t};
      const clear = Math.min(...Array.from(points.values(), q => gap(p, q, 38 + halfWidth, 56)),
        ...Array.from(result.values(), q => gap(p, q, 29 + halfWidth, 32)));
      if (clear > best) { best = clear; winner = p; }
      if (clear >= 1) break;
    }
    result.set(edge.id, winner);
  }
  return result;
}

export function dragPoint(start, dx, dy, width, height) {
  const scale = (n, min, max) => Math.round(100 * Math.max(min, Math.min(max, n))) / 100;
  return { x: scale(start.x + dx * 100 / width, 9, 91), y: scale(start.y + dy * 100 / height, 17, 83) };
}

// Freeze the draft geometry only. Moving a marker cannot change an edge, the gate state or a pawn.
export function positionDraft(map, points, id, point) {
  return { ...map, nodes: map.nodes.map(n => ({ ...n, point: n.id === id ? point : points.get(n.id) })) };
}

export function inspectTapBoard(view, role, selection, { block }) {
  const current = view.positions[role];
  const incident = view.edges.filter(edge => edge.from === current || edge.to === current);
  const currentLinks = new Map(incident.map(edge => {
    const to = edge.from === current ? edge.to : edge.from;
    return [to, { ...edge, to }];
  }));
  const names = new Map(view.nodes.map(node => [node.id, node.name]));
  const name = id => names.get(id) ?? "";
  const selectedNode = selection?.kind === "node" && view.nodes.find(node => node.id === selection.id);
  const edge = selection?.kind === "edge" ? view.edges.find(edge => edge.id === selection.id) : undefined;
  const link = selectedNode ? currentLinks.get(selectedNode.id) : edge && [...currentLinks.values()].find(row => row.id === edge.id);
  const atCurrent = selectedNode?.id === current;
  const barrier = row => row.open ? "Открыто" : row.masked ? "Гейт закрыт" : "Гейт " + row.rating;
  const result = {
    nodes: view.nodes.map(node => {
      const neighbor = currentLinks.get(node.id);
      const available = !block && neighbor && (role === "sysop" || neighbor.open);
      const code = node.id === current ? "current" : neighbor ? neighbor.open ? "reachable" : "gate" : "distant";
      const location = code === "reachable" && !available ? "Соседний узел" : status[code];
      const label = [node.name, node.player ? "Игрок" : "", node.sysop ? "Сисоп" : "",
        node.masked ? "Неизвестный узел" : !node.known ? status.hidden : node.visited ? "Посещён" : "Разведан", location].filter(Boolean).join(" · ");
      return { ...node, code, available, label, selected: selectedNode?.id === node.id,
        shortStatus: !node.known ? status.hidden : node.visited ? "Посещён" : "Разведан" };
    }),
    edges: view.edges.map(row => ({ ...row, selected: edge?.id === row.id,
      adjacent: incident.some(near => near.id === row.id),
      label: `${name(row.from)} ↔ ${name(row.to)} · ${barrier(row)}` })),
    label: selectedNode?.name ?? (edge ? `${name(edge.from)} ↔ ${name(edge.to)}` : "Узел не выбран"),
    subtitle: selectedNode?.masked ? "Неизвестный узел" : edge?.masked ? barrier(edge) : selectedNode ? (selectedNode.known ? selectedNode.visited ? "Посещён" : "Разведан" : status.hidden)
      : edge && (edge.rating === null ? "Открытый проход" : (edge.open ? "Гейт открыт" : "Гейт закрыт") + " · сложность " + edge.rating),
    detailNode: selectedNode, detailEdge: edge,
    objectiveText: Number.isInteger(selectedNode?.difficulty) ? "Сложность узла · " + selectedNode.difficulty : "",
    flavor: selectedNode?.flavor || edge?.flavor,
    gate: (edge ?? link)?.rating != null || (edge ?? link)?.open === false ? (edge ?? link) : null,
    reward: selectedNode?.reward, completed: selectedNode?.completed,
    details: (selectedNode ? view.edges.filter(row => row.from === selectedNode.id || row.to === selectedNode.id)
      : []).map(row => ({ id: row.id, name: name(row.from === selectedNode.id ? row.to : row.from),
      status: barrier(row) })),
    actions: [],
    reason: block,
  };
  if (block) return result;
  if (role === "sysop" && result.gate) {
    result.actions.push({ action: "nodeGate", target: result.gate.id, kind: result.gate.open ? "close" : "open",
      label: result.gate.open ? "Закрыть гейт" : "Открыть гейт", primary: true });
  }
  if (role === "sysop" && result.reward && !result.completed && selectedNode.visited) {
    result.actions.push({ action: "nodeReveal", target: selectedNode.id, label: "Показать результат игроку" });
  }
  if (link && (role === "sysop" || link.open)) {
    result.actions.push({ action: "nodeMove", to: link.to, primary: role === "player",
      label: role === "player" ? "Перейти" : "Переместить сисопа", cost: name(link.to) });
  } else if (role === "player" && !atCurrent) {
    result.reason = link ? "Гейт закрыт. Решение об открытии за ГМом." : "Выбери соседний узел.";
  }
  return result;
}

export function nextMapId(entries, prefix) {
  const existing = new Set(entries.map(entry => entry.id));
  let number = 1;
  while (existing.has(`${prefix}-${number}`)) number++;
  return `${prefix}-${number}`;
}
