import { moduleId } from "./profiles.mjs";
import { eligibleDrone } from "./rigger-state.mjs";

export const storageKey = "riggerStorage";
export const droneKey = "riggerDrone";
const storageDragType = "application/x-cyberpunk-rigger-actor";
const actorUuidPattern = /^Actor\.([a-zA-Z0-9]+)$/;

const isOwner = (actor, user) => Boolean(actor && (user?.isGM || actor.testUserPermission(user, "OWNER")));
const validDifficulty = value => Number.isSafeInteger(value) && value >= 0;

export function worldActorFor(actors, uuid) {
  const match = actorUuidPattern.exec(typeof uuid === "string" ? uuid : "");
  const actor = match && actors.get(match[1]);
  return actor?.documentName === "Actor" && actor.uuid === uuid && !actor.pack && !actor.isToken ? actor : null;
}

export function storedCrafts(actor) {
  const storage = actor.getFlag(moduleId, storageKey);
  return Object.entries(storage ?? {}).flatMap(([key, record]) => {
    if (!actorUuidPattern.test(record?.actorUuid ?? "") || record.actorUuid !== `Actor.${key}`) return [];
    return [{ ...record, key, id: `stored:${key}` }];
  });
}

export function droneDefinition(rigger, drone) {
  const definition = drone?.getFlag(moduleId, droneKey);
  return definition?.enabled === true && eligibleDrone(rigger, drone) ? definition : null;
}

export function readStoredCraft({ actor, entry, user, actors }) {
  const drone = worldActorFor(actors, entry.actorUuid);
  if (!drone) return { entry, code: "missing" };
  if (!user.isGM && !drone.testUserPermission(user, "LIMITED")) return { entry, code: "restricted" };
  const definition = droneDefinition(actor, drone);
  if (!definition) return { entry, code: "missing" };
  return {
    entry, drone, difficulty: validDifficulty(definition.difficulty) ? definition.difficulty : null,
    canUse: isOwner(drone, user), code: entry.reserve ? "reserve" : "deployed",
  };
}

export function canRollStoredCraft(craft) {
  return craft?.code === "deployed" && craft.canUse;
}

export function planStorageChange({ actor, user, actors, craftUuid, revision, expectedRevision, action }) {
  if (!isOwner(actor, user)) throw new Error("Для хранилища нужны права владельца чарника.");
  const match = actorUuidPattern.exec(typeof craftUuid === "string" ? craftUuid : "");
  if (!match) throw new Error("Перетащи актора из мирового каталога Actors.");
  const [, key] = match;
  const current = storedCrafts(actor).find(row => row.actorUuid === craftUuid);

  if (action !== "attach" && (!current || current.revision !== expectedRevision)) {
    throw new Error("Запись изменилась. Выбери аппарат заново.");
  }
  if (action === "detach") return { key, record: null };
  if (action === "attach" && current) throw new Error("Этот аппарат уже есть в списке.");

  const drone = worldActorFor(actors, craftUuid);
  if (!drone || !isOwner(drone, user)) throw new Error("Нужен доступ владельца к мировому актору дрона.");
  if (!droneDefinition(actor, drone)) throw new Error("ГМ должен отметить подходящего актора как дрон для хранилища.");
  if (!["attach", "reserve", "activate"].includes(action)) throw new Error("Неизвестное действие с аппаратом.");

  const reserve = action !== "activate";
  if (current?.reserve === reserve) return null;
  return { key, record: { actorUuid: craftUuid, reserve, revision } };
}

export function readStorageDrop(event) {
  const uuid = event.dataTransfer.getData(storageDragType);
  return uuid ? { type: "Actor", uuid } : foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
}

export function registerStorageDrag(canDrag) {
  const rows = new Set();
  const worldActor = row => worldActorFor(game.actors, `Actor.${row.dataset.entryId}`);
  const clearRow = row => {
    row.draggable = false;
    row.removeEventListener("dragstart", start, true);
    rows.delete(row);
  };
  function start(event) {
    // Foundry's native Actor directory drag is tied to TOKEN_CREATE. This payload only links an actor in storage.
    event.stopImmediatePropagation();
    const actor = worldActor(event.currentTarget);
    if (!canDrag() || !actor?.visible || !isOwner(actor, game.user)) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(storageDragType, actor.uuid);
  }
  function sync(element = ui.actors?.element) {
    const enabled = canDrag() && !game.user.can("TOKEN_CREATE");
    for (const row of rows) {
      if (!enabled || !row.isConnected || !isOwner(worldActor(row), game.user)) clearRow(row);
    }
    if (!enabled) return;
    for (const row of element?.querySelectorAll?.("li.actor[data-entry-id]") ?? []) {
      const actor = worldActor(row);
      if (row.draggable || !actor?.visible || !isOwner(actor, game.user)) continue;
      row.addEventListener("dragstart", start, true);
      row.draggable = true;
      rows.add(row);
    }
  }
  Hooks.on("renderActorDirectory", (_directory, element) => sync(element));
  return sync;
}
