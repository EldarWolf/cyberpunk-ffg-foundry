import { eligibleDrone } from "./rigger-state.mjs";

export function rosterFor(assignments, uuid) {
  const saved = assignments[uuid];
  if (Array.isArray(saved?.entries)) return saved.entries;
  return saved?.droneId ? [{ ...saved, id: saved.droneId, reserve: false, tokenUuid: null }] : [];
}

export function readCraft({ actor, entry, user, actors, resolveToken }) {
  const base = actors.get(entry.droneId);
  const token = entry.tokenUuid ? resolveToken(entry.tokenUuid) : null;
  if (!base || (entry.tokenUuid && (token?.actorLink !== false || token.actorId !== base.id || !token.actor))) {
    return { entry, code: "missing" };
  }
  if (!user.isGM && (!base.testUserPermission(user, "LIMITED") || token?.hidden)) return { entry, code: "restricted" };
  return { entry, base, token, drone: token?.actor ?? base, code: entry.reserve ? "reserve" : entry.online ? "online" : "offline" };
}

export function changeRoster({ actor, assignments, entry, existingId, expectedRevision, revision, actors, resolveToken }) {
  const prior = rosterFor(assignments, actor.uuid);
  const current = prior.find(row => row.id === existingId);
  if (existingId && (current?.revision ?? null) !== expectedRevision) throw new Error("Список уже изменился. Открой настройки заново.");
  if (!entry.droneId) return { ...assignments, [actor.uuid]: { entries: prior.filter(row => row.id !== existingId) } };
  const base = actors.get(entry.droneId);
  const token = entry.tokenUuid ? resolveToken(entry.tokenUuid) : null;
  if (!eligibleDrone(actor, base)) throw new Error("Выбери актора дрона с доступным Perception.");
  if (entry.tokenUuid && (token?.actorLink !== false || token.actorId !== base.id)) {
    throw new Error("Выбери несвязанный жетон этого актора.");
  }
  if (!Number.isSafeInteger(entry.difficulty) || entry.difficulty < 0) throw new Error("Укажи сложность целым числом от 0.");
  for (const [uuid] of Object.entries(assignments)) {
    for (const row of rosterFor(assignments, uuid)) {
      if (uuid === actor.uuid && row.id === existingId) continue;
      if (entry.tokenUuid ? row.tokenUuid === entry.tokenUuid : uuid === actor.uuid && !row.tokenUuid && row.droneId === base.id) {
        throw new Error("Этот аппарат уже назначен.");
      }
    }
  }
  const next = { ...entry, id: current?.id ?? revision, revision };
  if (current && Object.keys(entry).every(key => entry[key] === current[key])) return assignments;
  return { ...assignments, [actor.uuid]: { entries: current ? prior.map(row => row === current ? next : row) : [...prior, next] } };
}

const mental = new Set(["intellect", "cunning", "willpower", "presence"]);
const physical = new Set(["brawn", "strength"]);

export function droneSkillSource(drone, rigger, key, mode) {
  const droneSkill = drone.system.skills?.[key];
  const pilotSkill = rigger.system.skills?.[key];
  if (!droneSkill) throw new Error("У дрона нет этого навыка.");
  const characteristic = droneSkill.characteristic;
  const id = String(characteristic).toLowerCase();
  const own = drone.system.characteristics?.[characteristic];
  if (mode === "basic") return { skill: droneSkill, characteristic: own };
  const rank = Math.max(Number(droneSkill.rank) || 0, Number(pilotSkill?.rank) || 0);
  const attribute = mental.has(id) ? rigger.system.characteristics?.[characteristic] : physical.has(id) ? own : null;
  if (Number.isFinite(Number(attribute?.value))) return { skill: { ...droneSkill, rank }, characteristic: attribute };
  return {
    skill: { ...droneSkill, rank: 0, upgrades: 0 }, characteristic: { value: 0 },
    manual: `Погружение · ${characteristic || "характеристика"} требует ручного подтверждения. Ранг навыка ${rank}.`,
  };
}
