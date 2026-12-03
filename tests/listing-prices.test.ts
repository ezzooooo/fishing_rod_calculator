import assert from "node:assert/strict";
import test from "node:test";
import { calculateEquipmentQuoteItem, type EquipmentCategory } from "../src/lib/equipment";
import type { Brand } from "../src/lib/domain";
import { formatListingPrice, listingCategoryFor, listingFields, type PastListing } from "../src/lib/listing-prices";

test("the category name picks the board to look at first", () => {
  for (const [name, board] of [["받침틀", "frame"], ["좌대·발판", "stand"], ["텐트", "tent"], ["파라솔", "parasol"], ["의자", "chair"], ["낚시가방·케이스", "bag"], ["찌·케미", "float"], ["릴", "reel"], ["받침대", "prop"], ["난방용품", ""], ["기타 용품", ""], ["", ""]]) assert.equal(listingCategoryFor(name), board);
});
test("listing prices show one amount or a range", () => {
  assert.equal(formatListingPrice({ min: 700000, max: 700000 }), "700,000원");
  assert.equal(formatListingPrice({ min: 700000, max: 870000 }), "700,000원 ~ 870,000원");
  assert.equal(formatListingPrice(null), "가격 확인 필요");
});

const listing = (change: Partial<PastListing> = {}): PastListing => ({
  id: "1", url: "https://example.com/1", title: "[동일레져] 나이스 좌대 (1000x1200)", kind: "same", price: { min: 180000, max: 180000, mixed: false }, salesStatus: "판매완료", createdAt: "2026-01-01T00:00:00.000Z", thumbnailUrl: null, lines: [],
  item: { category: "stand", brand: "동일레져", name: "나이스 좌대", specification: "1000x1200" }, ...change,
});
const brands = [{ id: "b1", name: "동일레저" }] as Brand[];
const categories = [{ id: "c1", name: "받침틀", unit: "개" }, { id: "c2", name: "좌대·발판", unit: "대" }] as EquipmentCategory[];

test("a selected listing becomes a purchase item at 70% of its price", () => {
  const fields = listingFields(listing(), "purchase", brands, categories);
  assert.deepEqual(fields, { categoryId: "c2", categoryName: "좌대·발판", unit: "대", productName: "나이스 좌대", brandName: "동일레저", specification: "1000x1200", pricingMode: "rate", basePrice: "180000", directPrice: "", rate: "70", components: [] });
  const item = calculateEquipmentQuoteItem({ kind: "equipment", id: "q", productId: null, quantity: 2, components: [], categoryId: fields.categoryId, categoryName: fields.categoryName, productName: fields.productName, brandName: fields.brandName, specification: fields.specification, unit: fields.unit, pricingMode: fields.pricingMode, baseUnitPrice: Number(fields.basePrice), directUnitPrice: 0, rate: .7, unitPrice: null, finalUnitPrice: 0 });
  assert.equal(item.finalUnitPrice, 126000);
});
test("a sale quote uses the listed price itself", () => {
  const fields = listingFields(listing(), "sale", brands, categories);
  assert.deepEqual([fields.pricingMode, fields.directPrice], ["direct", "180000"]);
});
test("unclear prices, unregistered names and older server answers stay for staff to fill in", () => {
  assert.equal(listingFields(listing({ price: { min: 220000, max: 1000000, mixed: true } }), "purchase", brands, categories).basePrice, "");
  assert.equal(listingFields(listing({ price: null }), "purchase", brands, categories).basePrice, "");
  const fields = listingFields(listing({ item: { category: "parasol", brand: "", name: "파라솔", specification: "" } }), "purchase", brands, categories);
  assert.deepEqual([fields.categoryId, fields.categoryName, fields.brandName, fields.unit], ["manual", "파라솔", "", "개"]);
  assert.equal(listingFields(listing({ item: undefined }), "purchase", brands, categories).productName, "[동일레져] 나이스 좌대 (1000x1200)");
});
test("parts of a listing are added without changing its price", () => {
  const fields = listingFields(listing({ item: { category: "stand", brand: "", name: "좌대", specification: "", components: [{ name: "자동 롱다리", quantity: 4 }, { name: "크랭크 1조", quantity: 1 }] } }), "purchase", brands, categories);
  assert.deepEqual(fields.components.map(part => [part.choiceName, part.quantity, part.unitPrice]), [["자동 롱다리", "4", "0"], ["크랭크 1조", "1", "0"]]);
  const item = calculateEquipmentQuoteItem({ kind: "equipment", id: "q", productId: null, quantity: 1, categoryId: fields.categoryId, categoryName: fields.categoryName, productName: fields.productName, brandName: "", specification: "", unit: fields.unit, pricingMode: "rate", baseUnitPrice: 180000, directUnitPrice: 0, rate: .7, unitPrice: null, finalUnitPrice: 0, components: fields.components.map(part => ({ ...part, quantity: Number(part.quantity), unitPrice: Number(part.unitPrice) })) });
  assert.equal(item.finalUnitPrice, 126000);
});
