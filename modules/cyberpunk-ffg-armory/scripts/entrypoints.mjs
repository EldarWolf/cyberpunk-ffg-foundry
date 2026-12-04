import { attackWeapon } from "./attack.mjs";
import { moduleId, weaponState } from "./profiles.mjs";

async function assignMacro(item, slot) {
  const command = `await game.modules.get("${moduleId}").api.attackByUuid(${JSON.stringify(item.uuid)});`;
  const macro = game.macros.find(entry => entry.command === command && entry.isOwner) ?? await Macro.create({
    name: `Атака · ${item.name}`,
    type: "script",
    img: item.img,
    command,
  });
  if (macro) await game.user.assignHotbarMacro(macro, slot);
}

export function installAttackRoutes() {
  const helpers = game.ffg.DiceHelpers;
  const standardSheetRoll = helpers.rollSkill;
  helpers.rollSkill = function (sheet, event, upgradeType, ...args) {
    const id = event.target?.closest?.("[data-item-id]")?.dataset.itemId;
    const item = id ? sheet.actor?.items.get(id) : null;
    if (weaponState(item)) return attackWeapon(item, { route: "sheet", upgradeType });
    return standardSheetRoll.call(this, sheet, event, upgradeType, ...args);
  };

  const standardMacroRoll = helpers.rollItem;
  helpers.rollItem = function (itemId, actorId, ...args) {
    const item = game.actors.get(actorId)?.items.get(itemId);
    if (weaponState(item)) return attackWeapon(item, { route: "macro" });
    return standardMacroRoll.call(this, itemId, actorId, ...args);
  };

  return {
    onHotbarDrop(data, slot) {
      const dragged = data.type === "Transfer" ? data.nativeData : data;
      if (dragged?.type !== "Item" || typeof dragged.uuid !== "string") return;
      const item = foundry.utils.fromUuidSync(dragged.uuid);
      if (!weaponState(item)) return;
      void assignMacro(item, slot).catch(error => ui.notifications.error(error.message));
      return false;
    },
  };
}
