export function bindFittingDrag(root, preview, commit) {
  const bindings = new AbortController();
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const status = root.querySelector(".cp-fit-status");
  let cancel;

  root.addEventListener("pointerdown", event => {
    const source = event.target.closest("[data-cp-fit-source]");
    if (!source || event.button !== 0 || !event.isPrimary
      || event.target.closest("button, select, input, a")) return;
    cancel?.();
    const gesture = new AbortController();
    const { pointerId, clientX: x, clientY: y } = event;
    const id = source.dataset.cpFitSource;
    let active = false;
    let zone;
    let cursor;

    cancel = () => {
      gesture.abort();
      delete root.dataset.fitDragging;
      if (zone) delete zone.dataset.fitFeedback;
      cursor?.remove();
      cancel = undefined;
    };

    function inspect(move) {
      const target = doc.elementFromPoint(move.clientX, move.clientY)?.closest("[data-cp-fit-zone]");
      if (zone && zone !== target) delete zone.dataset.fitFeedback;
      zone = target;
      if (!zone) return { text: "Укажи область установки." };
      if (!root.contains(zone)) return { text: "Перетащи предмет на область в исходной панели." };
      const slot = zone.dataset.cpFitTarget;
      if (!slot) return { text: "Эта цель доступна только для просмотра." };
      try { return { slot, text: preview(id, slot) }; }
      catch (error) { return { text: error.message }; }
    }

    const listeners = { capture: true, signal: gesture.signal };
    win.addEventListener("pointermove", move => {
      if (move.pointerId !== pointerId) return;
      if (!active && Math.hypot(move.clientX - x, move.clientY - y) < 5) return;
      move.preventDefault();
      if (!active) {
        active = true;
        root.dataset.fitDragging = "";
        cursor = doc.createElement("div");
        cursor.className = "cp-fit-cursor";
        cursor.setAttribute("aria-hidden", "true");
        doc.body.append(cursor);
      }
      const result = inspect(move);
      if (zone && root.contains(zone)) zone.dataset.fitFeedback = result.slot ? "ok" : "bad";
      cursor.style.left = `${Math.min(move.clientX + 14, win.innerWidth - 278)}px`;
      cursor.style.top = `${Math.min(move.clientY + 16, win.innerHeight - 82)}px`;
      cursor.textContent = result.text;
      if (status.textContent !== result.text) status.textContent = result.text;
    }, listeners);
    win.addEventListener("pointerup", async up => {
      if (up.pointerId !== pointerId) return;
      if (!active) return cancel();
      up.preventDefault();
      up.stopPropagation();
      const result = inspect(up);
      cancel();
      status.textContent = result.text;
      if (!result.slot) {
        ui.notifications.warn(result.text);
        return;
      }
      try { await commit(id, result.slot); }
      catch (error) {
        status.textContent = error.message;
        ui.notifications.warn(error.message);
      }
    }, listeners);
    win.addEventListener("pointercancel", () => cancel?.(), listeners);
    win.addEventListener("blur", () => cancel?.(), listeners);
    win.addEventListener("keydown", key => {
      if (key.key !== "Escape" || !active) return;
      key.preventDefault();
      key.stopPropagation();
      status.textContent = "Установка отменена.";
      cancel();
    }, listeners);
  }, { signal: bindings.signal });

  return () => {
    cancel?.();
    bindings.abort();
  };
}
