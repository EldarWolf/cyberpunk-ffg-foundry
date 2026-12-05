const domainName = /^[a-z][a-z0-9-]*$/;
const levels = Object.freeze({ error: 0, warn: 1, info: 2, debug: 3 });

export const coreId = "cyberpunk-ffg-core";

export function createSettings(settings) {
  function scope(moduleId, key) {
    return moduleId === "cm-core" && (key === "devMode" || key === "logLevel") ? coreId : moduleId;
  }
  return Object.freeze({
    register: (moduleId, key, data) => settings.register(scope(moduleId, key), key, data),
    get: (moduleId, key) => settings.get(scope(moduleId, key), key),
    set: (moduleId, key, value) => settings.set(scope(moduleId, key), key, value),
  });
}

export function registerSettings(settings) {
  settings.register(coreId, "devMode", {
    name: "CMCORE.Settings.DevMode.Name",
    hint: "CMCORE.Settings.DevMode.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });
  settings.register(coreId, "logLevel", {
    name: "CMCORE.Settings.LogLevel.Name",
    hint: "CMCORE.Settings.LogLevel.Hint",
    scope: "client",
    config: true,
    type: String,
    choices: Object.fromEntries(Object.keys(levels).map(name => [name, `CMCORE.Settings.LogLevel.Choices.${name}`])),
    default: "warn",
  });
}

export class Logger {
  #settings;
  #sink;

  constructor(settings, moduleId = coreId, sink = console) {
    this.#settings = settings;
    this.#sink = sink;
    this.moduleId = moduleId;
    this.prefix = moduleId === coreId ? "CM |" : `CM/${moduleId} |`;
  }

  scope(moduleId) {
    return new Logger(this.#settings, moduleId, this.#sink);
  }

  get level() {
    try {
      return this.#settings.get(coreId, "logLevel") ?? "warn";
    } catch {
      return "warn";
    }
  }

  shouldLog(level) {
    return Object.hasOwn(levels, level) && levels[level] <= (levels[this.level] ?? levels.warn);
  }

  resolveArgs(args) {
    return args.map(arg => typeof arg === "function" ? arg() : arg);
  }

  #log(level, args) {
    if (this.shouldLog(level)) this.#sink[level](this.prefix, ...this.resolveArgs(args));
  }

  error(...args) { this.#log("error", args); }
  warn(...args) { this.#log("warn", args); }
  info(...args) { this.#log("info", args); }
  debug(...args) { this.#log("debug", args); }
}

export function createEvents(hooks, logger, prefix = "cm") {
  function hookName(name) {
    if (typeof name !== "string" || !name.trim()) throw new TypeError("Укажи имя события Core.");
    return `${prefix}.${name}`;
  }
  return Object.freeze({
    hookName,
    emit(name, payload = {}) {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        logger.warn("Событие Core ожидает объект.", name);
        return;
      }
      hooks.callAll(hookName(name), payload);
    },
    on: (name, handler) => hooks.on(hookName(name), handler),
    once: (name, handler) => hooks.once(hookName(name), handler),
    off: (name, handler) => hooks.off(hookName(name), handler),
  });
}

export function publishCore(services, events) {
  const entries = new Map();
  const reserved = new Set([...Object.keys(services), "domains"]);
  const domains = Object.freeze({
    reserve(names) {
      for (const name of names) reserved.add(String(name));
    },
    register(name, api, { moduleId = name } = {}) {
      if (typeof name !== "string" || !domainName.test(name)) throw new TypeError("Некорректное имя домена Core.");
      if (reserved.has(name) || entries.has(name)) throw new Error(`Имя домена Core занято: ${name}`);
      if (!api || typeof api !== "object" || Array.isArray(api)) throw new TypeError("API домена должно быть объектом.");
      if (typeof moduleId !== "string" || !moduleId.trim()) throw new TypeError("Укажи ID модуля домена.");
      const published = Object.freeze(api);
      entries.set(name, { moduleId, api: published });
      events.emit("domainRegistered", { name, moduleId, api: published });
      return published;
    },
    has: name => entries.has(name),
    get: name => entries.get(name)?.api ?? null,
    list: () => [...entries.keys()].sort((a, b) => a.localeCompare(b))
      .map(name => Object.freeze({ name, moduleId: entries.get(name).moduleId })),
  });
  return new Proxy(Object.freeze({ ...services, domains }), {
    get: (target, key, receiver) => Reflect.has(target, key)
      ? Reflect.get(target, key, receiver)
      : entries.get(key)?.api,
    has: (target, key) => Reflect.has(target, key) || entries.has(key),
  });
}
