import { effectiveProfile, weaponVisual } from "./attachments.mjs";
import { requireInventoryAccess, writeInventory } from "./inventory.mjs";
import { activeProfile, magazineFor, makeShot, moduleId, spendShot, weaponState } from "./profiles.mjs";
import { consumable, planUse } from "./consumables.mjs";
import { qualityEffects } from "./qualities.mjs";
import { qualityProjection, qualityProjectionPath } from "./native-projection.mjs";
import { augmentData } from "./augment-state.mjs";
import { backpackPending } from "./ammo-reserve.mjs";
import { combatSources, equipmentReady } from "./equipment.mjs";

const inFlight = new Set();
const statePath = `flags.${moduleId}.weapon`;

function html(value) {
  const element = document.createElement("span");
  element.textContent = String(value);
  return element.innerHTML;
}

const ranges = ["Engaged", "Short", "Medium", "Long", "Extreme"];

export async function attackFromEquipment(actor, channel) {
  if (!actor?.isOwner) return;
  const sources = combatSources(actor);
  const source = channel ? sources.find(entry => entry.channel === channel) : sources[0];
  if (source && weaponState(source.item)) return attackWeapon(source.item, { route: "panel" });
  if (!source && channel && channel !== "melee") return;
  const item = source?.item;
  const name = item?.system.skill?.value ?? "Brawl";
  const skill = actor.system.skills?.[name];
  const characteristic = actor.system.characteristics?.[skill?.characteristic];
  if (!skill || !characteristic) throw new Error(`У ${actor.name} отсутствует навык ${name}.`);
  const helpers = game.ffg.DiceHelpers;
  const status = item ? helpers.getWeaponStatus(item) : { setback: 0, difficulty: 0 };
  if (!status) throw new Error("Оружие слишком сильно повреждено.");
  const { DicePoolFFG } = await import(new URL(foundry.utils.getRoute("systems/starwarsffg/modules/dice-pool-ffg.js"),
    window.location.origin));
  const defense = helpers.getDefenseDice({ ...skill, value: name }, item ?? { type: "weapon" }) ?? 0;
  const pool = new DicePoolFFG({ ...skill, ability: Math.max(characteristic.value, skill.rank),
    setback: (skill.setback ?? 0) + status.setback + defense, difficulty: 2 + status.difficulty });
  pool.upgrade(Math.min(characteristic.value, skill.rank) + (pool.upgrades ?? 0));
  return helpers.rollFromData({ actor, token: actor.token, pool: item ? await helpers.getModifiers(pool, item) : pool,
    item, skillName: skill.label ?? name, source: "sheet" });
}

export function rangeDifficulty(skill, band) {
  const index = ranges.indexOf(band);
  if (index < 0) throw new Error("Выбери дистанцию FFG.");
  if (/(melee|brawl|lightsaber)/i.test(skill)) {
    if (index !== 0) throw new Error("Атака ближнего боя требует дистанцию Engaged.");
    return 2;
  }
  if (!index) return /heavy/i.test(skill) ? 3 : 2;
  return index;
}

function damageFromCharacteristic(actor, profile) {
  if (!profile.damageCharacteristic) return 0;
  const identity = profile.damageCharacteristic.toLowerCase();
  const result = Object.entries(actor.system.characteristics ?? {}).find(([key, characteristic]) =>
    [key, characteristic.label, characteristic.name].some(value => String(value ?? "").toLowerCase() === identity));
  if (!result || !Number.isFinite(Number(result[1].value))) throw new Error("Характеристика профиля отсутствует.");
  return Number(result[1].value);
}

async function buildPool(actor, item, profile, upgradeType, band) {
  const skill = actor.system.skills?.[profile.skill];
  const characteristic = actor.system.characteristics?.[skill?.characteristic];
  if (!skill || !characteristic) throw new Error(`У ${actor.name} отсутствует навык ${profile.skill}.`);

  const path = foundry.utils.getRoute("systems/starwarsffg/modules/dice-pool-ffg.js");
  const { DicePoolFFG } = await import(new URL(path, window.location.origin));
  const helpers = game.ffg.DiceHelpers;
  const status = helpers.getWeaponStatus(item);
  if (!status) throw new Error("Оружие слишком сильно повреждено.");
  const defense = helpers.getDefenseDice({ ...skill, value: profile.skill }, item) ?? 0;
  const qualities = qualityEffects(profile.qualities, item.system?.itemmodifier);
  const ammo = profile.loaded?.effects?.addPool;
  const pool = new DicePoolFFG({
    ...skill,
    ability: Math.max(characteristic.value, skill.rank),
    boost: Math.max(0, (skill.boost ?? 0) + profile.attachmentBoost + qualities.boost + (ammo?.boost ?? 0)),
    setback: Math.max(0, (skill.setback ?? 0) + status.setback + defense + profile.attachmentSetback + qualities.setback + (ammo?.setback ?? 0)),
    advantage: (skill.advantage ?? 0) + qualities.advantage,
    threat: (skill.threat ?? 0) + qualities.threat,
    difficulty: rangeDifficulty(profile.skill, band) + status.difficulty,
  });
  pool.upgrade(Math.min(characteristic.value, skill.rank) + (pool.upgrades ?? 0));
  if (upgradeType === "ability") pool.upgrade();
  if (upgradeType === "difficulty") pool.upgradeDifficulty();
  if (ammo?.upgradeAbility > 0) pool.upgrade(ammo.upgradeAbility);
  if (ammo?.upgradeDifficulty > 0) pool.upgradeDifficulty(ammo.upgradeDifficulty);
  return { pool: new DicePoolFFG(await helpers.getModifiers(pool, item)), defense, qualities };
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

async function commitResult(item, current, next, message, attackId, consumption) {
  if (consumption) {
    const update = next === current ? consumption : { ...consumption, [statePath]: next };
    const [, messages] = await foundry.documents.modifyBatch([
      { action: "update", documentName: "Item", parent: item.actor, updates: [update] },
      { action: "create", documentName: "ChatMessage", data: [message] },
    ]);
    return messages?.[0];
  }
  if (current === next) return ChatMessage.create(message);

  if (foundry.documents.modifyBatch && !item.actor.isToken) {
    const [, messages] = await foundry.documents.modifyBatch([
      { action: "update", documentName: "Item", parent: item.actor, updates: [{ _id: item.id, [statePath]: next }] },
      { action: "create", documentName: "ChatMessage", data: [message] },
    ]);
    return messages[0];
  }

  const ready = equipmentReady(item);
  await item.update({ [statePath]: next, [qualityProjectionPath]: qualityProjection(item, next, { ready }) });
  try {
    return await ChatMessage.create(message);
  } catch (error) {
    const created = game.messages.find(entry => entry.getFlag(moduleId, "result")?.attackId === attackId);
    if (created) return created;
    if (weaponState(item)?.lastAttackId === attackId) {
      await item.update({ [statePath]: current, [qualityProjectionPath]: qualityProjection(item, current, { ready }) });
    }
    throw error;
  }
}

export async function attackWeapon(item, { route = "panel", upgradeType, profileId } = {}) {
  const initial = weaponState(item);
  if (!initial || !item.actor || !item.isOwner || inFlight.has(item.uuid)) return;
  const chooseProfile = state => profileId ? state.profiles.find(entry => entry.id === profileId) : activeProfile(state);
  const profile = chooseProfile(initial);
  if (!profile) return;
  inFlight.add(item.uuid);
  try {
    if (augmentData(item) && !augmentData(item).installed) throw new Error("Сначала установи аугмент.");
    const magazine = magazineFor(initial, profile);
    if (backpackPending(profile.loaded, game.time.worldTime)) {
      throw new Error(`Backpack: осталось ${Math.ceil(profile.loaded.backpack.readyAt - game.time.worldTime)} сек. игрового времени.`);
    }
    if (profile.ammoState === "jammed" || profile.ammoState === "depleted") {
      ui.notifications.warn(profile.ammoState === "jammed" ? "Сначала устрани задержку оружия." : "Боеприпасы израсходованы.");
      return;
    }
    if ((profile.loaded || magazine) && (profile.loaded?.rounds ?? 0) < (magazine?.consumePerShot ?? 1)) {
      ui.notifications.warn("В выбранном профиле закончились боеприпасы.");
      return;
    }
    requireInventoryAccess(item);
    const config = consumable(item);
    const plannedQuantity = config?.mode === "attack" ? Number(item.system.quantity?.value) : null;
    if (plannedQuantity !== null && plannedQuantity < config.units) throw new Error("Расходник закончился.");
    const effective = effectiveProfile(profile, weaponVisual(item, initial).installed);
    const melee = /(melee|brawl|lightsaber)/i.test(profile.skill);
    const max = melee ? 0 : (ranges.findIndex(band => band.toLowerCase() === String(profile.range ?? "").toLowerCase()));
    const bands = ranges.slice(0, max === -1 ? ranges.length : max + 1);
    const defaultBand = bands[Math.min(2, bands.length - 1)];
    const preview = await buildPool(item.actor, item, effective, upgradeType, defaultBand);
    const selectedBand = await foundry.applications.api.DialogV2.confirm({
      window: { title: `Атака · ${item.name}` },
      content: `<p><strong>${html(profile.label)}</strong> · ${html(profile.skill)}</p>
        <p>Пул на ${defaultBand}: ${html(preview.pool.renderDiceExpression())} · защита цели: ${preview.defense}</p>
        <label>Дистанция FFG <select name="range">${bands.map(band => `<option value="${band}" ${band === defaultBand ? "selected" : ""}>${band}</option>`).join("")}</select></label>`,
      yes: { label: "Бросить", callback: (_event, button) => new FormData(button.form).get("range") ?? defaultBand },
      no: { label: "Отмена", callback: () => false },
      rejectClose: false,
    });
    if (!bands.includes(selectedBand)) return;

    return await writeInventory(async () => {
      const current = weaponState(item);
      const selected = current && chooseProfile(current);
      if (backpackPending(selected?.loaded, game.time.worldTime)) throw new Error("Перезарядка Backpack ещё не закончена.");
      const currentProfile = selected && effectiveProfile(selected, weaponVisual(item, current).installed);
      if (!item.actor.items.has(item.id) || JSON.stringify(currentProfile) !== JSON.stringify(effective)) {
        ui.notifications.warn("Профиль или обвесы изменились. Открой атаку заново.");
        return;
      }
      const attackId = foundry.utils.randomID();
      const { pool, defense, qualities } = await buildPool(item.actor, item, currentProfile, upgradeType, selectedBand);
      const consumption = plannedQuantity === null ? null
        : planUse(item, { mode: "attack", id: attackId, expected: plannedQuantity })[0].updates[0];
      const roll = await new game.ffg.RollFFG(pool.renderDiceExpression(), {}, pool).evaluate();
      const resolved = { ...effective, damage: effective.damage + damageFromCharacteristic(item.actor, effective)
        + qualities.damage, critical: Math.max(0, effective.critical + (effective.loaded?.effects?.crit ?? 0)) };
      const shot = { ...makeShot(resolved, roll.ffg), attachments: effective.attachmentNames,
        qualities: effective.qualities, despair: roll.ffg.despair ?? 0, range: selectedBand,
        ...(profile.loaded?.backpack ? { backpackLoadId: profile.loaded.backpack.id } : {}) };
      const next = spendShot(current, profile, attackId);
      const remaining = chooseProfile(next).loaded?.rounds ?? null;
      const chat = await roll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: item.actor, token: item.actor.token }),
        content: cardHtml(item, shot, remaining, route, defense),
        flags: { [moduleId]: { result: { ...shot, attackId, itemUuid: item.uuid, route, defense, remaining } } },
      }, { create: false });
      return commitResult(item, current, next, chat.toObject(), attackId, consumption);
    });
  } catch (error) {
    console.error("Cyberpunk FFG Armory | Attack failed", error);
    ui.notifications.error(error.message);
  } finally {
    inFlight.delete(item.uuid);
  }
}
