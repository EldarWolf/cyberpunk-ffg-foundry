import { moduleId } from "./profiles.mjs";

export const storageItemsChanged = `${moduleId}.storageItemsChanged`;
export const storageNotice = "storageNotice";

export function storageDocumentScope(document) {
  if (["Item", "ActiveEffect"].includes(document?.documentName)) {
    return storageDocumentScope(document.actor ?? document.parent);
  }
  if (document?.documentName === "ActorDelta") return storageDocumentScope(document.parent);
  if (document?.documentName === "Token") {
    return { tokenUuid: document.uuid, actorUuid: document.actorLink ? document.actor?.uuid : null };
  }
  if (document?.documentName === "Actor") {
    return document.isToken ? { tokenUuid: document.token?.uuid } : { actorUuid: document.uuid, baseId: document.id };
  }
  return null;
}

export function scopeMatches(scope, actor, tokenUuid = actor?.token?.uuid) {
  return Boolean(scope && (scope.tokenUuid && scope.tokenUuid === tokenUuid
    || scope.actorUuid && scope.actorUuid === actor?.uuid
    || scope.baseId && actor?.isToken && scope.baseId === actor.token?.actorId));
}

export function watchStorageDocuments(changed) {
  const notify = document => {
    const scope = storageDocumentScope(document);
    if (scope) changed(scope);
  };
  for (const action of ["create", "update", "delete"]) {
    for (const name of ["Actor", "Item", "ActorDelta", "ActiveEffect"]) Hooks.on(`${action}${name}`, notify);
  }
  // Token updates also carry ActorDelta changes, movement, visibility and swaps of the represented Actor.
  for (const action of ["update", "delete"]) Hooks.on(`${action}Token`, notify);
}

export function relayStorageChanges({ authority, sources, actorForSource }) {
  const pending = new Set();
  let timer;
  watchStorageDocuments(scope => {
    if (!game.user.isGM || authority()?.id !== game.user.id) return;
    for (const source of sources()) {
      if (scopeMatches(scope, actorForSource(source), source.tokenUuid)) pending.add(source.id);
    }
    if (!pending.size || timer !== undefined) return;
    timer = setTimeout(async () => {
      timer = undefined;
      const changed = [...pending];
      pending.clear();
      if (authority()?.id !== game.user.id) return;
      const listeners = game.users.filter(user => user.active && !user.isGM).map(user => user.id);
      for (const id of changed) Hooks.callAll(storageItemsChanged, id);
      if (!listeners.length) return;
      try {
        // The notice only identifies entries already present in the world directory. Each read still checks access.
        const message = await ChatMessage.create({ content: "Обновление Armory", whisper: listeners,
          flags: { [moduleId]: { [storageNotice]: changed } } });
        await message?.delete();
      } catch (error) {
        console.warn("Cyberpunk FFG Armory | Storage notice failed", error);
      }
    }, 60);
  });
}
