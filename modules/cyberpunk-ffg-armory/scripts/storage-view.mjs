const panes = "[data-storage-scroll], .cp-grid-scroll";

function paneKey(element) {
  return element.dataset.storageScroll ?? element.querySelector("[data-surface]")?.dataset.surface;
}

function focusKey(element) {
  const { storageFocus, cpInspect, tradeFilter, action } = element?.dataset ?? {};
  const card = element?.closest("[data-trade-item], [data-storage-item]");
  if (card && action) return JSON.stringify([card.dataset.tradeSide, card.dataset.tradeItem ?? card.dataset.storageItem,
    Boolean(card.dataset.tradeCart), action]);
  return storageFocus ?? cpInspect ?? tradeFilter ?? action;
}

export function saveStorageView(element) {
  if (!element) return () => {};
  const document = element.ownerDocument;
  const focused = document.activeElement;
  const key = element.contains(focused) ? focusKey(focused) : null;
  const region = key ? focused.closest(panes) : null;
  const scroll = new Map([...element.querySelectorAll(panes)].flatMap(pane => {
    const key = paneKey(pane);
    return key ? [[key, [pane.scrollLeft, pane.scrollTop]]] : [];
  }));
  return root => {
    if (!root?.isConnected) return;
    const regions = [...root.querySelectorAll(panes)];
    for (const pane of regions) {
      const position = scroll.get(paneKey(pane));
      if (position) pane.scrollTo(...position);
    }
    if (!key || ![focused, document.body].includes(document.activeElement)) return;
    const controls = [...root.querySelectorAll("button, select, [tabindex]")];
    const control = controls.find(entry => focusKey(entry) === key && !entry.disabled);
    const sameRegion = region && regions.find(pane => paneKey(pane) === paneKey(region));
    const fallback = sameRegion?.closest("section")?.querySelector("[data-storage-focus]")
      ?? root.querySelector("[data-storage-focus]");
    (control ?? fallback)?.focus({ preventScroll: true });
  };
}
