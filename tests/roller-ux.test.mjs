import assert from "node:assert/strict";
import test from "node:test";
import { diceFaces, fixedSymbolLabels, symbols } from "../modules/cyberpunk-ffg-armory/scripts/roller-presentation.mjs";
import { attachRollCard } from "../modules/cyberpunk-ffg-armory/scripts/roller-card.mjs";

class BoostDie {
  results = [
    { result: 1, ffg: {} },
    { result: 5, ffg: { advantage: 2 } },
    { result: 6, ffg: { success: 1, advantage: 1 }, active: false },
  ];
}
class ChallengeDie {
  results = [{ result: 12, ffg: { failure: 1, despair: 1 } }];
}

test("the strip displays saved active die faces, including blanks and repeated symbols", () => {
  const roll = { dice: [new BoostDie(), new ChallengeDie()], ffg: { threat: 2, despair: 1 } };
  const config = {
    BOOST_RESULTS: { 1: { image: "blank" }, 5: { image: "double" } },
    CHALLENGE_RESULTS: { 12: { image: "despair" } },
  };
  const faces = diceFaces(roll, config);
  assert.deepEqual(faces.map(face => [face.id, face.number, face.image]),
    [["boost", 1, "blank"], ["boost", 5, "double"], ["challenge", 12, "despair"]]);
  assert.deepEqual(faces[0].glyphs, []);
  assert.deepEqual(faces[1].glyphs.map(glyph => [glyph.id, glyph.count]), [["advantage", 2]]);
  assert.deepEqual(faces[2].glyphs.map(glyph => glyph.id), ["failure", "despair"]);
});

test("the clean total uses FFG's result verbatim, including zero and simultaneous special symbols", () => {
  assert.deepEqual(symbols({ success: 0, threat: 0 }), []);
  assert.deepEqual(symbols({ success: 0, triumph: 1, despair: 2 }).map(({ id, count }) => [id, count]),
    [["triumph", 1], ["despair", 2]]);
});

test("a hidden roll leaves the stock markup in place and does not read the private Roll or flags", () => {
  const message = {
    isContentVisible: false,
    get rolls() { throw new Error("Restricted Roll was read"); },
    getFlag() { throw new Error("Restricted flags were read"); },
  };
  const html = { querySelector() { throw new Error("Hidden markup was accessed"); } };
  assert.equal(attachRollCard(message, html), null);
});

test("FFG can enrich saved fixed-symbol HTML while the card still shows a plain accessible label", () => {
  assert.deepEqual(fixedSymbolLabels([
    { type: "Triumph", value: 1, symbol: '<span class="dietype">x</span>' },
    { type: "Threat", value: 2, negative: true, symbol: "[TH]" },
  ]), ["+1 Триумф", "−2 Угроза"]);
});
