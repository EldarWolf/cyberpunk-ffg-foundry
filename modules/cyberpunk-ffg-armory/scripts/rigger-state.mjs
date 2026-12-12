export const riggerSetting = "riggerAssignments";

function permitted(actor, user, level) {
  return Boolean(actor && (user?.isGM || actor.testUserPermission?.(user, level)));
}

function perceptionOf(drone) {
  const skill = drone?.system?.skills?.Perception;
  const attribute = drone?.system?.characteristics?.[skill?.characteristic];
  if (!skill || attribute?.value == null || skill.rank == null) return null;
  const value = Number(attribute.value);
  const rank = Number(skill.rank);
  if (![value, rank].every(number => Number.isSafeInteger(number) && number >= 0)) return null;
  return { skill, rank, value };
}

export function eligibleDrone(actor, drone) {
  return Boolean(drone?.documentName === "Actor" && drone.uuid !== actor.uuid && perceptionOf(drone));
}

export function riggerState({ actor, user, assignments, actors }) {
  if (!permitted(actor, user, "OBSERVER")) return { status: "denied", editable: false };
  const editable = permitted(actor, user, "OWNER");
  const link = assignments[actor.uuid] ?? null;
  if (!link) return { status: "unassigned", editable };
  const drone = actors.get(link.droneId);
  if (!drone) return { status: "missing", editable, link };
  if (!permitted(drone, user, "LIMITED")) return { status: "restricted", editable, link };
  if (!eligibleDrone(actor, drone)) return { status: "noPerception", editable, link, drone };
  return { status: link.online ? "online" : "offline", editable, link, drone };
}

export function planRiggerAssignment({ actor, user, assignments, actors, droneId, online, difficulty, revision, expectedRevision }) {
  if (!user?.isGM || !actor) throw new Error("Назначение дрона доступно ведущему.");
  if ((assignments[actor.uuid]?.revision ?? null) !== expectedRevision) {
    throw new Error("Назначение уже изменилось. Открой настройки заново.");
  }
  const next = { ...assignments };
  if (!droneId) {
    if (!assignments[actor.uuid]) return assignments;
    delete next[actor.uuid];
    return next;
  }
  if (!eligibleDrone(actor, actors.get(droneId))) throw new Error("Выбери доступного актора с навыком Perception.");
  if (!Number.isSafeInteger(difficulty) || difficulty < 0) throw new Error("Укажи сложность осмотра целым числом от 0.");
  const previous = assignments[actor.uuid];
  if (previous?.droneId === droneId && previous.online === Boolean(online) && previous.difficulty === difficulty) return assignments;
  next[actor.uuid] = { droneId, online: Boolean(online), difficulty, revision };
  return next;
}

export function planRiggerCheck({ actor, user, actors, assignments, droneId, expectedRevision, editing }) {
  const state = riggerState({ actor, user, actors, assignments });
  if (!state.editable || !editing) throw new Error("Для осмотра нужны права владельца чарника.");
  if (state.status !== "online") throw new Error("Осмотр недоступен. Проверь связь и назначение дрона.");
  if (state.drone.id !== droneId || (expectedRevision !== undefined && expectedRevision !== state.link.revision)) {
    throw new Error("Назначение или связь изменились. Открой осмотр заново.");
  }
  if (!Number.isSafeInteger(state.link.difficulty) || state.link.difficulty < 0) {
    throw new Error("Ведущий ещё не задал сложность осмотра.");
  }
  const { skill, rank, value } = perceptionOf(state.drone);
  return {
    drone: state.drone, revision: state.link.revision,
    pool: { ...skill, ability: Math.max(rank, value), difficulty: state.link.difficulty },
    upgrades: Math.min(rank, value) + (Number(skill.upgrades) || 0),
  };
}
