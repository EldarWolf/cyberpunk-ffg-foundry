import { mergeQualities, qualityEffects } from "./qualities.mjs";

const moduleId = "cyberpunk-ffg-armory";
export const qualityProjectionPath = "system.itemmodifier";

export function qualityProjection(item, state, { ready = Boolean(item.system?.equippable?.equipped) } = {}) {
  const installed = state?.workbench?.installed ?? [];
  const active = state?.profiles?.find(profile => profile.id === state.activeId);
  const defs = installed.map(entry => entry.definition).filter(definition =>
    !definition.profileId || definition.profileId === active?.id);
  const qualities = mergeQualities(item.type === "armour" ? state?.armourQualities : active?.qualities,
    [...defs, ...(active?.loaded?.effects ? [active.loaded.effects] : [])]);
  const all = Array.isArray(item.system?.itemmodifier) ? item.system.itemmodifier : [];
  const existing = all.filter(entry => !entry.flags?.[moduleId]?.qualityMirror);
  const marker = entry => entry.flags?.[moduleId]?.qualityMirror;
  const effects = qualityEffects(qualities, existing);
  const values = {};
  if (item.type === "armour") {
    const total = field => defs.reduce((count, definition) => count + (Number(definition[field]) || 0), 0);
    values.soak = { modtype: "Armor Stat", mod: "soak", value: effects.armourSoak + total("soak") };
    values.defence = { modtype: "Armor Stat", mod: "defence",
      value: Math.max(-(item.system?.defence?.value ?? 0), effects.armourDefence + total("defence")) };
    values.encumbrance = { modtype: "Armor Stat", mod: "encumbrance",
      value: Math.max(-(item.system?.encumbrance?.value ?? 0), effects.armourEncumbrance) };
  }
  if (ready && item.type !== "armour") {
    values.melee = { modtype: "Stat", mod: "Defence.Melee", value: effects.meleeDefense };
    values.ranged = { modtype: "Stat", mod: "Defence.Ranged", value: effects.rangedDefense };
  }
  const attributes = Object.fromEntries(Object.entries(values).filter(([, value]) => value.value));
  const nativeNames = new Set(existing.map(entry => entry.name?.toLowerCase()));
  function generated(id, name, rank, attributes = {}) {
    return {
      _id: all.find(entry => marker(entry) === id)?._id ?? foundry.utils.randomID(),
      name, type: "itemmodifier", img: item.img, flags: { [moduleId]: { qualityMirror: id } },
      system: { active: true, type: item.type, rank, description: "", attributes, itemmodifier: [] },
    };
  }
  const mirrors = qualities.filter(quality => !nativeNames.has(quality.name.toLowerCase()))
    .map(quality => generated(quality.id, quality.name, quality.rating ?? 0));
  if (Object.keys(attributes).length) mirrors.push(generated("stats", "Cyberpunk FFG", 1, attributes));
  return [...existing, ...mirrors];
}
