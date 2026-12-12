import { ammunition, reloadOptions, reloadQuote, reloadWeapon, setAmmoState, unloadWeapon } from "./ammo.mjs";
import { attackFromEquipment, attackWeapon } from "./attack.mjs";
import { effectiveProfile, weaponSprite, weaponVisual } from "./attachments.mjs";
import { augmentData, augmentProvider, externalInstalledImplants } from "./augment-state.mjs";
import { setAugmentInstalled } from "./augments.mjs";
import { cmMigrationId, readLegacy } from "./cm-migration.mjs";
import * as grid from "./grid.mjs";
import { moveItem, physical, physicalItem, snapshot } from "./inventory.mjs";
import { requestLoot, visibleLootSources } from "./loot.mjs";
import { creditsOf } from "./merchant.mjs";
import { activeProfile, magazineFor, moduleId, weaponState } from "./profiles.mjs";
import { armorySchemaVersion, schemaApi } from "./schema.mjs";
import { combatSources, equipItem, equipmentRows, equipmentSlots, loadout, primaryCost, primaryLoadout, readyWeapon,
  selectEquipmentProfile, setPrimaryCapacity, setPrimaryCost } from "./equipment.mjs";
import { importItem, importLibrary, listSources, planLibraryImport, previewIntake } from "./intake.mjs";
import { saveContainer, setContainerOpen } from "./inventory.mjs";
import { consumable, repairReminders, saveConsumable, useConsumable } from "./consumables.mjs";
import { mergeStacks, splitStack } from "./stacks.mjs";
import { qualityCatalog, qualityList } from "./qualities.mjs";
import { saveProfiles } from "./profile-authoring.mjs";
import { fixtureList, inspectFixtures, installFixtures, removeFixtures } from "./qa-fixtures.mjs";
import { publishSelectedTokens, publishStorageMacros } from "./storage-tokens.mjs";

function owned(item) {
  return Boolean(item?.isOwner && (!item.actor || item.actor.isOwner));
}

function visibleSources() {
  return visibleLootSources().map(({ id, name, kind }) => Object.freeze({ id, name, kind }));
}

function ownsWeapon(actor, item) {
  return owned(item) && Boolean(actor?.isOwner && item.actor?.uuid === actor.uuid);
}

function listProfiles(item) {
  return owned(item) ? structuredClone(weaponState(item)?.profiles ?? []) : [];
}

function resolveProfile(actor, item, id) {
  const state = ownsWeapon(actor, item) && weaponState(item);
  if (!state) return null;
  const profile = id ? state.profiles.find(entry => entry.id === id) : activeProfile(state);
  return profile ? structuredClone(effectiveProfile(profile, weaponVisual(item, state).installed)) : null;
}

export function createArmouryApi({ version, core, runtime }) {
  const panel = Object.freeze({
    openPanel(actor, sheet) {
      if (actor?.uuid !== sheet?.actor?.uuid) return;
      return runtime().openPanel?.(sheet);
    },
    toggleAssignedActor: actor => runtime().toggleInventory?.(actor),
  });
  const request = (action, source, actor, fields = {}, id) =>
    requestLoot(action, { ...fields, source, target: actor?.uuid }, id);
  return Object.freeze({
    moduleId,
    version,
    coreVersion: core.version,
    schemaVersion: armorySchemaVersion,
    schema: schemaApi,
    qualities: Object.freeze({ catalog: qualityCatalog, normalize: qualityList }),
    fixtures: Object.freeze({ list: fixtureList, inspect: inspectFixtures, install: installFixtures, remove: removeFixtures }),
    workshop: Object.freeze({ saveProfiles, open: (item, sheet) => runtime().openItemWorkshop?.(item, sheet) }),
    equipment: Object.freeze({ equip: equipItem, loadout: actor => actor?.isOwner ? loadout(actor) : null,
      getPrimaryLoadout: actor => actor?.isOwner ? primaryLoadout(actor) : null,
      getPrimaryCapacity: actor => actor?.isOwner ? primaryLoadout(actor).capacity : null,
      getActiveWeapon: actor => actor?.isOwner ? primaryLoadout(actor).main : null,
      getActiveOffhandWeapon: actor => actor?.isOwner ? primaryLoadout(actor).offhand : null,
      getPrimaryCost: item => owned(item) ? primaryCost(item) : null, readyWeapon, setPrimaryCapacity, setPrimaryCost,
      slotDefinitions: () => equipmentSlots.map(slot => ({ ...slot })),
      getView: actor => actor?.isOwner ? equipmentRows(actor) : [], combatSources, attack: attackFromEquipment }),
    browser: Object.freeze({ listSources }),
    importer: Object.freeze({ preview: previewIntake, import: importItem, planLibrary: planLibraryImport, importLibrary }),
    openPanel: sheet => runtime().openPanel?.(sheet),
    async attackByUuid(uuid) {
      return attackWeapon(await foundry.utils.fromUuid(uuid), { route: "macro" });
    },
    onHotbarDrop: (...args) => runtime().onHotbarDrop?.(...args),
    legacy: Object.freeze({
      read: document => owned(document) ? readLegacy(document) : null,
      migrationId: cmMigrationId,
      plan: document => core.migrations.plan(cmMigrationId, document),
      migrate: document => core.migrations.run(cmMigrationId, document),
    }),
    weapons: Object.freeze({
      isCMWeapon: item => owned(item) && Boolean(weaponState(item)),
      isCMProfilePlatform: item => owned(item) && Boolean(weaponState(item)),
      listProfiles,
      getActiveProfile: (actor, item) => resolveProfile(actor, item),
      setActiveProfile(actor, item, id) {
        if (!ownsWeapon(actor, item)) throw new Error("Профиль оружия недоступен.");
        return selectEquipmentProfile(item, id);
      },
      resolveProfile,
    }),
    dice: Object.freeze({
      rollProfile({ actor, weapon, profileId, upgradeType } = {}) {
        if (!ownsWeapon(actor, weapon)) return;
        return attackWeapon(weapon, { route: "macro", profileId, upgradeType });
      },
    }),
    ammo: Object.freeze({
      definition: item => owned(item) ? structuredClone(ammunition(item)) : null,
      reloadOptions(item) {
        const state = owned(item) && item.actor && weaponState(item);
        const magazine = state && magazineFor(state, activeProfile(state));
        return magazine ? reloadOptions(item, magazine) : [];
      },
      reload: reloadWeapon,
      quote: reloadQuote,
      setState: setAmmoState,
      unload: unloadWeapon,
    }),
    attachments: Object.freeze({
      sprite: item => owned(item) && weaponState(item) ? weaponSprite(weaponVisual(item), undefined, item) : null,
      openWorkbench: item => owned(item) && weaponState(item) ? runtime().openWorkbench?.(item) : null,
    }),
    augmetics: Object.freeze({
      provider: augmentProvider,
      isImplant: item => owned(item) && Boolean(augmentData(item) ?? augmentProvider()?.items?.isAugmetic?.(item)),
      installedImplants: actor => actor?.isOwner
        ? Array.from(new Map([...Array.from(actor.items).filter(item => augmentData(item)?.installed),
          ...externalInstalledImplants(actor)].map(item => [item.uuid, item])).values())
        : [],
      setInstalled: setAugmentInstalled,
    }),
    inventory: Object.freeze({
      panel,
      grid: Object.freeze({ ...grid }),
      index: Object.freeze({ get: actor => actor?.isOwner ? snapshot(actor) : null }),
      physical: Object.freeze({
        isPhysical: item => owned(item) && physicalItem(item),
        get: item => owned(item) ? structuredClone(physical(item)) : null,
      }),
      transfer: Object.freeze({ moveItem }),
      stacks: Object.freeze({ split: splitStack, merge: mergeStacks }),
      containers: Object.freeze({ configure: saveContainer, setOpen: setContainerOpen,
        openWindow: item => runtime().openContainer?.(item) }),
      consumables: Object.freeze({ configuration: consumable, configure: saveConsumable, use: useConsumable, repairReminders }),
      loot: Object.freeze({
        list: () => visibleSources().filter(entry => entry.kind !== "merchant"),
        inspect: (id, actor) => request("inspect", id, actor),
        take: (id, actor, item) => request("take", id, actor, { item }),
        put: (id, actor, item, destination) => request("put", id, actor, { item, destination }),
        arrange: (id, actor, item, destination) => request("arrange", id, actor, { item, destination }),
        pack: (id, actor) => request("pack", id, actor),
        configure: (document, kind, config) => requestLoot("manage", { source: document?.uuid, kind, config }),
        publishSelected: publishSelectedTokens,
        macros: publishStorageMacros,
        open: (actor, id) => runtime().openLootWindow?.(actor, false, id),
      }),
      merchant: Object.freeze({
        list: () => visibleSources().filter(entry => entry.kind === "merchant"),
        inspect: (id, actor) => request("shop", id, actor),
        buy: (id, actor, item, price, { requestId } = {}) => request("buy", id, actor, { item, price }, requestId),
        sell: (id, actor, item, price, { requestId, confirmedEquipped } = {}) =>
          request("sell", id, actor, { item, price, confirmedEquipped }, requestId),
        open: (actor, id) => runtime().openLootWindow?.(actor, true, id),
      }),
      currency: Object.freeze({ balance: actor => actor?.isOwner ? creditsOf(actor) : null }),
    }),
  });
}
