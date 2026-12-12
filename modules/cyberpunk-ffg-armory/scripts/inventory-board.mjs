import { ammunition } from "./ammo.mjs";
import { gridArt, inventorySprite } from "./inventory-art.mjs";
import { activeProfile, magazineFor, moduleId, weaponState } from "./profiles.mjs";
import { displayTrack, maskCells, maskStyle, pockets } from "./grid.mjs";
import { physical, snapshot } from "./inventory.mjs";
import { accessToSurface, personalSurface } from "./containers.mjs";
import { combatSources, equipmentRows, primaryCost, primaryLoadout, primarySlotCards, slotOf } from "./equipment.mjs";
import { storageSurfaceId } from "./storage.mjs";

export function itemView(item) {
  const data = physical(item);
  const state = weaponState(item);
  const profile = state && activeProfile(state);
  const magazine = profile && magazineFor(state, profile);
  const quantity = item.system?.quantity?.value;
  const sprite = inventorySprite(item);
  return {
    id: item.id, name: item.name, img: item.img, rotated: Boolean(data.placement?.rotated),
    badge: magazine ? `${profile.loaded?.rounds ?? 0}/${magazine.capacity}`
      : quantity > 1 || ammunition(item) ? `${quantity ?? 0}` : null,
    sprite, fitSprite: sprite && (sprite.composition || sprite.layers.length > 0 || sprite.baseImage !== item.img),
  };
}

export function surfaceView(surface, state, { compact = false, grouped = false } = {}) {
  const access = accessToSurface(state, surface);
  const unavailable = maskCells(surface, "0");
  const used = compact && access.allowed ? surface.occupants.reduce((total, entry) =>
    total + (entry.mask ? maskCells(entry).length : entry.w * entry.h), 0) : null;
  return {
    id: surface.id,
    label: surface.label,
    shortLabel: grouped && surface.section?.label ? surface.section.label : surface.label,
    capacity: used === null ? null : { used, total: surface.w * surface.h - unavailable.length },
    columns: surface.w,
    rows: surface.h,
    style: `--grid-w:${surface.w}; --grid-h:${surface.h}`,
    titled: Boolean(surface.item) || surface.id === personalSurface.id,
    blocked: !access.allowed,
    accessTier: access.tier,
    activeCells: unavailable.length ? maskCells(surface).map(({ x, y }) => `--row:${y + 1}; --column:${x + 1}`) : [],
    items: surface.occupants.map(entry => {
      const tile = itemView(entry.item);
      return { ...tile, masked: Boolean(entry.mask), art: gridArt(entry.item, state.physical.get(entry.id), tile.sprite),
        style: `${displayTrack(entry)};${maskStyle(entry)}` };
    }),
  };
}

const slotLabels = { primary: "Primary · 1", offhand: "Primary · 2", holster: "Secondary", melee: "Ближнее",
  armour: "Броня", backpack: "Рюкзак" };
const bodySlotArt = {
  head: "head", face: "face", underlay: "underlay", armour: "armor", rig: "rig", backpack: "backpack",
};
const bodySlotIds = Object.keys(bodySlotArt);
const slotArtwork = name => `modules/${moduleId}/assets/kontur-01/${name}.svg`;
function handView(item, label, channel) {
  const state = weaponState(item);
  const profile = state && activeProfile(state);
  const magazine = profile && magazineFor(state, profile);
  const ammo = magazine?.tracking === "narrative" ? (profile.loaded ? "Заряжено" : "Разряжено")
    : magazine ? `${profile.loaded?.rounds ?? 0}/${magazine.capacity}` : null;
  return { label, channel, name: item?.name, profile: profile?.label ?? item?.system?.skill?.value, ammo };
}

export function inventoryBoardView(actor, { editable = false, acceptDrops = editable, state = snapshot(actor) } = {}) {
  const inventory = state;
  const combat = combatSources(actor);
  const viewSurface = (surface, grouped = false) => surfaceView(surface, inventory, { compact: true, grouped });
  const pocketViews = pockets.map(pocket => viewSurface(inventory.bySurface.get(pocket.id)));
  const pocketGroups = [{ isPockets: true, label: "Карманы", surfaces: pocketViews,
    capacity: { used: pocketViews.filter(pocket => pocket.items.length).length, total: pocketViews.length } }];
  const groups = [];
  const storage = inventory.bySurface.get(storageSurfaceId);
  if (storage) groups.push({ label: storage.label, surfaces: [viewSurface(storage)] });
  for (const [id, label] of [["rig", "Разгрузка"], ["backpack", "Рюкзак"]]) {
    const worn = [...inventory.containers.values()].find(([surface]) => slotOf(surface.item) === id && physical(surface.item).worn);
    if (worn) groups.push({ label: worn.length > 1 ? label : null,
      surfaces: worn.map(surface => viewSurface(surface, worn.length > 1)) });
  }
  const personal = inventory.bySurface.get(personalSurface.id);
  if (personal) groups.push({ surfaces: [viewSurface(personal)] });
  const looseBags = [...inventory.containers.values()].map(([{ item }]) => item)
    .filter(item => physical(item).backpack && !slotOf(item) && !physical(item).placement);
  const primary = primaryLoadout(actor);
  const equipment = equipmentRows(actor);
  const viewSlot = ({ item, id, label, joined, noDrop }) => ({
    id, label: joined ? label : slotLabels[id] ?? label, item: item && itemView(item), joined, noDrop,
  });
  const loose = [...inventory.loose, ...looseBags].map(itemView);
  const defaultWeapon = combat[0]?.item;
  return {
    groups, pocketGroups, loose,
    actorUuid: editable ? actor.uuid : null,
    silhouette: `modules/${moduleId}/assets/augment/anatomy.png`,
    bodySlots: bodySlotIds.map(id => ({ ...viewSlot(equipment.find(row => row.id === id)), glyphArt: slotArtwork(bodySlotArt[id]) })),
    weaponSlots: primarySlotCards(equipment.filter(row => !bodySlotIds.includes(row.id)))
      .map(row => ({ ...viewSlot(row), glyphArt: row.id === "melee" ? "icons/svg/sword.svg"
        : slotArtwork(row.id === "holster" ? "secondary" : "primary") })),
    primary: { used: primary.used, capacity: primary.capacity },
    hands: primary.main && primaryCost(primary.main) === 2 ? [handView(primary.main, "Обе руки", "primary")]
      : [handView(primary.main, "Основная", "primary"), handView(primary.offhand, "Вторая", "offhand")],
    canConfigurePrimary: game.user.isGM,
    readySource: defaultWeapon?.name,
    showAttackSource: defaultWeapon && defaultWeapon !== primary.main && defaultWeapon !== primary.offhand,
    hasMeleeSource: combat.some(entry => entry.channel === "melee"),
    editable, acceptDrops,
  };
}
