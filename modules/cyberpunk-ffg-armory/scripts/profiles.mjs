import { consumeRounds } from "./ammo-reserve.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";

export const moduleId = "cyberpunk-ffg-armory";
export const fixtureAmmoFamily = "qa-cell";

export function platformState(item) {
  if (!["weapon", "armour", "gear", "itemattachment"].includes(item?.type)) return null;
  const state = item.getFlag(moduleId, "weapon");
  return Array.isArray(state?.profiles) ? state : null;
}

export function weaponState(item) {
  const state = platformState(item);
  return Array.isArray(state?.profiles) && state.profiles.some(profile => profile?.id === state.activeId) ? state : null;
}

export function activeProfile(state) {
  return state.profiles.find(profile => profile.id === state.activeId);
}

export function selectProfile(item, profileId, { ready } = {}) {
  const state = weaponState(item);
  if (!item?.isOwner || !item.actor?.isOwner || !state?.profiles.some(profile => profile.id === profileId)) {
    throw new Error("Профиль оружия недоступен.");
  }
  if (state.activeId !== profileId) {
    const next = { ...state, activeId: profileId };
    return item.update({ [`flags.${moduleId}.weapon`]: next, [qualityProjectionPath]: qualityProjection(item, next, { ready }) });
  }
}

export function magazineFor(state, profile) {
  if (Object.hasOwn(profile, "magazine")) return profile.magazine;
  if (state.fixture && profile.id === "primary") return { family: fixtureAmmoFamily, capacity: 6 };
  return null;
}

export function makeShot(profile, result) {
  const baseDamage = Math.max(0, profile.damage + (profile.loaded?.damageBonus ?? 0));
  return {
    profileId: profile.id,
    label: profile.label,
    skill: profile.skill,
    ammunition: profile.loaded?.label ?? null,
    baseDamage,
    successes: result.success,
    damage: result.success > 0 ? baseDamage + result.success : null,
    critical: profile.critical,
  };
}

export function spendShot(state, profile, attackId, { loadId, countLimited = false } = {}) {
  const { loaded } = profile;
  if (!loaded) return state;
  const magazine = magazineFor(state, profile);
  const identified = loadId && !loaded.loadId ? { ...loaded, loadId } : loaded;
  const charged = magazine?.tracking === "narrative" ? identified : consumeRounds(identified, magazine?.consumePerShot ?? 1);
  if (charged === loaded) return state;
  const next = countLimited ? { ...charged, limitedSpent: (loaded.limitedSpent ?? 0) + 1 } : charged;
  return {
    ...state,
    lastAttackId: attackId,
    profiles: state.profiles.map(entry => entry.id === profile.id
      ? { ...entry, loaded: next }
      : entry),
  };
}

export async function makeFixture(actor) {
  const existing = actor.items.find(item => weaponState(item)?.fixture === true);
  if (existing) return existing;
  const [weapon] = await actor.createEmbeddedDocuments("Item", [{
    name: "QA — Профильное оружие",
    type: "weapon",
    img: "icons/svg/sword.svg",
    system: { skill: { value: "Ranged: Light" }, damage: { value: 5 }, crit: { value: 3 } },
    flags: {
      [moduleId]: { weapon: {
        fixture: true,
        activeId: "primary",
        profiles: [
          { id: "primary", label: "Основной", skill: "Ranged: Light", damage: 5, critical: 3,
            magazine: { family: fixtureAmmoFamily, capacity: 6 } },
          { id: "blade", label: "Штык", skill: "Melee", damage: 4, critical: 3 },
        ],
      } },
    },
  }]);
  return weapon;
}
