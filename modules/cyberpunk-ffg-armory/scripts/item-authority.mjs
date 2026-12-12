const authorTypes = new Set(["weapon", "armour", "gear", "itemattachment"]);

export function canAuthorItem(item, user) {
  return Boolean(user?.isGM && item?.isOwner && authorTypes.has(item.type) && !item.compendium?.locked);
}

export function lockedAuthorItem(item, user) {
  return Boolean(user?.isGM && item?.compendium?.locked && authorTypes.has(item.type));
}
