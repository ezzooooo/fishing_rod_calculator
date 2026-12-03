import assert from "node:assert/strict";
import test from "node:test";
import { formatListingPrice, listingCategoryFor } from "../src/lib/listing-prices";

test("the category name picks the board, then the product name", () => {
  assert.equal(listingCategoryFor("받침틀"), "frame");
  assert.equal(listingCategoryFor("좌대"), "stand");
  assert.equal(listingCategoryFor("텐트"), "tent");
  assert.equal(listingCategoryFor("기타 용품", "나이스좌대"), "stand");
  assert.equal(listingCategoryFor("", "나이스 받침틀"), "frame");
  assert.equal(listingCategoryFor("", "나이스"), "", "the search box alone looks in every board");
  assert.equal(listingCategoryFor("기타 용품", "나이스"), "");
  assert.equal(listingCategoryFor("파라솔", "솔무늬"), null);
});
test("listing prices show one amount or a range", () => {
  assert.equal(formatListingPrice({ min: 700000, max: 700000 }), "700,000원");
  assert.equal(formatListingPrice({ min: 700000, max: 870000 }), "700,000원 ~ 870,000원");
  assert.equal(formatListingPrice(null), "가격 확인 필요");
});
