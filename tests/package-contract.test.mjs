import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../modules/", import.meta.url);
function manifest(id) {
  const pkg = JSON.parse(readFileSync(new URL(id + "/module.json", root), "utf8"));
  assert.equal(pkg.id, id);
  return pkg;
}
const core = manifest("cyberpunk-ffg-core");
const armory = manifest("cyberpunk-ffg-armory");
const theme = manifest("cyberpunk-ffg-ui");

test("the release pair requires matching Core with the domain and migration APIs", () => {
  assert.match(core.version, /^\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$/);
  const [major, minor] = core.version.split(".").map(Number);
  assert.ok(major > 0 || minor >= 8, "Core 0.8.0 introduced the required API");
  assert.equal(armory.version, core.version);
  assert.deepEqual(armory.relationships.requires, [{
    id: core.id, type: "module", manifest: core.manifest, compatibility: { minimum: core.version },
  }]);
});

test("all three packages pin the same release tag, including the independent theme", () => {
  const base = "https://github.com/EldarWolf/cyberpunk-ffg-foundry/releases/download/v" + core.version + "/";
  for (const pkg of [core, armory, theme]) {
    assert.equal(pkg.download, base + pkg.id + ".zip");
    assert.equal(pkg.manifest, base + pkg.id + ".json");
    assert.deepEqual(pkg.relationships.systems, [{ id: "starwarsffg", type: "system" }]);
    assert.deepEqual(pkg.compatibility, { minimum: "14", verified: "14.365", maximum: "14" });
    for (const path of [...pkg.esmodules, ...pkg.styles ?? [], ...(pkg.languages ?? []).map(l => l.path)]) {
      assert.ok(readFileSync(new URL(pkg.id + "/" + path, root)).length, path);
    }
  }
  assert.equal(theme.version, "0.1.0");
  assert.ok(!theme.relationships.requires?.length);
  assert.deepEqual(theme.esmodules, ["scripts/ui.mjs"]);
  assert.ok(readFileSync(new URL(theme.id + "/styles/ui.css", root)).length);
});
