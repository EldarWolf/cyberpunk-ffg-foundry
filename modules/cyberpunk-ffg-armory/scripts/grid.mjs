// Rectangle placement and rotation follow the CM Armory inventory rules.
export const pockets = [1, 2, 3, 4].map(number => ({
  id: `pocket-${number}`, label: `Карман ${number}`, w: 1, h: 1,
}));

export function footprint({ w, h }, rotated = false) {
  return rotated ? { w: h, h: w } : { w, h };
}

export function canPlace(surface, occupants, item) {
  if (!surface || !Number.isInteger(item.x) || !Number.isInteger(item.y)) return false;
  if (item.x < 0 || item.y < 0 || item.x + item.w > surface.w || item.y + item.h > surface.h) return false;
  return !occupants.some(other => other.id !== item.id
    && item.x < other.x + other.w && item.x + item.w > other.x
    && item.y < other.y + other.h && item.y + item.h > other.y);
}

export function cellAt(rect, surface, point, grab, size) {
  return {
    x: Math.floor((point.x - rect.left) * surface.w / rect.width) - Math.floor(grab.x * size.w),
    y: Math.floor((point.y - rect.top) * surface.h / rect.height) - Math.floor(grab.y * size.h),
  };
}

export function displayTrack(box) {
  return `--row:${box.y + 1}; --column:${box.x + 1}; --item-w:${box.w}; --item-h:${box.h}`;
}
