export const tapNodeTypes = {
  public: "Публичная", local: "Местная", corporate: "Корпоративная",
  military: "Военная", government: "Правительственная",
};

const namePattern = /^[a-z][a-z0-9-]{0,23}$/;
const validId = value => typeof value === "string" && namePattern.test(value);
const text = (value, limit, required = false) => typeof value === "string" && value.length <= limit
  && (!required || Boolean(value.trim()));
const validDifficulty = value => Number.isInteger(value) && value >= 0 && value <= 5;

// Hacking, Network Statistics. The GM can still set an independent scenario rating.
export const defenseRatings = { public: 1, local: 2, corporate: 3, government: 4, military: 5 };
export const protectionTypes = {
  none: "Без метки", password: "Пароль", authorization: "Авторизация", firewall: "Файервол", physical: "ICE · физический урон", mental: "ICE · ментальный урон",
};
export const protectionText = entry => [entry.protection && entry.protection !== "none" && protectionTypes[entry.protection],
  entry.flavor].filter(Boolean).join(" · ");

function validateFlavor(entry) {
  if ((entry.protection !== undefined && !Object.hasOwn(protectionTypes, entry.protection))
    || (entry.flavor !== undefined && !text(entry.flavor, 320))) throw Error("Проверь метку и описание защиты.");
}
export function nodeDifficulty(map, node) {
  if (node.check === "inherit") return map.difficulty;
  return validDifficulty(node.check) ? node.check : null;
}

export function neighbors(map, node) {
  return map.edges.filter(edge => edge.from === node || edge.to === node)
    .map(edge => ({ edge, to: edge.from === node ? edge.to : edge.from }));
}

export function validateNodeMap(map) {
  if (!map || !Object.hasOwn(tapNodeTypes, map.type) || !validDifficulty(map.difficulty)
    || !text(map.name, 100, true) || !text(map.seed, 60)) throw Error("Проверь название, тип, сложность и seed карты.");
  if (!Array.isArray(map.nodes) || map.nodes.length < 3 || map.nodes.length > 9) throw Error("Нужно от 3 до 9 узлов.");
  const ids = new Set();
  for (const node of map.nodes) {
    if (!validId(node.id) || ids.has(node.id) || !text(node.name, 100, true) || !text(node.reward, 240)) {
      throw Error("У каждого узла нужен уникальный латинский ID, название и корректная награда.");
    }
    if (node.check !== undefined && !["command", "inherit"].includes(node.check) && !validDifficulty(node.check)) {
      throw Error("Выбери действие узла и сложность от 0 до 5.");
    }
    if (node.scout !== undefined && !validDifficulty(node.scout)) throw Error("Сложность разведки от 0 до 5.");
    if (node.point !== undefined && (!node.point || !Number.isFinite(node.point.x) || !Number.isFinite(node.point.y)
      || node.point.x < 9 || node.point.x > 91 || node.point.y < 17 || node.point.y > 83)) {
      throw Error("Позиция узла за пределами карты.");
    }
    validateFlavor(node);
    ids.add(node.id);
  }
  if (new Set([map.start, map.sysop, map.exit]).size !== 3 || ![map.start, map.sysop, map.exit].every(id => ids.has(id))) {
    throw Error("Назначь три разных узла для входа игрока, старта сисопа и выхода.");
  }
  const pairs = new Set(), edgeIds = new Set();
  if (!Array.isArray(map.edges) || map.edges.length > 18) throw Error("Допустимо не больше 18 связей.");
  for (const edge of map.edges) {
    validateFlavor(edge);
    const pair = [edge.from, edge.to].sort().join("/");
    if (!validId(edge.id) || edgeIds.has(edge.id) || edge.from === edge.to || !ids.has(edge.from)
      || !ids.has(edge.to) || pairs.has(pair) || (edge.rating !== null && !validDifficulty(edge.rating))) {
      throw Error("Проверь ID, концы связей, дубли и сложность гейта от 0 до 5.");
    }
    pairs.add(pair);
    edgeIds.add(edge.id);
  }
  const reached = new Set([map.start]);
  for (const id of reached) for (const { to } of neighbors(map, id)) reached.add(to);
  if (reached.size !== ids.size) throw Error("От входа должны быть достижимы выход и все узлы.");
  return map;
}

export function parseNodeMap(data) {
  const lines = input => input.trim().split(/\r?\n/).filter(line => line.trim()).map(line => line.split("|").map(part => part.trim()));
  const flavor = (protection, note) => ({ ...(protection && { protection }), ...(note && { flavor: decodeURIComponent(note) }) });
  const nodes = lines(data.nodes).map(([id, name, reward = "", check, protection, note, x, y, scout, ...extra]) => {
    if (extra.length) throw Error("Укажи ID, название, награду и при необходимости проверку узла.");
    return { id, name, reward, ...flavor(protection, note), ...(x || y ? { point: { x: Number(x), y: Number(y) } } : {}),
      ...(scout ? { scout: Number(scout) } : {}), ...(check ? { check: /^\d$/.test(check) ? Number(check) : check } : {}) };
  });
  const edges = lines(data.edges).map(([id, from, to, rating = "", protection, note, ...extra]) => {
    if (extra.length) throw Error("Строка связи должна содержать ID, два конца и сложность гейта либо пустое поле.");
    return { id, from, to, ...flavor(protection, note), rating: rating === "" ? null : /^\d$/.test(rating) ? Number(rating) : NaN };
  });
  return validateNodeMap({
    name: data.name.trim(), type: data.type, difficulty: data.difficulty === "" ? NaN : Number(data.difficulty),
    seed: data.seed.trim(), start: data.start.trim(), sysop: data.sysop.trim(), exit: data.exit.trim(), nodes, edges,
  });
}

export function mapDraft(map) {
  const flavor = entry => [entry.protection ?? "", encodeURIComponent(entry.flavor ?? "")];
  return {
    ...map, size: map.nodes.length, nodes: map.nodes.map(node =>
      [node.id, node.name, node.reward, node.check ?? "", ...flavor(node), node.point?.x ?? "", node.point?.y ?? "", node.scout ?? ""].join(" | ")).join("\n"),
    edges: map.edges.map(edge => [edge.id, edge.from, edge.to, edge.rating ?? "", ...flavor(edge)].join(" | ")).join("\n"),
  };
}

export function manualNodeMap() {
  return validateNodeMap({
    name: "Охраняемый комплекс", seed: "", type: "local", difficulty: 2, start: "entry", sysop: "guard", exit: "exit",
    nodes: [
      { id: "entry", name: "Вход", reward: "" },
      { id: "cctv", name: "CCTV", reward: "Получен доступ к записям CCTV." },
      { id: "guard", name: "Шлюз охраны", reward: "Шлюз охраны доступен в игровой сцене." },
      { id: "lift", name: "Лифт", reward: "Получен код вызова лифта." },
      { id: "research", name: "Исследовательские документы", reward: "Получен отчёт лаборатории." },
      { id: "secret", name: "Секретные документы", reward: "Получен секретный архив." },
      { id: "exit", name: "Выход", reward: "" },
    ],
    edges: [
      ["access", "entry", "cctv", null], ["security", "cctv", "guard", 2], ["lift-link", "guard", "lift", null],
      ["lab", "lift", "research", null], ["vault", "research", "secret", 3], ["escape", "lift", "exit", null],
    ].map(([id, from, to, rating]) => ({ id, from, to, rating })),
  });
}

export function generateNodeMap({ type, difficulty, size, seed }) {
  if (!Object.hasOwn(tapNodeTypes, type) || !validDifficulty(difficulty) || !Number.isInteger(size) || size < 3 || size > 9
    || !text(seed, 60, true)) throw Error("Выбери тип, сложность, размер и непустой seed.");
  let state = 2166136261;
  for (const ch of seed) state = Math.imul(state ^ ch.codePointAt(0), 16777619) >>> 0;
  const next = range => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 16) % range;
  };
  const base = manualNodeMap();
  const themes = {
    public: "Терминал общего доступа", local: "Станция района", corporate: "Корпоративный архив",
    military: "Военный диспетчерский узел", government: "Правительственный реестр",
  };
  base.name = themes[type];
  base.type = type;
  base.seed = seed;
  base.difficulty = difficulty;
  // Only ungated objectives get an independent subsystem check by default.
  for (const node of base.nodes) if (["cctv", "lift"].includes(node.id)) node.check = "inherit";
  base.nodes[0].name = type === "corporate" ? "Вход корпорации" : "Вход";
  base.nodes.find(node => node.id === "research").reward = [
    "Получена опись исследований.", "Получен протокол испытаний.", "Получен журнал лаборатории.",
  ][next(3)];
  base.edges.find(edge => edge.id === "security").rating = difficulty;
  base.edges.find(edge => edge.id === "vault").rating = Math.min(5, difficulty + next(2));
  if (size < 7) {
    const route = ["entry", ...["cctv", "lift", "research"].slice(0, size - 3), "guard", "exit"];
    base.nodes = route.map(id => base.nodes.find(n => n.id === id));
    base.edges = route.slice(1).map((id, i) => ({ id: "link-" + i, from: route[i], to: id,
      rating: id === "guard" ? difficulty : null }));
  }
  for (const [index, id, name] of [[7, "relay", "Ретранслятор"], [8, "backup", "Резервная копия"]]) {
    if (size <= index) continue;
    base.nodes.push({ id, name, reward: "" });
    base.edges.push({ id: `branch-${id}`, from: next(2) ? "cctv" : "lift", to: id, rating: null });
  }
  return validateNodeMap(base);
}
