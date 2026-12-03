import assert from "node:assert/strict";
import test from "node:test";
import { formatListingPrice, listingCategoryFor } from "../src/lib/listing-prices";

test("the category name picks the board to look at first", () => {
  for (const [name, board] of [["받침틀", "frame"], ["좌대·발판", "stand"], ["텐트", "tent"], ["파라솔", "parasol"], ["의자", "chair"], ["낚시가방·케이스", "bag"], ["찌·케미", "float"], ["릴", "reel"], ["받침대", "prop"], ["난방용품", ""], ["기타 용품", ""], ["", ""]]) assert.equal(listingCategoryFor(name), board);
});
test("listing prices show one amount or a range", () => {
  assert.equal(formatListingPrice({ min: 700000, max: 700000 }), "700,000원");
  assert.equal(formatListingPrice({ min: 700000, max: 870000 }), "700,000원 ~ 870,000원");
  assert.equal(formatListingPrice(null), "가격 확인 필요");
});
