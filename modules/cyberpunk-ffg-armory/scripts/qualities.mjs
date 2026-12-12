const aliases = { auto: "auto-fire", autofire: "auto-fire", "linked-fire": "linked", "stun-setting": "stun-setting" };
const active = new Set(["auto-fire", "blast", "burn", "concussive", "disorient", "ensnare", "guided", "knockdown",
  "linked", "stun", "sunder", "stun-setting"]);
const rated = new Set(["accurate", "blast", "breach", "burn", "concussive", "cumbersome", "defensive", "deflection",
  "disorient", "ensnare", "guided", "inaccurate", "limited-ammo", "linked", "pierce", "prepare", "slow-firing",
  "stun", "vicious"]);
const known = [...new Set([...active, ...rated, "big-mag", "small-mag", "inferior", "superior", "ion", "reinforced", "unwieldy"])].sort();
export const qualityCatalog = Object.freeze(known.map(id => Object.freeze({
  id, name: id.split("-").map(word => word[0].toUpperCase() + word.slice(1)).join("-"), rated: rated.has(id),
  activation: active.has(id) ? "active" : "passive",
})));
const entries = new Map(qualityCatalog.map(entry => [entry.id, entry]));

function qualityId(value) {
  const key = String(value ?? "").normalize("NFKC").toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  return Object.hasOwn(aliases, key) ? aliases[key] : key;
}

export function qualityList(value) {
  if (!Array.isArray(value)) return [];
  const output = new Map();
  for (const raw of value) {
    const [, label, suffix] = typeof raw === "string" ? raw.match(/^(.*?)(?:\s+(\d+))?$/) ?? [] : [];
    const id = qualityId(label ?? (raw?.id || raw?.name));
    if (!id) continue;
    const entry = entries.get(id);
    const number = Number(suffix ?? raw?.rating);
    const rank = Number.isSafeInteger(number) && number > 0 ? number : entry?.rated ? 1 : null;
    const name = entry?.name ?? String(label ?? raw?.name ?? raw?.id).trim();
    if (!output.has(id) || (rank ?? 0) > (output.get(id).rating ?? 0)) output.set(id, { id, name, rating: rank });
  }
  return [...output.values()];
}

export function mergeQualities(base, sources = []) {
  let result = qualityList(base);
  for (const effect of sources) {
    const removed = new Set(qualityList(effect?.removeQualities).map(value => value.id));
    result = qualityList([...result.filter(entry => !removed.has(entry.id)), ...qualityList(effect?.addQualities)]);
  }
  return result;
}

export function qualityEffects(qualities, native = []) {
  const automated = new Map(qualityList(qualities).map(entry => [entry.id, entry.rating ?? 1]));
  for (const item of Object.values(native ?? {})) {
    if (!item?.flags?.["cyberpunk-ffg-armory"]?.qualityMirror && Object.keys(item?.system?.attributes ?? {}).length) {
      automated.delete(qualityId(item.name?.replace(/\s+\d+$/u, "")));
    }
  }
  const rank = id => automated.get(id) ?? 0;
  const superior = Number(Boolean(rank("superior")));
  const inferior = Number(Boolean(rank("inferior")));
  return { boost: rank("accurate"), setback: rank("inaccurate"), damage: superior - inferior,
    advantage: rank("superior") ? 1 : 0, threat: rank("inferior") ? 1 : 0,
    meleeDefense: rank("defensive"), rangedDefense: rank("deflection"), armourSoak: superior,
    armourDefence: -inferior, armourEncumbrance: inferior - superior };
}
