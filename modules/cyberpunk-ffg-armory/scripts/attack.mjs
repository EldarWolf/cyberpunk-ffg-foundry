import { effectiveProfile, weaponVisual } from "./attachments.mjs";
import { writeInventory } from "./inventory.mjs";
import { activeProfile, magazineFor, makeShot, moduleId, spendShot, weaponState } from "./profiles.mjs";

const inFlight = new Set();
const statePath = `flags.${moduleId}.weapon`;

function html(value) {
  const element = document.createElement("span");
  element.textContent = String(value);
  return element.innerHTML;
}

async function buildPool(actor, item, profile, upgradeType) {
  const skill = actor.system.skills?.[profile.skill];
  const characteristic = actor.system.characteristics?.[skill?.characteristic];
  if (!skill || !characteristic) throw new Error(`У ${actor.name} отсутствует навык ${profile.skill}.`);

  const path = foundry.utils.getRoute("systems/starwarsffg/modules/dice-pool-ffg.js");
  const { DicePoolFFG } = await import(new URL(path, window.location.origin));
  const helpers = game.ffg.DiceHelpers;
  const status = helpers.getWeaponStatus(item);
  if (!status) throw new Error("Оружие слишком сильно повреждено.");
  const defense = helpers.getDefenseDice({ ...skill, value: profile.skill }, item) ?? 0;
  const pool = new DicePoolFFG({
    ...skill,
    ability: Math.max(characteristic.value, skill.rank),
    boost: Math.max(0, (skill.boost ?? 0) + profile.attachmentBoost),
    setback: Math.max(0, (skill.setback ?? 0) + status.setback + defense + profile.attachmentSetback),
    difficulty: 2 + status.difficulty,
  });
  pool.upgrade(Math.min(characteristic.value, skill.rank) + (pool.upgrades ?? 0));
  if (upgradeType === "ability") pool.upgrade();
  if (upgradeType === "difficulty") pool.upgradeDifficulty();
  return { pool: new DicePoolFFG(await helpers.getModifiers(pool, item)), defense };
}

function cardHtml(item, shot, remaining, route, defense) {
  const damage = shot.damage === null ? "Промах" : `Урон: ${shot.damage}`;
  const rounds = remaining === null ? "" : `<p>Осталось боеприпасов: ${remaining}</p>`;
  const attachments = shot.attachments?.length ? `<p>Обвесы: ${shot.attachments.map(html).join(", ")}</p>` : "";
  return `<section class="cp-ffg-result" data-route="${html(route)}" data-defense="${defense}"><h3>${html(item.name)} · ${html(shot.label)}</h3>
    <p>${html(shot.skill)}${shot.ammunition ? ` · ${html(shot.ammunition)}` : ""}</p>
    <p><strong>${damage}</strong> · базовый урон ${shot.baseDamage} · успехи ${shot.successes} · крит ${shot.critical}</p>
    ${attachments}${rounds}</section>`;
}

async function commitResult(item, current, next, message, attackId) {
  if (current === next) return ChatMessage.create(message);

  if (foundry.documents.modifyBatch && !item.actor.isToken) {
    const [, messages] = await foundry.documents.modifyBatch([
      { action: "update", documentName: "Item", parent: item.actor, updates: [{ _id: item.id, [statePath]: next }] },
      { action: "create", documentName: "ChatMessage", data: [message] },
    ]);
    return messages[0];
  }

  await item.update({ [statePath]: next });
  try {
    return await ChatMessage.create(message);
  } catch (error) {
    const created = game.messages.find(entry => entry.getFlag(moduleId, "result")?.attackId === attackId);
    if (created) return created;
    if (weaponState(item)?.lastAttackId === attackId) await item.update({ [statePath]: current });
    throw error;
  }
}

export async function attackWeapon(item, { route = "panel", upgradeType } = {}) {
  const initial = weaponState(item);
  if (!initial || !item.actor || !item.isOwner || inFlight.has(item.uuid)) return;
  inFlight.add(item.uuid);
  try {
    const profile = activeProfile(initial);
    if ((profile.loaded || magazineFor(initial, profile)) && !(profile.loaded?.rounds > 0)) {
      ui.notifications.warn("В выбранном профиле закончились боеприпасы.");
      return;
    }
    const effective = effectiveProfile(profile, weaponVisual(item, initial).installed);
    const { pool, defense } = await buildPool(item.actor, item, effective, upgradeType);
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: `Атака · ${item.name}` },
      content: `<p><strong>${html(profile.label)}</strong> · ${html(profile.skill)}</p>
        <p>Пул: ${html(pool.renderDiceExpression())} · защита цели: ${defense}</p>`,
      yes: { label: "Бросить", callback: () => true },
      no: { label: "Отмена", callback: () => false },
      rejectClose: false,
    });
    if (!confirmed) return;

    return await writeInventory(async () => {
      const current = weaponState(item);
      const currentProfile = current && effectiveProfile(activeProfile(current), weaponVisual(item, current).installed);
      if (!item.actor.items.has(item.id) || JSON.stringify(currentProfile) !== JSON.stringify(effective)) {
        ui.notifications.warn("Профиль или обвесы изменились. Открой атаку заново.");
        return;
      }
      const attackId = foundry.utils.randomID();
      const roll = await new game.ffg.RollFFG(pool.renderDiceExpression(), {}, pool).evaluate();
      const shot = { ...makeShot(effective, roll.ffg), attachments: effective.attachmentNames };
      const next = spendShot(current, profile, attackId);
      const remaining = activeProfile(next).loaded?.rounds ?? null;
      const chat = await roll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: item.actor, token: item.actor.token }),
        content: cardHtml(item, shot, remaining, route, defense),
        flags: { [moduleId]: { result: { ...shot, attackId, itemUuid: item.uuid, route, defense, remaining } } },
      }, { create: false });
      return commitResult(item, current, next, chat.toObject(), attackId);
    });
  } catch (error) {
    console.error("Cyberpunk FFG Armory | Attack failed", error);
    ui.notifications.error(error.message);
  } finally {
    inFlight.delete(item.uuid);
  }
}
