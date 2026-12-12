import { maskCells } from "./grid.mjs";
import { tradeLineTotal } from "./trade-cart.mjs";

const digits = new Intl.NumberFormat("ru-RU");
const units = ["", "к", "М", "Г", "Т", "П"];

export function creditsLabel(value) {
  return value == null ? "—" : `${digits.format(value)} кр.`;
}

export function compactTradeNumber(value) {
  if (value == null) return "—";
  if (value < 10_000) return String(value);
  const exponent = Math.min(units.length - 1, Math.floor(Math.log10(value) / 3));
  const scaled = value / 1000 ** exponent;
  const shown = scaled < 10 ? Math.floor(scaled * 10) / 10 : Math.floor(scaled);
  return `${String(shown).replace(".", ",")}${units[exponent]}`;
}

export function unitPriceLabel(price, side) {
  return `${side === "sell" ? "Выкуп" : "Цена"} ${creditsLabel(price)}/шт.`;
}

export function tradeTileView(tile, side) {
  const quantity = tile.quantity;
  const inCart = tile.amount !== undefined;
  let shown = tile.price;
  if (inCart) {
    try { shown = tradeLineTotal(tile); }
    catch { shown = null; }
  }
  const cells = maskCells(tile.box);
  const upper = cells[0] ?? { x: 0, y: 0 };
  const lower = cells.find(cell => cell.y === cells.at(-1)?.y) ?? { x: 0, y: tile.box.h - 1 };
  const price = `${unitPriceLabel(tile.price, side)}${inCart ? ` · Позиция ${creditsLabel(shown)}` : ""}`;
  const detail = `${digits.format(quantity)} шт. · ${price}`;
  return { ...tile, countBadge: compactTradeNumber(quantity), priceBadge: compactTradeNumber(shown), detail,
    tooltip: `${tile.name} · ${detail}`,
    style: `${tile.style};--cp-count-x:${upper.x};--cp-count-y:${upper.y};--cp-price-x:${lower.x};--cp-price-y:${lower.y}` };
}

export function cartUnits(lines) {
  return digits.format(lines.reduce((sum, line) => sum + BigInt(line.amount), 0n));
}
