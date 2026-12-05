export function createRegistry(getUser, logger) {
  const tabs = new Map();
  const panels = new Map();
  const widgets = new Map();
  const adapters = new Map();

  function register(entries, definition) {
    const { id, moduleId, label, render, visible, onClose, order = 100 } = definition ?? {};
    if ([id, moduleId, label].some(value => typeof value !== "string" || !value.trim())
      || id.includes(".") || typeof render !== "function" || entries.has(id)
      || (visible !== undefined && typeof visible !== "function")
      || (onClose !== undefined && typeof onClose !== "function")) {
      logger.error("Core отклонил регистрацию точки расширения.", id);
      return false;
    }
    entries.set(id, Object.freeze({ ...definition, order }));
    return true;
  }

  function visibleEntries(entries, context, typeKey, documentType) {
    const input = { ...context, user: getUser() };
    return [...entries.values()].filter(entry => {
      if (Array.isArray(entry[typeKey]) && !entry[typeKey].includes(documentType)) return false;
      try {
        return entry.visible?.(input) ?? true;
      } catch (error) {
        logger.warn(`Ошибка видимости расширения ${entry.id}.`, error);
        return false;
      }
    }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  return Object.freeze({
    registerActorSheetTab: definition => register(tabs, definition),
    unregisterActorSheetTab(id) { tabs.delete(id); },
    getActorSheetTabs: (actor, sheet) => visibleEntries(tabs, { actor, sheet }, "actorTypes", actor?.type),
    registerItemSheetPanel: definition => register(panels, definition),
    unregisterItemSheetPanel(id) { panels.delete(id); },
    getItemSheetPanels: (item, sheet) => visibleEntries(panels, { item, sheet }, "itemTypes", item?.type),
    registerLandingWidget: definition => register(widgets, definition),
    getLandingWidgets: (context = {}) => visibleEntries(widgets, { context }),
    registerAdapter(key, adapter) {
      if (typeof key !== "string" || !key.trim()) {
        logger.error("Укажи ключ адаптера Core.");
        return false;
      }
      adapters.set(key, adapter);
      return true;
    },
    getAdapter: key => adapters.get(key) ?? null,
  });
}
