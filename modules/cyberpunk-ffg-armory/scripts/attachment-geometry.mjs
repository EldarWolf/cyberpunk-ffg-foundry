import { gridGeometry } from "./grid.mjs";

export function geometryForBuild(base, installed = []) {
  let dw = 0n;
  let dh = 0n;
  for (const { definition } of installed ?? []) {
    const { widthDelta = 0, heightDelta = 0 } = definition;
    if (![widthDelta, heightDelta].every(Number.isSafeInteger)) {
      throw new Error("Поправки к размеру обвеса должны быть целыми числами.");
    }
    dw += BigInt(widthDelta);
    dh += BigInt(heightDelta);
  }
  if (dw === 0n && dh === 0n) return base;
  if (base.mask) throw new Error("Сборка меняет размер фигурного предмета. Сначала настрой прямоугольный след основы.");
  const { w, h } = gridGeometry({ w: base.w + Number(dw), h: base.h + Number(dh) });
  return { ...base, w, h };
}
