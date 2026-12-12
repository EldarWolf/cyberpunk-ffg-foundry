import assert from "node:assert/strict";
import test from "node:test";
import { physicalItem, snapshot } from "../modules/cyberpunk-ffg-armory/scripts/inventory.mjs";
import { moduleId } from "../modules/cyberpunk-ffg-armory/scripts/profiles.mjs";
import { tapDefinition, tapMount } from "../modules/cyberpunk-ffg-armory/scripts/tap-data.mjs";
import { changeTapMount, planTapChange, setTapProgramActive, tapState } from "../modules/cyberpunk-ffg-armory/scripts/tap-state.mjs";
import { planTapAttack, tapDefenseText, tapTokenTarget } from "../modules/cyberpunk-ffg-armory/scripts/tap-combat.mjs";

const mountPath = `flags.${moduleId}.tapMount`;
const cell = x => ({ surface: "personal", x, y: 0, rotated: false });

function fixture(uuid = "Actor.tap") {
  const items = new Map();
  const actor = { uuid, documentName: "Actor", type: "character", isOwner: true, getFlag() {},
    system: { characteristics: { Brawn: { value: 3 } } },
    items: { get: id => items.get(id), [Symbol.iterator]: () => items.values() },
    writes: [],
    async updateEmbeddedDocuments(_type, updates) {
      this.writes.push(updates);
      return Promise.all(updates.map(update => items.get(update._id).update(update)));
    },
  };
  function gear(id, data, x, type = "gear") {
    const flags = { tap: data, inventory: { w: 1, h: 1, placement: cell(x) } };
    const item = { id, name: id, type, actor, isOwner: true, system: { quantity: { value: 1 } },
      getFlag(_module, key) { return flags[key]; },
      async update(update) {
        for (const [path, value] of Object.entries(update)) {
          if (path === `${mountPath}.active`) flags.tapMount.active = value;
          else if (path.startsWith(`flags.${moduleId}.`)) flags[path.split(".").at(-1)] = value;
        }
        return this;
      } };
    items.set(id, item);
    return item;
  }
  const move = async (item, destination) => {
    const plan = planTapChange(actor, item, destination);
    await changeTapMount(actor, item.id, destination, JSON.stringify(plan.updates));
  };
  return { actor, gear, move };
}

test("equipment and active programs derive TAP statistics from embedded items and the character", async () => {
  const { actor, gear, move } = fixture();
  const device = gear("TAP", { kind: "tap", capacity: 4, firewall: 1, range: "short" }, 0);
  const shield = gear("Firewall", { kind: "firewall", bonus: 2 }, 1);
  const program = gear("Armor", { kind: "module", ams: 3, neuralArmor: 2 }, 2);
  const license = gear("License", { kind: "subscription", ams: 9, neuralArmor: 99 }, 3);
  await move(device, "tap");
  await move(shield, "firewall");
  assert.equal(physicalItem(device), false);
  assert.equal(snapshot(actor).items.has(device.id), false);
  assert.deepEqual(tapDefinition(license), { kind: "subscription" });
  assert.throws(() => planTapChange(actor, license, "core"), /Хранилище/);
  await move(license, "storage");
  await move(program, "core");
  assert.equal(tapState(actor).neuralToughness, 3);
  await setTapProgramActive(actor, program.id, true);
  const { capacity, used, firewallRating, neuralToughness, range } = tapState(actor);
  assert.deepEqual({ capacity, used, firewallRating, neuralToughness, range },
    { capacity: 4, used: 3, firewallRating: 3, neuralToughness: 5, range: "short" });
  assert.equal(Array.from(actor.items).length, 4);
});

test("over-capacity and incompatible mounts reject without writes; unloading reuses or frees the original cell", async () => {
  const { actor, gear, move } = fixture();
  const device = gear("Standard", { kind: "tap", capacity: 4 }, 0);
  const small = gear("Compact", { kind: "tap", capacity: 2 }, 1);
  const three = gear("First", { kind: "program", ams: 3 }, 2);
  const two = gear("Second", { kind: "sprite", ams: 2 }, 3);
  const unrelated = gear("Stock", null, 4);
  await move(device, "tap");
  await move(three, "core");
  assert.throws(() => planTapChange(actor, two, "core"), /Нужно 2 AMS, свободно 1/);
  assert.throws(() => planTapChange(actor, small, "tap"), /высвободи 1 AMS/);
  assert.throws(() => planTapChange(actor, device, "inventory"), /выгрузи 3 AMS/);
  assert.throws(() => planTapChange(actor, two, "storage"), /Ядро/);
  assert.throws(() => planTapChange(actor, unrelated, "firewall"), /не настроены/);
  assert.equal(actor.writes.length, 2);
  const blocker = gear("Blocker", null, 2);
  await move(three, "inventory");
  assert.equal(three.getFlag(moduleId, "inventory").placement, null);
  assert.equal(snapshot(actor).bySurface.get("personal").occupants.find(spot => spot.x === 2).item, blocker);
  await move(two, "core");
  const replacement = planTapChange(actor, small, "tap");
  assert.equal(replacement.returns.length, 1);
  assert.equal(replacement.returns[0].name, device.name);
  await move(small, "tap");
  assert.equal(tapState(actor).used, 2);
  assert.equal(tapState(actor).capacity, 2);
  assert.deepEqual(device.getFlag(moduleId, "inventory").placement, cell(0));
});

test("foreign items, observers, copied mount flags, and stale confirmations cannot change TAP", async () => {
  const { actor, gear, move } = fixture();
  const device = gear("Standard", { kind: "tap", capacity: 4 }, 0);
  const program = gear("Program", { kind: "program", ams: 2 }, 1);
  const other = fixture("Actor.Other");
  const foreign = other.gear("Foreign", { kind: "tap", capacity: 2 }, 0);
  assert.throws(() => planTapChange(actor, foreign, "tap"), /этого персонажа/);
  actor.isOwner = false;
  assert.throws(() => planTapChange(actor, device, "tap"), /этого персонажа/);
  actor.isOwner = true;
  const plan = planTapChange(actor, device, "tap");
  await device.update({ [`flags.${moduleId}.inventory`]: { w: 1, h: 1, placement: cell(2) } });
  await assert.rejects(changeTapMount(actor, device.id, "tap", JSON.stringify(plan.updates)), /изменилось/);
  await move(device, "tap");
  await move(program, "core");
  await foreign.update({ [mountPath]: program.getFlag(moduleId, "tapMount") });
  assert.equal(tapMount(foreign), null);
  assert.equal(physicalItem(foreign), true);
  assert.equal(tapState(actor).used, 2);
});

test("Hyper Combat uses Intellect and the Hyper Combat rank, with difficulty from the target", async () => {
  const { actor, gear, move } = fixture();
  actor.system.characteristics.Intellect = { value: 3 };
  actor.system.skills = {
    Hacking: { label: "Computers (Hacking)", rank: 5 },
    HyperCombat: { label: "Computers (Hyper Combat)", rank: 2, boost: 1 },
  };
  const device = gear("Standard", { kind: "tap", capacity: 4, firewall: 1, range: "engaged" }, 0);
  const firewall = gear("Firewall", { kind: "firewall", bonus: 3 }, 1);
  const system = { kind: "system", name: "Corporate", rating: 4 };
  assert.throws(() => planTapAttack(actor, system, true), /установи TAP/);
  await move(device, "tap");
  assert.throws(() => planTapAttack(actor, system, false), /уже есть доступ/);
  const before = planTapAttack(actor, system, true);
  await move(firewall, "firewall");
  const after = planTapAttack(actor, system, true);
  assert.deepEqual(before, after);
  assert.equal(after.pool.ability, 3);
  assert.equal(after.upgrades, 2);
  assert.equal(after.pool.boost, 1);
  assert.equal(after.pool.difficulty, 4);
  assert.match(tapDefenseText(actor), /Firewall 4.*Отдельного броска/);
  assert.throws(() => planTapAttack(actor, { ...system, rating: null }, true), /рейтинг/);
  assert.throws(() => planTapAttack(actor, { ...system, name: " " }, true), /цель/);
  delete actor.system.skills.HyperCombat;
  assert.throws(() => planTapAttack(actor, system, true), /Hyper Combat/);
  actor.isOwner = false;
  assert.throws(() => planTapAttack(actor, system, true), /только для просмотра/);
});

test("selected TAP uses its current Firewall and never reads an unreadable target's equipment", async () => {
  const { actor } = fixture("Actor.attacker");
  const opponent = fixture("Actor.defender");
  const token = { document: { name: "Defender", uuid: "Scene.test.Token.defender", parent: { id: "test" } },
    isVisible: true, actor: opponent.actor };
  const player = { isGM: false };
  opponent.actor.testUserPermission = () => true;
  assert.throws(() => tapTokenTarget(token, actor, player, "test"), /TAP не установлен/);
  const device = opponent.gear("TAP", { kind: "tap", capacity: 4, firewall: 1 }, 0);
  const firewall = opponent.gear("Firewall", { kind: "firewall", bonus: 2 }, 1);
  await opponent.move(device, "tap");
  await opponent.move(firewall, "firewall");
  assert.equal(tapTokenTarget(token, actor, player, "test").rating, 3);
  await opponent.move(firewall, "inventory");
  assert.equal(tapTokenTarget(token, actor, player, "test").rating, 1);
  opponent.actor.testUserPermission = () => false;
  opponent.actor.items = null;
  assert.equal(tapTokenTarget(token, actor, player, "test").rating, null);
  assert.throws(() => tapTokenTarget({ ...token, isVisible: false }, actor, player, "test"), /видимую цель/);
  assert.throws(() => tapTokenTarget(token, actor, player, "otherScene"), /текущей сцене/);
});
