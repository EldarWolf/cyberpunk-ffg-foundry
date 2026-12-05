import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function manifest(id) {
  return JSON.parse(readFileSync(new URL(`../modules/${id}/module.json`, import.meta.url), "utf8"));
}

function versionOrder(left, right) {
  const parts = value => {
    assert.match(value, /^\d+\.\d+\.\d+$/);
    return value.split(".").map(Number);
  };
  const a = parts(left);
  const b = parts(right);
  return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
}

test("the release pair requires a Core with the domain and migration APIs", () => {
  const core = manifest("cyberpunk-ffg-core");
  const armory = manifest("cyberpunk-ffg-armory");
  assert.equal(armory.version, core.version);
  const dependencies = armory.relationships.requires.filter(entry => entry.id === core.id);
  assert.equal(dependencies.length, 1);
  const [dependency] = dependencies;
  assert.equal(dependency.type, "module");
  assert.equal(dependency.manifest, core.manifest);
  const minimum = dependency.compatibility.minimum;
  assert.ok(versionOrder("0.7.0", minimum) < 0, "The published Core lacks the required API");
  assert.ok(versionOrder(minimum, "0.8.0") >= 0, "Core 0.8.0 introduced the required API");
  assert.ok(versionOrder(core.version, minimum) >= 0, "The bundled Core satisfies Armory");
  const base = "https://github.com/EldarWolf/cyberpunk-ffg-foundry/releases";
  for (const entry of [core, armory]) {
    assert.equal(entry.download, `${base}/download/v${entry.version}/${entry.id}.zip`);
    assert.equal(entry.manifest, `${base}/latest/download/${entry.id}.json`);
  }
});
