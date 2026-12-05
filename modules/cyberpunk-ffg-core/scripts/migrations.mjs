export function createMigrations(getUser, events) {
  const registered = new Map();
  const inFlight = new Map();

  function get(id) {
    const migration = registered.get(id);
    if (!migration) throw new Error(`Миграция Core не зарегистрирована: ${id}`);
    return migration;
  }

  function requireGM(document) {
    if (!getUser()?.isGM || !document?.isOwner || !document.uuid) {
      throw new Error("Для миграции нужен ГМ с доступом к документу.");
    }
  }

  return Object.freeze({
    register(id, migration) {
      if (typeof id !== "string" || !id.trim() || registered.has(id)
        || typeof migration?.plan !== "function" || typeof migration?.apply !== "function") {
        throw new TypeError("Миграции нужны уникальный ID, планирование и запись.");
      }
      registered.set(id, Object.freeze({ ...migration }));
    },
    list: () => Array.from(registered.keys()).sort(),
    plan(id, document) {
      requireGM(document);
      return get(id).plan(document);
    },
    run(id, document) {
      requireGM(document);
      const migration = get(id);
      const key = document.uuid;
      const previous = inFlight.get(key) ?? Promise.resolve();
      const task = previous.catch(() => undefined).then(async () => {
        requireGM(document);
        const plan = await migration.plan(document);
        const count = await migration.apply(document, plan);
        if (count > 0) events.emit("migrationApplied", { id, documentUuid: key, count });
        return { ...plan, count };
      });
      inFlight.set(key, task);
      function release() {
        if (inFlight.get(key) === task) inFlight.delete(key);
      }
      void task.then(release, release);
      return task;
    },
  });
}
