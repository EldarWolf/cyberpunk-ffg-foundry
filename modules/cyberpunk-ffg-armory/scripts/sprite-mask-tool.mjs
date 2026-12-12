import { maskPolygon, spriteMask } from "./sprite-layout.mjs";
import { localSpritePoint, spritePoint } from "./sprite-renderer.mjs";

export function bindSpriteMask(stage, { geometry, shape, savedMask, commit, cancel }) {
  const outline = stage.querySelector("[data-sprite-outline]");
  const points = [];
  let cursor, pointer;

  function refresh() {
    const scene = geometry();
    if (!scene) {
      outline.hidden = true;
      return;
    }
    const { frame, target } = scene;
    const mask = savedMask();
    const pending = cursor ? [...points, cursor] : points;
    const path = maskPolygon(shape ? { shape, points: pending } : mask);
    outline.hidden = !path.length;
    if (!path.length) return;
    const { width, height } = stage.getBoundingClientRect();
    outline.width = Math.max(1, Math.round(width));
    outline.height = Math.max(1, Math.round(height));
    const context = outline.getContext("2d");
    const screen = path.map(point => spritePoint(target.matrix, point)).map(({ x, y }) => ({
      x: (x - frame.left) * width / frame.width,
      y: (y - frame.top) * height / frame.height,
    }));
    context.beginPath();
    context.moveTo(screen[0].x, screen[0].y);
    for (const point of screen.slice(1)) context.lineTo(point.x, point.y);
    if ((shape === "rectangle" && screen.length === 4) || (!shape && screen.length > 2)) context.closePath();
    context.strokeStyle = "#101115";
    context.lineWidth = 3;
    context.stroke();
    context.strokeStyle = "#e8ff36";
    context.lineWidth = 1.5;
    context.setLineDash(mask?.enabled === false && !shape ? [3, 5] : [6, 3]);
    context.stroke();
    context.fillStyle = "#e8ff36";
    for (const point of screen) context.fillRect(point.x - 2, point.y - 2, 4, 4);
  }

  function finish() {
    const mask = spriteMask({ ...savedMask(), shape, points });
    if (!mask) return false;
    commit(mask);
    return true;
  }

  if (!shape) return { refresh, finish };

  function layerPoint(event) {
    const scene = geometry();
    if (!scene) return null;
    const { frame, target } = scene;
    const rect = stage.getBoundingClientRect();
    const local = localSpritePoint(target.matrix, {
      x: frame.left + (event.clientX - rect.x) * frame.width / rect.width,
      y: frame.top + (event.clientY - rect.y) * frame.height / rect.height,
    });
    return {
      x: Math.round(Math.max(0, Math.min(target.width, local.x)) * 100) / 100,
      y: Math.round(Math.max(0, Math.min(target.height, local.y)) * 100) / 100,
    };
  }

  stage.addEventListener("pointerdown", event => {
    if (event.button !== 0 || points.length >= 128) return;
    const point = layerPoint(event);
    if (!point) return;
    stage.focus({ preventScroll: true });
    event.preventDefault();
    if (shape === "rectangle") {
      pointer = event.pointerId;
      stage.setPointerCapture(pointer);
      points.splice(0, points.length, point);
    } else {
      const last = points.at(-1);
      if (!last || Math.hypot(last.x - point.x, last.y - point.y) >= 1) points.push(point);
    }
    cursor = point;
    refresh();
  });
  stage.addEventListener("pointermove", event => {
    if (!points.length) return;
    cursor = layerPoint(event);
    refresh();
  });
  stage.addEventListener("pointerup", event => {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    const point = layerPoint(event);
    if (point) points.push(point);
    if (finish()) return;
    points.length = 0;
    cursor = undefined;
    refresh();
  });
  stage.addEventListener("pointercancel", () => {
    if (pointer === undefined) return;
    pointer = undefined;
    points.length = 0;
    cursor = undefined;
    refresh();
  });
  stage.addEventListener("keydown", event => {
    if (event.key === "Escape") cancel();
    else if (event.key === "Enter" && shape === "polygon") finish();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return { refresh, finish };
}
