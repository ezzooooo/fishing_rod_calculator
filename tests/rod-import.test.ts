import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { normalizeBrand, normalizeFishingRod, priceForLength, type Brand, type FishingRod } from "../src/lib/domain";
import { DemoRepository } from "../src/lib/demo-repository";
import { planRodImport, RodImportPartialError, validateReviewedRods, type ReviewedRod } from "../src/lib/rod-import";

const brands: Brand[] = [normalizeBrand({ id: "brand-1", name: "송원", aliases: ["송원산업"] }), normalizeBrand({ id: "brand-2", name: "DIF" })];
const rod = (raw: Record<string, unknown>): FishingRod => normalizeFishingRod({ brandId: "brand-1", ...raw });

describe("reviewed rod validation", () => {
  it("accepts the shipped reviewed list", async () => {
    const raw: unknown = JSON.parse(await readFile(new URL("../src/lib/data/reviewed-rods.json", import.meta.url), "utf8"));
    const entries = validateReviewedRods(raw);
    assert.ok(Array.isArray(raw) && entries.length === raw.length);
  });

  it("sorts lengths and keeps only known fields", () => {
    const [entry] = validateReviewedRods([{ brand: " 송원 ", name: "독야1", lengths: [32, 28], newPrices: { "28": 200000 }, usedPriceSource: "판매글" }]);
    assert.deepEqual(entry, { brand: "송원", name: "독야1", lengths: [28, 32], newPrices: { "28": 200000 }, usedPriceSource: "판매글" });
  });

  it("rejects unsafe or ambiguous entries with clear messages", () => {
    const base = { brand: "송원", name: "독야1", lengths: [28] };
    const cases: Array<[unknown, RegExp]> = [
      [{}, /배열/],
      [[base, { ...base, name: " 독야 1" }], /브랜드·낚시대명이 같습니다/],
      [[{ ...base, newPrices: { "28": 0 } }], /0보다 큰 숫자/],
      [[{ ...base, usedPrices: { "28": Number.NaN } }], /0보다 큰 숫자/],
      [[{ ...base, usedPrices: { "30": 1000 } }], /칸수 목록/],
      [[{ ...base, newPriceSource: "javascript:alert(1)" }], /http 또는 https/],
      [[{ ...base, lengths: [] }], /한 개 이상/],
      [[{ ...base, lengths: [28, 28] }], /중복/],
      [[{ ...base, lengths: [201] }], /1~200/],
      [[{ ...base, price: 1 }], /알 수 없는 항목 price/],
      [[{ ...base, brand: "" }], /브랜드/],
    ];
    for (const [value, message] of cases) assert.throws(() => validateReviewedRods(value), message);
  });
});

describe("reviewed rod planning", () => {
  it("creates missing rods and shares a new brand between entries", () => {
    const plan = planRodImport(brands, [], validateReviewedRods([
      { brand: "은성", name: "수향", lengths: [24, 27], newPrices: { "24": 150000 } },
      { brand: " 은성", name: "수향 클래식", lengths: [24] },
      { brand: "송원산업", name: "독야2", lengths: [30], usedPrices: { "30": 90000 } },
    ]));
    assert.deepEqual(plan.newBrands, ["은성"]);
    assert.deepEqual(plan.entries.map(entry => [entry.action, entry.brandId, entry.newBrand]), [["create", null, "은성"], ["create", null, "은성"], ["create", "brand-1", null]]);
    assert.deepEqual(plan.entries[0].addedNewPrices, { "24": 150000 });
    assert.deepEqual(plan.entries[0].addedLengths, [24, 27]);
    assert.deepEqual(plan.entries[2].usedLengthPrices, { "30": 90000 });
    assert.equal(plan.created, 3);
  });

  it("fills only blanks, treats stored zero as blank and never changes a positive price", () => {
    const stored = rod({ id: "rod-1", name: "독야 1", lengths: [28, 30, 32], usedLengthPrices: { "28": 85000, "30": 0 }, newLengthPrices: { "28": 210000 } });
    const plan = planRodImport(brands, [stored], validateReviewedRods([{ brand: "송원", name: "독야1", lengths: [28, 30, 34], usedPrices: { "28": 99000, "30": 90000, "34": 120000 }, newPrices: { "28": 1, "34": 330000 } }]));
    const [entry] = plan.entries;
    assert.equal(entry.action, "update");
    assert.equal(entry.rodId, "rod-1");
    assert.deepEqual(entry.addedLengths, [34]);
    assert.deepEqual(entry.addedUsedPrices, { "30": 90000, "34": 120000 });
    assert.deepEqual(entry.addedNewPrices, { "34": 330000 });
    assert.deepEqual(entry.usedLengthPrices, { "28": 85000, "30": 90000, "34": 120000 });
    assert.deepEqual(entry.newLengthPrices, { "28": 210000, "34": 330000 });
    assert.deepEqual(entry.lengths, [28, 30, 32, 34]);
    assert.equal(plan.updated, 1);
  });

  it("reports unchanged entries and keeps legacy average prices as entered", () => {
    const stored = rod({ id: "rod-1", name: "독야1", lengths: [28, 30], usedLengthPrices: { "28": 85000, "30": 90000 }, newLengthPrices: { "30": 200000 } });
    const legacy = rod({ id: "rod-2", name: "구형", minValue: 28, maxValue: 30, usedPrice: 50000 });
    const plan = planRodImport(brands, [stored, legacy], validateReviewedRods([
      { brand: "송원", name: "독야1", lengths: [28, 30], usedPrices: { "28": 1000 }, newPrices: { "30": 1 } },
      { brand: "송원", name: "구형", lengths: [28, 30], usedPrices: { "28": 1000 } },
    ]));
    assert.deepEqual(plan.entries.map(entry => entry.action), ["unchanged", "unchanged"]);
    assert.equal(plan.unchanged, 2);
  });

  it("adds reviewed used prices for new lengths of a rod priced only by the legacy average", () => {
    const legacy = rod({ id: "rod-2", name: "구형", minValue: 28, maxValue: 30, usedPrice: 50000 });
    const plan = planRodImport(brands, [legacy], validateReviewedRods([{ brand: "송원", name: "구형", lengths: [28, 32], usedPrices: { "28": 1000, "32": 70000 } }]));
    const [entry] = plan.entries;
    assert.equal(entry.action, "update");
    assert.deepEqual(entry.addedLengths, [32]);
    assert.deepEqual(entry.addedUsedPrices, { "32": 70000 }, "28칸 is priced by the average and stays; 32칸 is new and gets the reviewed price");
    const after = normalizeFishingRod({ ...legacy, lengths: entry.lengths, usedLengthPrices: entry.usedLengthPrices });
    for (const length of [28, 30]) assert.equal(priceForLength(after, length), 50000, `${length}칸 keeps the average once the used map holds prices`);
    assert.equal(priceForLength(after, 32), 70000);
  });

  it("matches other spellings within the same brand and prefers the most complete duplicate", () => {
    const rods = [
      rod({ id: "b", name: "체어맨 블루", brandId: "brand-2", lengths: [28, 32], usedLengthPrices: { "28": 1 } }),
      rod({ id: "a", name: "체어맨블루", brandId: "brand-2", lengths: [28], usedLengthPrices: { "28": 1 } }),
      rod({ id: "c", name: "체어맨 블루", brandId: "brand-2", lengths: [28, 32], usedLengthPrices: { "28": 1, "32": 2 } }),
      rod({ id: "d", name: "체어맨 블루", brandId: "brand-1", lengths: [28, 32, 34, 36], usedLengthPrices: { "28": 1, "32": 2, "34": 3 } }),
    ];
    const plan = planRodImport(brands, rods, validateReviewedRods([{ brand: "dif", name: "Chairman Blue", matchNames: ["체어맨 블루"], lengths: [36] }]));
    assert.equal(plan.entries[0].rodId, "c");
    const tie = planRodImport(brands, rods.slice(0, 2), validateReviewedRods([{ brand: "DIF", name: "체어맨 블루", lengths: [36] }]));
    assert.equal(tie.entries[0].rodId, "b", "More lengths win when used price counts tie");
    const id = planRodImport(brands, [rods[1], { ...rods[1], id: "0" }], validateReviewedRods([{ brand: "DIF", name: "체어맨 블루", lengths: [36] }]));
    assert.equal(id.entries[0].rodId, "0");
  });

  it("rejects two entries that point at the same rod", () => {
    const stored = rod({ id: "rod-1", name: "독야1", lengths: [28] });
    assert.throws(() => planRodImport(brands, [stored], validateReviewedRods([
      { brand: "송원", name: "독야1", lengths: [30] },
      { brand: "송원산업", name: "독야 원", matchNames: ["독야1"], lengths: [32] },
    ])), /같은 낚시대/);
  });
});

describe("reviewed rod registration in the preview repository", () => {
  async function read(repository: DemoRepository) {
    return new Promise<{ brands: Brand[]; rods: FishingRod[] }>(resolve => {
      let brands: Brand[] | null = null;
      const stopBrands = repository.watchBrands(value => { brands = value; });
      const stop = repository.watchRods(rods => { queueMicrotask(() => { stop(); stopBrands(); resolve({ brands: brands!, rods }); }); });
    });
  }

  it("creates brands and rods, fills blanks and keeps entered prices", async () => {
    const repository = new DemoRepository();
    const before = await read(repository);
    const original = before.rods.find(value => value.id === "rod-1")!;
    const entries: ReviewedRod[] = [
      { brand: "송원", name: "독야1", lengths: [28, 40], usedPrices: { "28": 1, "40": 140000 }, newPrices: { "40": 330000 } },
      { brand: "은성", name: "수향", lengths: [24, 27], newPrices: { "24": 150000 } },
    ];
    const result = await repository.importRods(entries);
    assert.deepEqual(result, { created: 1, updated: 1, unchanged: 0, brandsCreated: 1 });
    const after = await read(repository);
    const updated = after.rods.find(value => value.id === "rod-1")!;
    for (const [length, price] of Object.entries(original.usedLengthPrices)) assert.equal(updated.usedLengthPrices[length], price);
    assert.equal(priceForLength(updated, 40), 140000);
    assert.equal(updated.newLengthPrices["40"], 330000);
    assert.deepEqual(updated.lengths, [...original.lengths, 40]);
    const brand = after.brands.find(value => value.name === "은성");
    assert.equal(brand?.id, "brand-%EC%9D%80%EC%84%B1");
    const created = after.rods.find(value => value.name === "수향")!;
    assert.equal(created.brandId, brand?.id);
    assert.deepEqual(created.newLengthPrices, { "24": 150000 });
    assert.equal(priceForLength(created, 24), 0);
    assert.deepEqual(await repository.importRods(entries), { created: 0, updated: 0, unchanged: 2, brandsCreated: 0 });
  });

});

describe("reviewed rod partial failure message", () => {
  it("says part may be registered, that retrying is safe, and keeps a readable reason", () => {
    const readable = new RodImportPartialError(new Error("Missing or insufficient permissions."));
    assert.match(readable.message, /일부는 이미 등록되었을 수 있습니다/);
    assert.match(readable.message, /다시 등록을 눌러도 이미 등록된 항목은 건너뛰므로 안전합니다/);
    assert.match(readable.message, /원인: Missing or insufficient permissions\./);
    assert.ok(!new RodImportPartialError({ code: 1 }).message.includes("원인"));
    assert.ok(!new RodImportPartialError(new Error("   ")).message.includes("원인"));
  });
});
