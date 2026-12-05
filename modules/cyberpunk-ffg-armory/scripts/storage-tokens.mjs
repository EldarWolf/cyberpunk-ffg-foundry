import { canBeLootSource, requestLoot, visibleLootSources } from "./loot.mjs";
import { configureStorage } from "./loot-window.mjs";
import { moduleId } from "./profiles.mjs";
import { writeInventory } from "./inventory.mjs";

export async function publishSelectedTokens(kind) {
  if (!game.user.isGM) throw new Error("Публикацией жетонов управляет ведущий.");
  const selected = canvas.tokens.controlled.map(token => token.document);
  if (!selected.length || selected.some(token => !canBeLootSource(token.actor))) throw new Error("Выбери жетоны NPC.");
  for (const token of selected) await requestLoot("manage", { source: token.uuid, kind });
  return selected.length;
}

export function publishStorageMacros() {
  return writeInventory(async () => {
    if (!game.user.isGM) throw new Error("Макросы добычи устанавливает ведущий.");
    const name = "cp-ffg-storage-macros";
    const collection = `world.${name}`;
    const pack = game.packs.get(collection) ?? await foundry.documents.collections.CompendiumCollection.createCompendium({
      name, label: "Cyberpunk FFG · Добыча GM", type: "Macro", package: "world",
    });
    const index = await pack.getIndex();
    const definitions = [
      { name: "Открыть добычу выбранных NPC", kind: "npc" },
      { name: "Закрыть добычу выбранных NPC", kind: null },
    ];
    const data = definitions.filter(record => !index.some(entry => entry.name === record.name)).map(record => ({
      name: record.name, type: "script", img: "icons/svg/chest.svg",
      command: `const api = game.modules.get("${moduleId}").api;\nawait api.inventory.loot.publishSelected(${JSON.stringify(record.kind)});`,
    }));
    if (data.length) await Macro.createDocuments(data, { pack: pack.collection });
    return pack;
  });
}

export function registerStorageTokens(openWindow) {
  if (game.user.isGM) return;
  const bindings = new WeakSet();

  function publishedInteraction(token) {
    if (game.activeTool !== "select" || !token.layer.active || token.layer._draggedToken
      || canvas.regions?._placementContext || canvas.controls.ruler.active
      || token.document.hidden || token.document.isSecret || !token.isVisible) return null;
    const actor = canvas.tokens.controlled?.find(candidate => !candidate.document.hidden
      && candidate.actor?.type === "character" && candidate.actor.isOwner)?.actor ?? game.user.character;
    if (actor?.type !== "character" || !actor.isOwner) return null;
    const entry = visibleLootSources(actor).find(source => source.tokenUuid === token.document.uuid
      && ["stash", "npc", "merchant"].includes(source.kind));
    return entry ? { actor, entry } : null;
  }

  function bind(token) {
    const manager = token.mouseInteractionManager;
    if (!manager?.callbacks || !manager.permissions || bindings.has(manager)) return;
    bindings.add(manager);
    const { clickLeft2: canOpen } = manager.permissions;
    const { clickLeft2: openOriginal } = manager.callbacks;
    manager.permissions.clickLeft2 = (user, event) => Boolean(publishedInteraction(token))
      || (typeof canOpen === "function" ? canOpen.call(token, user, event) : (canOpen ?? true));
    manager.callbacks.clickLeft2 = (event, ...rest) => {
      const target = publishedInteraction(token);
      if (!target) return openOriginal?.call(token, event, ...rest);
      event.stopPropagation();
      const { actor, entry } = target;
      void openWindow(actor, entry.kind === "merchant", entry.id, { verifyAccess: true })
        .catch(error => ui.notifications.warn(error.message));
    };
  }

  // The initial canvas is already drawn at ready. A redraw creates its manager just after drawToken.
  for (const token of canvas.tokens?.placeables ?? []) bind(token);
  Hooks.on("drawToken", token => queueMicrotask(() => bind(token)));
}

export function registerStorageControls() {
  Hooks.on("getSceneControlButtons", controls => {
    if (!game.user.isGM || !controls.tokens?.tools) return;
    controls.tokens.tools.cpStorage = {
      name: "cpStorage", title: "Настроить хранилище выбранного жетона",
      icon: "fa-solid fa-box-archive", button: true, order: 53,
      onChange: () => {
        const [token, ...others] = canvas.tokens.controlled;
        if (!canBeLootSource(token?.actor) || others.length) return ui.notifications.warn("Выбери один жетон NPC.");
        void configureStorage(token.document);
      },
    };
  });
}
