import { moduleId } from "./profiles.mjs";
import { diceFaces, fixedSymbolLabels, symbols } from "./roller-presentation.mjs";

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function appendProfileDetails(card, profile) {
  const text = [
    profile.skill, profile.range, profile.ammunition,
    profile.damage === null ? "Промах" : `Урон ${profile.damage}`,
    `Базовый урон ${profile.baseDamage}`, `Крит ${profile.critical}`,
    profile.remaining != null ? `Осталось боеприпасов: ${profile.remaining}` : null,
    profile.limitedRemaining != null ? `Атак до перезарядки: ${profile.limitedRemaining}` : null,
  ].filter(Boolean);
  const details = node("details", "cp-roll-details");
  details.append(node("summary", null, profile.damage === null ? `Промах · крит ${profile.critical}`
    : `Урон ${profile.damage} · крит ${profile.critical}`));
  details.append(node("p", null, text.join(" · ")));
  if (profile.qualities?.length) {
    details.append(node("p", null, profile.qualities.map(quality =>
      [quality.name, quality.rating].filter(value => value != null).join(" ")).join(" · ")));
  }
  if (profile.attachments?.length) details.append(node("p", null, profile.attachments.join(", ")));
  card.append(details);
}

export function attachRollCard(message, html) {
  // The stock private Roll remains in place for everyone without access,
  // including the non-GM author of a blind roll.
  if (!message.isContentVisible) return null;
  const presentation = message.getFlag(moduleId, "rollCard");
  const roll = message.rolls[0];
  const native = html.querySelector(".message-content");
  if (!presentation || !roll?.ffg || !native) return null;
  const card = node("section", "cp-roll-card");
  card.append(node("h4", null, presentation.title));
  const subtitle = presentation.subtitle ?? presentation.itemName;
  if (subtitle) card.append(node("p", "cp-roll-source", subtitle));

  const result = node("ul", "cp-roll-result");
  result.setAttribute("aria-label", "Итог после погашения");
  const net = symbols(roll.ffg);
  for (const { id, count, label } of net.length ? net : [{ id: "none", count: 0, label: "Итоговых символов" }]) {
    const entry = node("li", "cp-roll-symbol");
    entry.dataset.symbol = id;
    entry.dataset.count = count;
    entry.append(node("strong", null, String(count)), node("span", null, label));
    result.append(entry);
  }
  card.append(result);

  const faces = node("ol", "cp-roll-faces");
  faces.setAttribute("aria-label", "Грани выпавших кубиков");
  for (const face of diceFaces(roll, CONFIG.FFG)) {
    const caption = face.glyphs.length ? face.glyphs.map(({ count, label }) => `${count} ${label}`).join(", ") : "пустая грань";
    const accessible = `${face.label} · ${caption}`;
    const entry = node("li", "cp-roll-face");
    entry.dataset.die = face.id;
    entry.dataset.face = face.number;
    entry.title = accessible;
    if (face.image) {
      const img = node("img");
      img.src = face.image;
      img.alt = accessible;
      entry.append(img);
    } else entry.append(node("span", null, accessible));
    const multiplicity = Math.max(0, ...face.glyphs.map(glyph => glyph.count));
    if (multiplicity > 1 || !face.glyphs.length) {
      const stamp = node("small", null, multiplicity > 1 ? String(multiplicity) : "·");
      stamp.setAttribute("aria-hidden", "true");
      entry.append(stamp);
    }
    faces.append(entry);
  }
  if (faces.children.length) card.append(faces);
  const fixed = fixedSymbolLabels(roll.addedResults ?? []);
  if (fixed.length) card.append(node("p", "cp-roll-source", fixed.join(" · ")));
  const profile = message.getFlag(moduleId, "result");
  if (profile) appendProfileDetails(card, profile);
  native.hidden = true;
  // The system can rewrite .message-content while rendering native symbol art.
  native.after(card);
  return card;
}
