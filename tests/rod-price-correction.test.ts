import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { normalizeBrand, normalizeFishingRod, type Brand, type FishingRod } from "../src/lib/domain";
import { DemoRepository } from "../src/lib/demo-repository";
import { demoReviewedRodHistory, demoReviewedRods } from "../src/lib/demo-reviewed-rods";
import { planRodImport, validateReviewedRods } from "../src/lib/rod-import";
import { planRodCorrections, planRodPriceCorrection, reviewedRodHistoryProblems, RodCorrectionPartialError, validateReviewedRodPriceHistory } from "../src/lib/rod-price-correction";

const brands: Brand[] = [normalizeBrand({ id: "brand-1", name: "송원", aliases: ["송원산업"] }), normalizeBrand({ id: "brand-2", name: "DIF" })];
const rod = (raw: Record<string, unknown>): FishingRod => normalizeFishingRod({ brandId: "brand-1", ...raw });
const list = validateReviewedRods([{ brand: "송원", name: "독야1", lengths: [16, 18, 20, 22], newPrices: { "16": 58000, "18": 60000, "20": 70000 }, usedPrices: { "16": 30000 } }]);
const history = validateReviewedRodPriceHistory([{ brand: "송원", name: "독야1", newPrices: { "16": [112000], "18": [61000, 65000], "20": [75000], "22": [90000] } }]);

function readCatalog(repository: DemoRepository): Promise<{ brands: Brand[]; rods: FishingRod[] }> {
  return new Promise(resolve => {
    let values: Brand[] = [];
    const stopBrands = repository.watchBrands(value => { values = value; });
    const stopRods = repository.watchRods(rods => queueMicrotask(() => { stopBrands(); stopRods(); resolve({ brands: values, rods }); }));
  });
}

describe("reviewed rod price history validation", () => {
  it("accepts the shipped history and keeps it consistent with the reviewed list", async () => {
    const entries = validateReviewedRods(JSON.parse(await readFile(new URL("../src/lib/data/reviewed-rods.json", import.meta.url), "utf8")));
    const raw: unknown = JSON.parse(await readFile(new URL("../src/lib/data/reviewed-rod-price-history.json", import.meta.url), "utf8"));
    const shipped = validateReviewedRodPriceHistory(raw);
    assert.ok(Array.isArray(raw) && shipped.length === raw.length);
    assert.deepEqual(reviewedRodHistoryProblems(entries, shipped), [], "No history value may equal the current value and every history rod must be in the list");
  });

  it("rejects unsafe or ambiguous history with clear messages", () => {
    const base = { brand: "송원", name: "독야1", newPrices: { "28": [100000] } };
    const cases: Array<[unknown, RegExp]> = [
      [{}, /배열/],
      [[base, { ...base, name: " 독야 1" }], /브랜드·낚시대명이 같습니다/],
      [[{ ...base, newPrices: {} }], /가격 목록 객체/],
      [[{ ...base, newPrices: { "28": 100000 } }], /배열/],
      [[{ ...base, newPrices: { "28": [] } }], /배열/],
      [[{ ...base, newPrices: { "28": [0] } }], /0보다 큰 숫자/],
      [[{ ...base, newPrices: { "28": [Number.NaN] } }], /0보다 큰 숫자/],
      [[{ ...base, newPrices: { "28": [1000, 1000] } }], /중복/],
      [[{ ...base, newPrices: { "201": [1000] } }], /1~200/],
      [[{ ...base, newPrices: { "0": [1000] } }], /1~200/],
      [[{ ...base, note: "x" }], /알 수 없는 항목 note/],
      [[{ ...base, brand: "" }], /브랜드/],
    ];
    for (const [value, message] of cases) assert.throws(() => validateReviewedRodPriceHistory(value), message);
  });

  it("reports history that does not belong to the list", () => {
    assert.deepEqual(reviewedRodHistoryProblems(list, validateReviewedRodPriceHistory([{ brand: "송원", name: "독야1", newPrices: { "16": [58000] } }, { brand: "송원", name: "독야9", newPrices: { "16": [1] } }])).length, 2);
  });
});

describe("reviewed rod price correction", () => {
  it("proposes a correction only for a stored price that an earlier list shipped", () => {
    const stored = rod({ id: "rod-1", name: "독야1", lengths: [16, 18, 20, 22, 24], newLengthPrices: { "16": 112000, "18": 60000, "20": 0, "24": 99000 } });
    const { corrections, newLengthPrices } = planRodPriceCorrection(stored, list[0], history[0].newPrices);
    // 16 is an earlier value; 18 equals the current value; 20 is 0 (blank); 22 is blank; 24 has no history.
    assert.deepEqual(corrections, [{ length: 16, from: 112000, to: 58000 }]);
    assert.deepEqual(newLengthPrices, { "16": 58000, "18": 60000, "20": 0, "24": 99000 });
  });

  it("never proposes a price typed by the owner that is neither current nor in the history", () => {
    const stored = rod({ id: "rod-1", name: "독야1", lengths: [16, 18], newLengthPrices: { "16": 100000, "18": 62000 } });
    assert.deepEqual(planRodPriceCorrection(stored, list[0], history[0].newPrices).corrections, []);
    assert.deepEqual(planRodCorrections(brands, [stored], list, history), { entries: [], cells: 0 });
  });

  it("clears the cell when the reviewed list has no 신품가 for that length any more", () => {
    const stored = rod({ id: "rod-1", name: "독야1", lengths: [18, 22], newLengthPrices: { "18": 65000, "22": 90000 } });
    const { corrections, newLengthPrices } = planRodPriceCorrection(stored, list[0], history[0].newPrices);
    assert.deepEqual(corrections, [{ length: 18, from: 65000, to: 60000 }, { length: 22, from: 90000, to: null }]);
    assert.deepEqual(newLengthPrices, { "18": 60000 });
  });

  it("matches like the import: brand aliases, matchNames and the rod holding the most prices", () => {
    const entries = validateReviewedRods([{ brand: "송원산업", name: "독야 원", matchNames: ["독야1"], lengths: [16], newPrices: { "16": 58000 } }]);
    const earlier = validateReviewedRodPriceHistory([{ brand: "송원산업", name: "독야 원", newPrices: { "16": [112000] } }]);
    const rods = [
      rod({ id: "rod-a", name: "독야 1", lengths: [16], newLengthPrices: { "16": 112000 } }),
      rod({ id: "rod-b", name: "독야1", lengths: [16, 18], usedLengthPrices: { "16": 30000, "18": 32000 }, newLengthPrices: { "16": 112000 } }),
      rod({ id: "rod-c", name: "독야1", brandId: "brand-2", lengths: [16], newLengthPrices: { "16": 112000 } }),
    ];
    const plan = planRodCorrections(brands, rods, entries, earlier);
    assert.equal(plan.cells, 1);
    assert.deepEqual(plan.entries.map(entry => [entry.rodId, entry.brandName, entry.rodName]), [["rod-b", "송원", "독야1"]], "Same rod the import would fill; other brands are not touched");
    assert.equal(planRodImport(brands, rods, entries).entries[0].rodId, "rod-b");
  });

  it("skips entries without a registered brand, rod or history", () => {
    const stored = rod({ id: "rod-1", name: "독야1", newLengthPrices: { "16": 112000 } });
    assert.equal(planRodCorrections([brands[1]], [stored], list, history).cells, 0, "Unknown brand");
    assert.equal(planRodCorrections(brands, [], list, history).cells, 0, "No stored rod");
    assert.equal(planRodCorrections(brands, [stored], list, []).cells, 0, "No history");
  });

  it("leaves used prices, legacy maps and lengths untouched", async () => {
    const repository = new DemoRepository();
    const stored = rod({ id: "rod-9", name: "독야1", lengths: [16, 18, 22, 24], usedLengthPrices: { "16": 44000, "22": 51000 }, newLengthPrices: { "16": 112000, "22": 90000 } });
    await repository.replaceRods([stored]);
    const result = await repository.correctRodPrices(list, history);
    assert.deepEqual(result, { corrected: 1, cells: 2, unchanged: 0 });
    const [after] = (await readCatalog(repository)).rods;
    assert.deepEqual(after.newLengthPrices, { "16": 58000 });
    assert.deepEqual(after.usedLengthPrices, stored.usedLengthPrices);
    assert.deepEqual(after.lengths, [16, 18, 22, 24]);
    assert.equal(after.usedPrice, stored.usedPrice);
    assert.deepEqual(await repository.correctRodPrices(list, history), { corrected: 0, cells: 0, unchanged: 1 }, "A second run finds nothing");
  });

  it("corrects the demo rods with the demo list and history", async () => {
    const repository = new DemoRepository();
    const entries = validateReviewedRods(demoReviewedRods), earlier = validateReviewedRodPriceHistory(demoReviewedRodHistory);
    const before = await readCatalog(repository);
    const plan = planRodCorrections(before.brands, before.rods, entries, earlier);
    assert.deepEqual(plan.entries.map(entry => [entry.rodName, entry.corrections]), [
      ["독야1", [{ length: 28, from: 210000, to: 198000 }, { length: 36, from: 290000, to: null }]],
      ["정정 예시대", [{ length: 30, from: 150000, to: 128000 }]],
    ], "32칸 99,000원 of 정정 예시대 was typed by hand and is not proposed");
    assert.deepEqual(await repository.correctRodPrices([entries[1]], earlier), { corrected: 1, cells: 1, unchanged: 0 });
    const after = await readCatalog(repository);
    assert.deepEqual(after.rods.find(value => value.id === "rod-3")?.newLengthPrices, { "30": 128000, "32": 99000 });
    assert.deepEqual(after.rods.find(value => value.id === "rod-1")?.newLengthPrices, before.rods.find(value => value.id === "rod-1")?.newLengthPrices, "An unselected rod is not corrected");
  });

  it("explains a partial failure", () => {
    const error = new RodCorrectionPartialError(new Error("network"));
    assert.match(error.message, /이미 정정되었을 수 있습니다/);
    assert.match(error.message, /원인: network/);
  });
});
