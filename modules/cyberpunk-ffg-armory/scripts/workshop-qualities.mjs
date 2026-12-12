import { qualityCatalog, qualityList } from "./qualities.mjs";

const labels = {
  accurate: "Точность", "auto-fire": "Автоматический огонь", "big-mag": "Большой магазин", "small-mag": "Малый магазин",
  blast: "Взрыв", breach: "Пробой", burn: "Горение",
  concussive: "Контузия", cumbersome: "Громоздкость", defensive: "Защита в ближнем бою", deflection: "Отражение",
  disorient: "Дезориентация", ensnare: "Опутывание", guided: "Наведение", inaccurate: "Неточность",
  inferior: "Низкое качество", ion: "Ионное", knockdown: "Сбивание с ног", "limited-ammo": "Ограниченный боезапас",
  linked: "Спаренное", pierce: "Бронебойность", prepare: "Подготовка", reinforced: "Усиленное",
  "slow-firing": "Медленная стрельба", stun: "Оглушение", "stun-setting": "Режим оглушения",
  sunder: "Разрушение", superior: "Высокое качество", unwieldy: "Неудобное", vicious: "Жестокое",
};
const armourEffects = new Set(["superior", "inferior"]);
const weaponHints = {
  "big-mag": "ГМ может исчерпать заряд по Отчаянию.",
  "small-mag": "Для исчерпания заряда достаточно двух Угроз или Отчаяния.",
  "limited-ammo": "Ограничивает число атак между перезарядками при поштучном учёте.",
  accurate: "Добавляет кубики усиления к атаке.", inaccurate: "Добавляет кубики помехи к атаке.",
  defensive: "Даёт защиту от ближних атак, когда оружие готово.",
  deflection: "Даёт защиту от дальних атак, когда оружие готово.",
  superior: "Даёт бонус к урону и преимущество.", inferior: "Снижает урон и добавляет угрозу.",
};
const armourHints = {
  superior: "Повышает поглощение и снижает нагрузку.", inferior: "Снижает защиту и увеличивает нагрузку.",
};
const catalog = new Map(qualityCatalog.map(entry => [entry.id, entry]));
const rankMin = 1;
const rankMax = Number.MAX_SAFE_INTEGER;

export function workshopQualityOptions(scope, native = []) {
  // The installed FFG system has typed Item modifiers, and Armory projects these two armour qualities itself.
  if (scope !== "armour") return qualityCatalog;
  const typed = new Set();
  for (const item of native) {
    if (item.type !== "itemmodifier") continue;
    const type = item.system?.type;
    if (![scope, "all"].includes(type)) continue;
    const [entry] = qualityList([item.name]);
    if (entry) typed.add(entry.id);
  }
  return qualityCatalog.filter(entry => armourEffects.has(entry.id) || typed.has(entry.id));
}

export function workshopQualityEntries(values) {
  return qualityList(Array.isArray(values) ? values : String(values ?? "").split(","));
}

export function addWorkshopQuality(values, option) {
  if (values.some(entry => entry.id === option.id)) return values;
  return [...values, ...qualityList([{ id: option.id, name: option.name }])];
}

export function workshopQualityRank(value) {
  const rank = Number(value);
  return Number.isSafeInteger(rank) && rank >= rankMin ? rank : null;
}

function node(doc, name, className, value) {
  const element = doc.createElement(name);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}

function control(doc, text, label) {
  const button = node(doc, "button", "cp-quality-control", text);
  button.type = "button";
  button.dataset.keyboardFocus = "true";
  button.setAttribute("aria-label", label);
  return button;
}

function normalizeSearch(value) {
  return value.normalize("NFKC").toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

export function filterWorkshopQualityOptions(options, value) {
  const query = normalizeSearch(value);
  if (!query) return options;
  const results = [[], [], []];
  for (const option of options) {
    const terms = [option.label ?? option.name, option.name, option.id].map(normalizeSearch);
    if (terms.includes(query)) results[0].push(option);
    else if (terms.some(term => term.startsWith(query))) results[1].push(option);
    else if (terms.some(term => term.includes(query))) results[2].push(option);
  }
  return results.flat();
}

function bindQualityField(root, field, native, update, signal) {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const chips = root.querySelector("[data-cp-quality-chips]");
  const trigger = root.querySelector("[data-cp-quality-add]");
  const picker = root.querySelector("[popover]");
  const search = picker.querySelector("input");
  const list = picker.querySelector('[role="listbox"]');
  const empty = picker.querySelector("[data-cp-quality-empty]");
  const options = workshopQualityOptions(field.quality.scope, native).map(entry => ({
    ...entry, label: labels[entry.id] ?? entry.name,
  })).sort((a, b) => a.label.localeCompare(b.label, "ru"));
  const removal = field.quality.operation === "remove";
  const chipNodes = new Map();
  let selected = workshopQualityEntries(field.quality.values);
  let filtered = [];
  let optionIndex = -1;
  let positionPending = false;

  function commit(next) {
    selected = next;
    update(field.key, selected);
  }

  function buildRank(chip, entry, label) {
    const group = node(doc, "span", "cp-quality-rank-group");
    const input = node(doc, "input", "cp-quality-rank");
    const error = node(doc, "small", "cp-quality-rank-error", "Ранг должен быть целым положительным числом.");
    error.id = `${list.id}-rank-${encodeURIComponent(entry.id)}`;
    error.hidden = true;
    input.type = "number";
    input.required = true;
    input.min = String(rankMin);
    input.max = String(rankMax);
    input.step = "1";
    input.value = String(entry.rating);
    input.dataset.cpQualityRank = "";
    input.setAttribute("aria-label", `Ранг: ${label}`);
    const lower = control(doc, "−", `Уменьшить ранг: ${label}`);
    const higher = control(doc, "+", `Увеличить ранг: ${label}`);
    const sync = rank => {
      lower.disabled = rank <= rankMin;
      higher.disabled = rank >= rankMax;
    };
    const change = () => {
      const rank = workshopQualityRank(input.value);
      error.hidden = rank !== null;
      if (rank === null) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", error.id);
        return;
      }
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
      sync(rank);
      const current = selected.find(value => value.id === entry.id);
      if (current.rating !== rank) commit(selected.map(value => value === current ? { ...value, rating: rank } : value));
    };
    const step = delta => {
      const previous = selected.find(value => value.id === entry.id).rating;
      input.value = String(Math.max(rankMin, Math.min(rankMax, previous + delta)));
      change();
    };
    lower.addEventListener("click", () => step(-1));
    higher.addEventListener("click", () => step(1));
    input.addEventListener("input", change);
    input.addEventListener("keydown", event => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      step(event.key === "ArrowUp" ? 1 : -1);
    });
    sync(entry.rating);
    group.append(lower, input, higher);
    chip.append(group, error);
  }

  function drawChips() {
    const previous = new Map(chipNodes);
    chipNodes.clear();
    chips.replaceChildren();
    for (const entry of selected) {
      const reusable = previous.get(entry.id);
      if (reusable) {
        chips.append(reusable);
        chipNodes.set(entry.id, reusable);
        continue;
      }
      const known = catalog.get(entry.id);
      const label = labels[entry.id] ?? entry.name;
      const chip = node(doc, "li", "cp-quality-chip");
      chip.dataset.cpQualityId = entry.id;
      chip.tabIndex = -1;
      chip.setAttribute("aria-label", label);
      chip.title = known ? `${entry.name} · ${entry.id}` : `Сохранённое качество · ${entry.id}`;
      chip.append(node(doc, "span", "cp-quality-chip-name", label));
      if (!removal && (known?.rated ?? entry.rating != null)) buildRank(chip, entry, label);
      const remove = control(doc, "×", `Удалить: ${label}`);
      remove.addEventListener("click", () => {
        const index = selected.findIndex(value => value.id === entry.id);
        commit(selected.filter(value => value.id !== entry.id));
        drawChips();
        (chipNodes.get(selected[index]?.id ?? selected.at(-1)?.id) ?? trigger).focus();
      });
      chip.append(remove);
      chips.append(chip);
      chipNodes.set(entry.id, chip);
    }
  }

  function highlight(index, scroll = false) {
    optionIndex = index;
    for (const [i, option] of Array.from(list.children).entries()) option.setAttribute("aria-selected", String(i === index));
    const active = list.children[index];
    if (active) search.setAttribute("aria-activedescendant", active.id);
    else search.removeAttribute("aria-activedescendant");
    if (scroll) active?.scrollIntoView({ block: "nearest" });
  }

  function drawOptions() {
    filtered = filterWorkshopQualityOptions(options, search.value);
    list.replaceChildren();
    for (const [index, option] of filtered.entries()) {
      const existing = selected.some(entry => entry.id === option.id);
      const row = node(doc, "li", "cp-quality-option");
      row.id = `${list.id}-${index}`;
      row.dataset.cpQualityOption = String(index);
      row.setAttribute("role", "option");
      row.append(node(doc, "strong", null, option.label));
      const details = [option.name, option.rated ? "Ранговое" : "Без ранга", option.activation === "active" ? "Активное" : "Пассивное"];
      if (existing) details.push("Уже в списке");
      row.append(node(doc, "small", null, details.join(" · ")));
      const hint = (field.quality.scope === "armour" ? armourHints : weaponHints)[option.id];
      if (hint && !removal) row.append(node(doc, "small", null, hint));
      list.append(row);
    }
    empty.hidden = filtered.length > 0;
    highlight(filtered.length ? 0 : -1);
  }

  function position() {
    if (!picker.matches(":popover-open")) return;
    const margin = 8;
    const { clientWidth, clientHeight } = doc.documentElement;
    const anchor = trigger.getBoundingClientRect();
    const width = Math.min(350, clientWidth - 2 * margin);
    const below = clientHeight - anchor.bottom - 2 * margin;
    const above = anchor.top - 2 * margin;
    const preferBelow = below >= 260 || below >= above;
    picker.style.width = `${width}px`;
    picker.style.maxHeight = `${Math.max(0, preferBelow ? below : above)}px`;
    picker.style.left = `${Math.max(margin, Math.min(anchor.left, clientWidth - margin - width))}px`;
    picker.style.top = `${preferBelow ? anchor.bottom + margin : Math.max(margin, anchor.top - margin - picker.offsetHeight)}px`;
  }

  function schedulePosition() {
    if (positionPending || !picker.matches(":popover-open")) return;
    positionPending = true;
    view.requestAnimationFrame(() => { positionPending = false; position(); });
  }

  function choose(index) {
    const option = filtered[index];
    if (!option) return;
    const next = addWorkshopQuality(selected, option);
    if (next !== selected) {
      commit(next);
      drawChips();
    }
    picker.hidePopover();
    chipNodes.get(option.id)?.focus();
  }

  trigger.addEventListener("click", event => {
    event.preventDefault();
    if (picker.matches(":popover-open")) return picker.hidePopover();
    search.value = "";
    drawOptions();
    picker.showPopover({ source: trigger });
    position();
    search.focus({ preventScroll: true });
  });
  picker.addEventListener("toggle", () => {
    const open = picker.matches(":popover-open");
    trigger.setAttribute("aria-expanded", String(open));
    search.setAttribute("aria-expanded", String(open));
  });
  search.addEventListener("input", () => { drawOptions(); position(); });
  search.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      picker.hidePopover();
      trigger.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(optionIndex);
    } else if (filtered.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const next = optionIndex + (event.key === "ArrowDown" ? 1 : -1);
      highlight((next + filtered.length) % filtered.length, true);
    }
  });
  list.addEventListener("click", event => {
    const option = event.target.closest("[data-cp-quality-option]");
    if (option) choose(Number(option.dataset.cpQualityOption));
  });
  view.addEventListener("resize", schedulePosition, { signal });
  doc.addEventListener("scroll", schedulePosition, { capture: true, signal });
  drawChips();
}

export function bindWorkshopQualities(form, fields, native, update) {
  const definitions = new Map(fields.filter(field => field.quality).map(field => [field.key, field]));
  const lifecycle = new AbortController();
  for (const root of form.querySelectorAll("[data-cp-quality-field]")) {
    const field = definitions.get(root.dataset.cpQualityField);
    if (field) bindQualityField(root, field, native, update, lifecycle.signal);
  }
  return () => lifecycle.abort();
}
