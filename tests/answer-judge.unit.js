const assert = require("node:assert/strict");
const { normalizedVerdict, normalizeKey, RARITY_BANDS, judgeAnswer } = require("../lib/answer-judge");

assert.equal(normalizeKey("São Tomé and Príncipe"), normalizeKey("Sao Tome and Principe"));
assert.equal(RARITY_BANDS.obscure.score, 89);

const common = normalizedVerdict({
  valid: true, canonical_answer: "Dog", rarity_band: "obvious", reason: "A mammal.",
  correction_suggestion: "", correction_confidence: 0
}, "dog");
assert.equal(common.valid, true);
assert.equal(common.rarity, 6);

const contradictoryBand = normalizedVerdict({
  valid: true, canonical_answer: "Saola", rarity_band: "invalid", reason: "A rare mammal.",
  correction_suggestion: "", correction_confidence: 0
}, "Saola");
assert.equal(contradictoryBand.valid, true, "a rarity label must not override correctness");
assert.equal(contradictoryBand.rarity, 35, "fallback band is conservative rather than a rejection");

const typo = normalizedVerdict({
  valid: false, canonical_answer: "otterr", rarity_band: "invalid", reason: "Misspelled.",
  correction_suggestion: "Otter", correction_confidence: 0.96
}, "otterr");
assert.equal(typo.valid, false);
assert.equal(typo.rarity, 0);
assert.equal(typo.correction, "Otter");
assert.equal(typo.correction_confidence, 0.96);

const weakCorrection = normalizedVerdict({
  valid: false, canonical_answer: "otterr", rarity_band: "invalid", reason: "Unclear.",
  correction_suggestion: "Otter", correction_confidence: 0.84
}, "otterr");
assert.equal(weakCorrection.correction, "");

(async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async (_url, options) => {
    calls++;
    const payload = JSON.parse(options.body);
    assert.equal(payload.temperature, 0);
    assert.equal(payload.top_p, 1);
    assert.ok(payload.messages[0].content.includes("Eswatini is niche"), "the shared judge must include explicit rarity anchors");
    assert.equal(payload.response_format.json_schema.schema.properties.rarity_band.enum.length, 8);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({
        valid: true, canonical_answer: "Funafuti", rarity_band: "obscure", reason: "A capital city.",
        correction_suggestion: "", correction_confidence: 0
      }) } }] })
    };
  };
  try {
    const first = await judgeAnswer("Name a capital city. [unit cache]", "Funafuti");
    const second = await judgeAnswer("Name a capital city. [unit cache]", " funafuti ");
    assert.equal(first.rarity, 89);
    assert.equal(second.rarity, 89);
    assert.equal(calls, 1, "the same normalized prompt/answer pair should reuse its cached verdict");
  } finally {
    global.fetch = originalFetch;
  }
  console.log("PASS shared answer judge: one rubric, rarity bands, safe typo threshold, validity/rareness separation, accent normalization and warm-cache consistency.");
})().catch(error => { console.error(error); process.exit(1); });
