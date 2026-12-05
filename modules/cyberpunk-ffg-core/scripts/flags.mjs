import { coreId } from "./contracts.mjs";

const missing = Symbol("missing flag");
const forbidden = new Set(["__proto__", "prototype", "constructor"]);

function segments(domain, path = "") {
  const parts = [domain, ...(path ? String(path).split(".") : [])];
  if (parts.some(part => typeof part !== "string" || !part || /[\s.]|^\d+$/.test(part) || forbidden.has(part))) {
    throw new TypeError("Некорректный путь флага Core.");
  }
  return parts;
}

function apply(document, update) {
  if (!document?.flags || typeof document.update !== "function") throw new TypeError("Требуется документ Foundry.");
  return document.update(update);
}

export function createFlags(scope = "cm-core") {
  const root = `flags.${scope}`;
  const api = {
    FLAG_SCOPE: scope,
    get(document, domain, path = "", fallback = null) {
      const parts = segments(domain, path);
      let value = document?.flags?.[scope];
      for (const part of parts) {
        if (!value || !Object.hasOwn(value, part)) return fallback;
        value = value[part];
      }
      return value === undefined ? fallback : structuredClone(value);
    },
    set(document, domain, path, value) {
      return apply(document, { [`${root}.${segments(domain, path).join(".")}`]: structuredClone(value) });
    },
    unset(document, domain, path = "") {
      const parts = segments(domain, path);
      const key = parts.pop();
      const ForcedDeletion = globalThis.foundry?.data?.operators?.ForcedDeletion;
      if (ForcedDeletion) return apply(document, { [[root, ...parts, key].join(".")]: new ForcedDeletion() });
      return apply(document, { [[root, ...parts, `-=${key}`].join(".")]: null });
    },
    merge(document, domain, path, patch) {
      if (!patch || Object.getPrototypeOf(patch) !== Object.prototype) throw new TypeError("Требуется объект изменений.");
      const value = foundry.utils.mergeObject(api.get(document, domain, path, {}) ?? {}, structuredClone(patch), { inplace: false });
      return api.set(document, domain, path, value);
    },
    async ensure(document, domain, path, value) {
      const current = api.get(document, domain, path, missing);
      if (current !== missing) return current;
      await api.set(document, domain, path, value);
      return structuredClone(value);
    },
    async setMany(document, entries) {
      if (!Array.isArray(entries)) throw new TypeError("Требуется массив флагов.");
      if (entries.length === 0) return null;
      const update = Object.fromEntries(entries.map(({ domain, path, value }) =>
        [`${root}.${segments(domain, path).join(".")}`, structuredClone(value)]));
      return apply(document, update);
    },
  };
  return Object.freeze(api);
}

export const coreFlags = createFlags(coreId);
