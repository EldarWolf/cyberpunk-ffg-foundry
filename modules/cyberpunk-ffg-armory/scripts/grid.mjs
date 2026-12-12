export const pockets = Array.from({ length: 8 }, (_, index) => index + 1).map(number => ({
  id: `pocket-${number}`, label: `Карман ${number}`, w: 1, h: 1,
}));

export const isGridSize = value => Number.isInteger(value) && value >= 1 && value <= 16;

export function gridSpritePath({ gridSprite }) {
  return typeof gridSprite === "string" ? gridSprite.trim() || null : null;
}

export function validMask({ w, h, mask }) {
  return mask == null || Array.isArray(mask) && mask.length === h
    && mask.every(row => typeof row === "string" && row.length === w && /^[01]+$/.test(row))
    && mask.some(row => row.includes("1"));
}

export function gridGeometry({ w, h, mask }) {
  w = Number(w);
  h = Number(h);
  if (![w, h].every(isGridSize)) {
    throw new Error("Размер должен быть целым числом от 1 до 16 клеток.");
  }
  if (mask == null) return { w, h };
  if (!validMask({ w, h, mask })) {
    throw new Error("Маска должна совпадать с размерами сетки и содержать хотя бы одну активную клетку.");
  }
  return mask.every(row => !row.includes("0")) ? { w, h } : { w, h, mask: [...mask] };
}

export function footprint({ w, h, mask }, rotated = false) {
  if (!rotated) return { w, h, ...(mask ? { mask } : {}) };
  const turned = mask && Array.from({ length: w }, (_, x) => mask.map(row => row[x]).reverse().join(""));
  return { w: h, h: w, ...(turned ? { mask: turned } : {}) };
}

const activeCell = (grid, x, y) => !grid.mask || grid.mask[y]?.[x] === "1";

export function maskCells({ mask }, digit = "1") {
  return mask?.flatMap((row, y) => Array.from(row, (cell, x) => cell === digit ? { x, y } : null).filter(Boolean)) ?? [];
}

export function canPlace(surface, occupants, item) {
  if (!surface || !Number.isInteger(item.x) || !Number.isInteger(item.y)) return false;
  if (item.x < 0 || item.y < 0 || item.x + item.w > surface.w || item.y + item.h > surface.h) return false;
  if (surface.mask) {
    for (let y = 0; y < item.h; y++) {
      for (let x = 0; x < item.w; x++) {
        if (activeCell(item, x, y) && !activeCell(surface, item.x + x, item.y + y)) return false;
      }
    }
  }
  return !occupants.some(other => {
    if (item.id != null && other.id === item.id) return false;
    const right = Math.min(item.x + item.w, other.x + other.w);
    const bottom = Math.min(item.y + item.h, other.y + other.h);
    if (!item.mask && !other.mask) return Math.max(item.x, other.x) < right && Math.max(item.y, other.y) < bottom;
    for (let y = Math.max(item.y, other.y); y < bottom; y++) {
      for (let x = Math.max(item.x, other.x); x < right; x++) {
        if (activeCell(item, x - item.x, y - item.y) && activeCell(other, x - other.x, y - other.y)) return true;
      }
    }
    return false;
  });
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

export function maskStyle(box) {
  if (!box.mask) return "";
  const point = (x, y) => `${100 * x / box.w}% ${100 * y / box.h}%`;
  // Each rectangle closes before the next, so the retraced spokes add no area.
  const cells = maskCells(box);
  const paths = cells.map(({ x, y }) => [point(x, y), point(x + 1, y), point(x + 1, y + 1),
    point(x, y + 1), point(x, y), "0% 0%"].join(", "));
  const { x, y } = cells[0] ?? { x: 0, y: 0 };
  return `--cp-clip:polygon(evenodd, 0% 0%, ${paths.join(", ")}); --cp-mask-action-x:${100 * x / box.w}%; --cp-mask-action-y:${100 * y / box.h}%`;
}
