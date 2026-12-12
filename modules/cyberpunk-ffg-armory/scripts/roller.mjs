import { escapeHtml } from "./grid-editor.mjs";
import { moduleId } from "./profiles.mjs";
import { diceTypes, resultTypes } from "./roller-presentation.mjs";

const modes = [
  ["public", "Публично", "publicroll"], ["gm", "Игроку и ГМу", "gmroll"],
  ["blind", "Вслепую, только ГМу", "blindroll"], ["self", "Только себе", "selfroll"],
];
const adjustment = {
  "ability-up": pool => pool.upgrade(1), "ability-down": pool => pool.upgrade(-1),
  "difficulty-up": pool => pool.upgradeDifficulty(1), "difficulty-down": pool => pool.upgradeDifficulty(-1),
};

export async function newPool(data) {
  const path = foundry.utils.getRoute("systems/starwarsffg/modules/dice-pool-ffg.js");
  const { DicePoolFFG } = await import(new URL(path, window.location.origin));
  return new DicePoolFFG(data);
}

function stepper(id, label, { icon, fixed = false } = {}) {
  const kind = fixed ? "fixed" : "dice";
  return `<div class="cp-roller-row" data-kind="${kind}">
    ${icon ? `<img alt="" src="${escapeHtml(icon)}">` : ""}
    <span>${label}</span>
    <div class="cp-roller-stepper">
      <button type="button" data-step="-1" data-for="${id}" aria-label="Убавить · ${label}">−</button>
      <input type="number" step="1" ${fixed ? "" : 'min="0"'} name="${id}" aria-label="${label}">
      <button type="button" data-step="1" data-for="${id}" aria-label="Добавить · ${label}">+</button>
    </div>
  </div>`;
}

export async function collectRoll({ title, pool, subtitle, showVisibility = true }) {
  const activeDice = diceTypes.filter(([id]) => id !== "force" || pool.force || game.settings.get("starwarsffg", "enableForceDie"));
  const fields = [...activeDice, ...resultTypes].map(([id]) => id);
  const start = Object.fromEntries(fields.map(id => [id, Number(pool[id]) || 0]));
  const initialMode = game.settings.get("core", "messageMode");
  const work = await newPool(start);
  work.remsetback = pool.remsetback;
  const content = `<div class="cp-roller">
    ${subtitle ? `<p class="cp-roller-context">${escapeHtml(subtitle)}</p>` : ""}
    <section aria-label="Кубики"><div class="cp-roller-section"><h2>Кубики</h2><output data-pool-total aria-live="polite"></output></div>
      <div class="cp-roller-dice">${activeDice.map(([id, label, native]) =>
        stepper(id, label, { icon: CONFIG.FFG[`${native}_ICON`] })).join("")}</div></section>
    <section class="cp-roller-upgrades" aria-label="Преобразование пула">
      <div><span>Способность</span><button type="button" data-adjust="ability-up" aria-label="Повысить способность">↑</button>
        <button type="button" data-adjust="ability-down" aria-label="Понизить способность">↓</button></div>
      <div><span>Сложность</span><button type="button" data-adjust="difficulty-up" aria-label="Повысить сложность">↑</button>
        <button type="button" data-adjust="difficulty-down" aria-label="Понизить сложность">↓</button></div>
    </section>
    <details class="cp-roller-fixed"><summary>Фиксированные символы</summary>
      <div>${resultTypes.map(([id, label]) => stepper(id, label, { fixed: true })).join("")}</div>
    </details>
    <div class="cp-roller-settings">
      ${showVisibility ? `<label>Видимость <select name="visibility">${modes.map(([id, label]) =>
        `<option value="${id}" ${id === initialMode ? "selected" : ""}>${label}</option>`).join("")}</select></label>` : ""}
      <div><button type="button" data-restore>Вернуть исходный</button><button type="button" data-clear>Очистить</button></div>
    </div>
  </div>`;

  return foundry.applications.api.DialogV2.wait({
    classes: ["cp-roller-window"], position: { width: 540 }, window: { title: `Пул FFG · ${title}` },
    content, rejectClose: false,
    buttons: [
      { action: "cancel", label: "Отмена" },
      { action: "roll", label: "Бросить", default: true, callback: (_event, button) => {
        const mode = new FormData(button.form).get("visibility");
        return { pool: work, rollMode: modes.find(([id]) => id === mode)?.[2] ?? "publicroll" };
      } },
    ],
    render(_event, dialog) {
      const root = dialog.element;
      const controls = new Map(fields.map(id => [id, root.querySelector(`input[name="${id}"]`)]));
      const submit = root.querySelector('button[data-action="roll"]');
      const updateTotal = () => {
        const total = activeDice.reduce((sum, [id]) => sum + work[id], 0);
        const removed = game.settings.get("starwarsffg", "ApplyRemoveSetbackMods") ? Math.min(work.setback, work.remsetback) : 0;
        root.querySelector("[data-pool-total]").textContent = removed ? `${total - removed} · снято помех: ${removed}` : total;
        submit.disabled = !work.renderDiceExpression();
      };
      const sync = () => {
        for (const [id, input] of controls) input.value = work[id];
        updateTotal();
      };
      for (const [id, input] of controls) {
        input.addEventListener("input", () => {
          const value = input.value === "" ? 0 : input.valueAsNumber;
          if (Number.isSafeInteger(value) && input.validity.valid) work[id] = value;
          updateTotal();
        });
        input.addEventListener("change", sync);
      }
      root.querySelector(".cp-roller").addEventListener("click", event => {
        const button = event.target.closest("button");
        if (!button) return;
        if (button.dataset.step) {
          const input = controls.get(button.dataset.for);
          const value = work[input.name] + Number(button.dataset.step);
          if (Number.isSafeInteger(value) && (input.min === "" || value >= 0)) work[input.name] = value;
        } else if (button.dataset.adjust) adjustment[button.dataset.adjust](work);
        else if (button.hasAttribute("data-restore")) Object.assign(work, start);
        else if (button.hasAttribute("data-clear")) fields.forEach(id => { work[id] = 0; });
        sync();
      });
      sync();
    },
  });
}

export async function rollSimple({ title, pool, actor, data, skillName, flavor, sound, source,
  subtitle = actor?.name, cardDetails, verify, speaker }) {
  const draft = await collectRoll({ title, pool, subtitle });
  if (!draft?.pool) return;
  if (verify) await verify();
  else if (actor && !actor.isOwner) return;
  const edited = draft.pool;
  const roll = new game.ffg.RollFFG(edited.renderDiceExpression(), {}, edited, flavor);
  const effects = source === "skill"
    ? actor?.effects?.filter(effect => effect.system?.duration === "once").map(effect => effect.id) : null;
  const contract = skillName ? game.ffg.DiceHelpers.buildRollContract({ rollData: data, pool: edited,
    skillName, item: {}, flavor, sound }) : null;
  if (verify) {
    await roll.evaluate();
    await verify();
  }
  const message = await roll.toMessage({
    user: game.user.id,
    speaker: speaker ?? ChatMessage.getSpeaker({ actor, token: actor?.token }),
    flags: {
      [moduleId]: { rollCard: { ...cardDetails, title, source } },
      ...(contract ? { starwarsffg: { roll: contract } } : {}),
    },
  }, { rollMode: draft.rollMode });
  if (message && effects?.length) {
    const valid = effects.filter(id => actor.effects.get(id)?.system?.duration === "once");
    if (valid.length) await actor.deleteEmbeddedDocuments("ActiveEffect", valid);
  }
  if (message && sound) AudioHelper.play({ src: sound }, true);
  return message;
}

export function registerRoller() {
  const helpers = game.ffg.DiceHelpers;
  const nativeSkill = helpers.rollSkill;
  // Only actor-sheet skills take this route. Item, journal, TAP and API
  // callers still resolve to the original builder at their normal entry points.
  helpers.rollSkill = function (sheet, ...args) {
    if (!sheet.actor?.isOwner) return nativeSkill.call(this, sheet, ...args);
    class SkillRoll extends helpers {
      static displayRollDialog(data, pool, description, skillName, item, flavor, sound) {
        if (!skillName || item?.type || item?.id || item?._id) {
          return super.displayRollDialog(data, pool, description, skillName, item, flavor, sound);
        }
        return rollSimple({ title: game.i18n.localize(skillName), pool, actor: sheet.actor,
          data, skillName, flavor, sound, source: "skill" });
      }
    }
    return nativeSkill.call(SkillRoll, sheet, ...args);
  };
  const wireFreeRoll = (root = document) => {
    let button = root.querySelector?.("#ffgChatRoll") ?? document.getElementById("ffgChatRoll");
    if (!button) {
      const modes = root.querySelector?.("#message-modes") ?? document.getElementById("message-modes");
      if (!modes) return;
      button = document.createElement("button");
      button.id = "ffgChatRoll";
      button.type = "button";
      button.className = "ui-control icon fa-solid fa-dice-d20";
      modes.append(button);
    }
    if (button.dataset.cpFreeRoll) return;
    button.dataset.cpFreeRoll = "true";
    button.setAttribute("aria-label", "Свободный бросок FFG");
    button.dataset.tooltip = "Свободный бросок FFG";
    button.onclick = async () => {
      try {
        await rollSimple({ title: "Свободный бросок", pool: await newPool(), source: "free" });
      } catch (error) {
        ui.notifications.error(error.message);
      }
    };
  };
  Hooks.on("renderChatInput", (_app, html) => wireFreeRoll(html?.[0] ?? html ?? document));
  wireFreeRoll();
}
