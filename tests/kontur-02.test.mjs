import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { augmentView } from "../modules/cyberpunk-ffg-armory/scripts/augment-window.mjs";
import { tapMemoryDisplay } from "../modules/cyberpunk-ffg-armory/scripts/tap-window.mjs";

test("the anatomy uses one now distinct asset per zone and keeps the character's sides", () => {
  const { zones } = augmentView({ items: [] }, false);
  assert.equal(zones.length, 12);
  for (const zone of zones) {
    assert.ok(zone.glyphArt.endsWith(`/anatomy/${zone.id}.svg`));
    const asset = readFileSync(new URL(`../${zone.glyphArt}`, import.meta.url), "utf8");
    assert.match(asset, /viewBox="0 0 32 32"/);
  }
  for (const limb of ["Arm", "Leg"]) {
    const left = zones.find(zone => zone.id === `left${limb}`);
    const right = zones.find(zone => zone.id === `right${limb}`);
    assert.ok(left.x > 50 && right.x < 50);
    assert.notEqual(left.glyphArt, right.glyphArt);
  }
});

test("activating a loaded program changes the AMS shapes and accessible description at the same usage", () => {
  const loaded = { mount: { active: false }, data: { ams: 2 } };
  const other = { mount: { active: false }, data: { ams: 1 } };
  const data = { capacity: 6, used: 3, free: 3, core: [loaded, other] };
  const before = tapMemoryDisplay(data);
  assert.deepEqual(before.cells.map(cell => cell.state), ["loaded", "loaded", "loaded", "free", "free", "free"]);
  loaded.mount.active = true;
  const after = tapMemoryDisplay(data);
  assert.deepEqual(after.cells.map(cell => cell.state), ["active", "active", "loaded", "free", "free", "free"]);
  assert.match(after.memoryText, /3 из 6 AMS.*Активно 2, загружено без активации 1, свободно 3/);
  const artwork = new Set(after.cells.map(({ icon }) => readFileSync(new URL(`../${icon}`, import.meta.url), "utf8")));
  assert.equal(artwork.size, 3);
});

test("the AMS display still limits visual cells and exposes exact values for large or unavailable devices", () => {
  const empty = tapMemoryDisplay({ capacity: 0, used: 0, free: 0, core: [] });
  assert.deepEqual(empty.cells, []);
  const large = tapMemoryDisplay({ capacity: 160, used: 83, free: 77,
    core: [{ mount: { active: true }, data: { ams: 82 } }, { mount: { active: false }, data: { ams: 1 } }] });
  assert.equal(large.columns, 8);
  assert.equal(large.cells.length, 64);
  assert.equal(large.cells.filter(cell => cell.state !== "free").length, 34);
  assert.ok(large.cells.some(cell => cell.state === "loaded"));
  assert.match(large.memoryText, /83 из 160 AMS/);
});
