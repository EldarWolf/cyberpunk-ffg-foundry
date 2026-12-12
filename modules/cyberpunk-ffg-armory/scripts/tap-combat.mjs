import { escapeHtml } from "./grid-editor.mjs";
import { tapState } from "./tap-state.mjs";

const combatNames = new Set(["hypercombat", "computershypercombat", "гипербой", "компьютерыгипербой"]);
const normalize = value => String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const diceCount = value => Number.isSafeInteger(value) && value >= 0;
const skillDice = ["boost", "setback", "remsetback", "force", "advantage", "success", "threat", "failure",
  "triumph", "despair", "light", "dark", "upgrades"];

function attackSource(actor) {
  if (!actor?.isOwner) throw new Error("TAP доступен только для просмотра.");
  const { device } = tapState(actor);
  if (!device) throw new Error("Для атаки сначала установи TAP.");
  const matches = Object.entries(actor.system?.skills ?? {}).filter(([key, skill]) =>
    [key, skill.label].some(name => combatNames.has(normalize(name))));
  if (matches.length !== 1) throw new Error("В листе должен быть один навык Computers (Hyper Combat).");
  const [key, skill] = matches[0];
  const intellect = Number(actor.system.characteristics?.Intellect?.value);
  const rank = Number(skill.rank);
  if (!diceCount(intellect) || !diceCount(rank)) throw new Error("Проверь Интеллект и ранг Hyper Combat в листе.");
  return { device: device.item.id, intellect, rank, skill, skillName: skill.label || key };
}

export function tapTokenTarget(token, actor, user, sceneId) {
  const { document, actor: opponent } = token ?? {};
  if (!document || !sceneId || document.parent?.id !== sceneId || !opponent
    || (!user.isGM && (document.hidden || !token.isVisible))) {
    throw new Error("Выбери видимую цель TAP на текущей сцене.");
  }
  if (actor.uuid === opponent.uuid) throw new Error("Выбери TAP цели, а не своего персонажа.");
  const result = { kind: "tap", name: document.name, tokenUuid: document.uuid, rating: null };
  if (!opponent.testUserPermission(user, "OBSERVER")) return result;
  const target = tapState(opponent);
  if (!target.device) throw new Error("У выбранной цели TAP не установлен.");
  return { ...result, rating: target.firewallRating };
}

export function planTapAttack(actor, target, hasAccess) {
  const source = attackSource(actor);
  if (!hasAccess) throw new Error("Подтверди, что у персонажа уже есть доступ к цели.");
  const name = target?.name?.trim();
  if (!name || !["tap", "system"].includes(target.kind)) throw new Error("Укажи цель игровой атаки.");
  if (!diceCount(target.rating)) throw new Error("Нужен подтверждённый рейтинг защиты цели.");
  const { intellect, rank, skill } = source;
  const pool = Object.fromEntries(skillDice.map(key => [key, diceCount(skill[key]) ? skill[key] : 0]));
  Object.assign(pool, { ability: Math.max(intellect, rank), difficulty: target.rating });
  return { target: { ...target, name }, skillName: source.skillName, pool, device: source.device,
    upgrades: Math.min(intellect, rank) + pool.upgrades };
}

export function tapDefenseText(actor) {
  const { device, firewallRating, neuralToughness } = tapState(actor);
  if (!device) return "Установи TAP, чтобы видеть его защиту. Отдельного броска защиты нет.";
  if (firewallRating == null) return "Базовый рейтинг Firewall этого TAP не задан. Отдельного броска защиты нет.";
  return `Твой Firewall ${firewallRating} задаёт сложность атаки по TAP.${neuralToughness == null ? "" :
    ` Нейростойкость ${neuralToughness} поглощает урон.`} Отдельного броска защиты нет.`;
}

export async function openTapAttack(actor, editable) {
  if (!editable()) throw new Error("TAP доступен только для просмотра.");
  attackSource(actor);
  const tokens = [...game.user.targets];
  if (tokens.length > 1) throw new Error("Отметь один жетон цели для этой атаки.");
  const [token] = tokens;
  const readToken = () => tapTokenTarget(token, actor, game.user, canvas.scene?.id);
  const selected = token ? readToken() : null;
  const ratingLabel = selected ? "Firewall по данным ГМ" : "Рейтинг защиты по данным ГМ";
  const fields = `<fieldset class="cp-grid-editor">
    ${selected ? `<p>Цель TAP — <strong>${escapeHtml(selected.name)}</strong></p>`
      : '<label>Название игровой системы <input name="name" type="text" required maxlength="120"></label>'}
    ${selected?.rating != null ? `<p>Firewall ${selected.rating}</p>`
      : `<label>${ratingLabel} <input name="rating" type="number" min="0" step="1" required></label>`}
    <label><input name="access" type="checkbox" required> У персонажа уже есть доступ к цели</label>
  </fieldset>`;
  const choices = await foundry.applications.api.DialogV2.wait({
    window: { title: "TAP · Цель атаки" },
    content: fields,
    buttons: [{
      action: "continue", label: "К пулу FFG", default: true,
      callback: (_event, button) => new FormData(button.form),
    }, { action: "cancel", label: "Отмена" }],
    render(_event, dialog) {
      const submit = dialog.element.querySelector('button[data-action="continue"]');
      const form = submit?.form;
      if (!form) return;
      const update = () => { submit.disabled = !form.matches(":valid"); };
      form.addEventListener("input", update);
      update();
    },
    rejectClose: false,
  });
  if (!(choices instanceof FormData)) return null;
  const rating = choices.get("rating");
  const supplied = rating == null || !String(rating).trim() ? null : Number(rating);
  const currentPlan = () => {
    if (!editable()) throw new Error("TAP доступен только для просмотра.");
    const target = token ? readToken() : { kind: "system", name: choices.get("name"), rating: null };
    return planTapAttack(actor, { ...target, rating: target.rating ?? supplied }, choices.has("access"));
  };
  const { DicePoolFFG } = await import(new URL(foundry.utils.getRoute("systems/starwarsffg/modules/dice-pool-ffg.js"),
    window.location.origin));
  const plan = currentPlan();
  const pool = new DicePoolFFG(plan.pool);
  pool.upgrade(plan.upgrades);
  const { target } = plan;
  const ratingName = target.kind === "tap" ? "Firewall" : "Рейтинг защиты";
  const { app } = await game.ffg.DiceHelpers.rollFromData({ actor, token: actor.token, pool, skillName: plan.skillName,
    flavor: `TAP · ${escapeHtml(target.name)} · ${ratingName} ${target.rating}`,
    source: "cyberpunk-tap",
    context: { tap: { action: "hyperCombat", ...target } },
  });
  if (!app) return null;
  const initial = JSON.stringify(plan);
  return { app, token, isCurrent() {
    try { return JSON.stringify(currentPlan()) === initial; } catch { return false; }
  } };
}
