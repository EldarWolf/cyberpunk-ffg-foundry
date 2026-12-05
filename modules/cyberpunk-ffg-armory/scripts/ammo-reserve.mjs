import { mergeQualities } from "./qualities.mjs";

export const backpackSeconds = 300;

export function backpackRule(profile, installed, candidate = profile?.loaded) {
  if (profile?.houseRules?.backpack !== true) return false;
  const definitions = (installed ?? []).map(entry => entry.definition).filter(definition =>
    !definition.profileId || definition.profileId === profile.id);
  return mergeQualities(profile.qualities, [...definitions, candidate?.effects]).some(quality => quality.id === "backpack");
}

export function backpackPending(loaded, time) {
  return Boolean(loaded?.backpack && time < loaded.backpack.readyAt);
}

export function backpackDespair(weapon, profile, message) {
  const result = message?.getFlag?.("cyberpunk-ffg-armory", "result");
  return Boolean(profile.loaded?.backpack && result?.itemUuid === weapon.uuid
    && result.profileId === profile.id && result.backpackLoadId === profile.loaded.backpack.id
    && Number(result.despair) > 0);
}

export function loadedSources(loaded) {
  if (loaded?.backpack && !loaded.backpack.fresh) return [];
  if (Array.isArray(loaded?.sources)) return loaded.sources;
  if (!loaded?.family || !loaded.rounds) return [];
  return [{
    sourceId: loaded.sourceId, sourceActorUuid: loaded.sourceActorUuid,
    label: loaded.label, img: loaded.img, size: loaded.size, rounds: loaded.rounds,
  }];
}

export function consumeRounds(loaded, amount) {
  const rounds = Math.max(0, loaded.rounds - amount);
  if (loaded.backpack) {
    return { ...loaded, rounds, backpack: { ...loaded.backpack, fresh: false }, sources: [] };
  }
  if (!Array.isArray(loaded.sources)) return { ...loaded, rounds };
  let remaining = amount;
  const sources = loaded.sources.flatMap(source => {
    const spent = Math.min(remaining, source.rounds);
    remaining -= spent;
    return source.rounds === spent ? [] : [{ ...source, rounds: source.rounds - spent }];
  });
  return { ...loaded, rounds, sources };
}

export function sameAmmunition(left, right) {
  return Boolean(left && right && left.family === right.family && (left.ammoKey ?? null) === (right.ammoKey ?? null)
    && left.damageBonus === right.damageBonus && (left.reloadUnits ?? 1) === (right.reloadUnits ?? 1)
    && JSON.stringify(left.effects ?? {}) === JSON.stringify(right.effects ?? {}));
}

export function ammoSnapshot(definition) {
  return { family: definition.family, damageBonus: definition.damageBonus,
    ...(definition.ammoKey ? { ammoKey: definition.ammoKey } : {}),
    ...(definition.reloadUnits > 1 ? { reloadUnits: definition.reloadUnits } : {}),
    ...(definition.effects && Object.keys(definition.effects).length ? { effects: structuredClone(definition.effects) } : {}) };
}
