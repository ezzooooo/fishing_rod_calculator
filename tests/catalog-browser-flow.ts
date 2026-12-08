import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright";
import { DemoRepository } from "../src/lib/demo-repository";
import type { Brand, FishingRod } from "../src/lib/domain";
import { formatMoney } from "../src/lib/format";
import { planRodImport, validateReviewedRods } from "../src/lib/rod-import";
import { planRodCorrections, validateReviewedRodPriceHistory } from "../src/lib/rod-price-correction";
import { demoReviewedRodHistory, demoReviewedRods } from "../src/lib/demo-reviewed-rods";

/** Exercises the real catalog UI against the explicitly enabled demo repository. */
export async function catalogBrowserFlow(page: Page): Promise<void> {
  const originalViewport = page.viewportSize();
  const suffix = Date.now().toString(36);
  const brandName = `검증 브랜드 ${suffix}`;
  const renamedBrand = `수정 브랜드 ${suffix}`;
  const rodName = `검증 낚시대 ${suffix}`;

  async function navigate(name: string) {
    const menu = page.getByLabel("메뉴 열기", { exact: true });
    if (await menu.isVisible()) {
      const expanded = await menu.evaluate((element) => element.closest("details")?.open);
      if (!expanded) await menu.click();
    }
    await page.getByRole("link", { name: name === "낚시대 관리" ? "제품 관리" : name, exact: true }).click();
    await page.getByRole("heading", { name, level: 1, exact: true }).waitFor();
  }

  async function noHorizontalOverflow(label: string) {
    const dimensions = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    assert.ok(dimensions.content <= dimensions.viewport + 1, `${label}: horizontal overflow ${dimensions.content} > ${dimensions.viewport}`);
  }

  async function exportBrands(): Promise<Array<{ id: string; name: string }>> {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "브랜드 내보내기", exact: true }).click(),
    ]);
    assert.match(download.suggestedFilename(), /^brands-\d+\.json$/);
    const path = await download.path();
    assert.ok(path, "A JSON backup file should be downloaded");
    const records: unknown = JSON.parse(await readFile(path, "utf8"));
    assert.ok(Array.isArray(records), "The backup must contain an array");
    return records;
  }

  await reviewedRodImportFlow(page, navigate, noHorizontalOverflow);
  await rodPriceCorrectionFlow(page, navigate, noHorizontalOverflow);

  await page.setViewportSize({ width: 1366, height: 768 });
  await navigate("브랜드 관리");
  await noHorizontalOverflow("desktop brands");
  await page.getByRole("button", { name: "브랜드 추가", exact: true }).click();
  let brandDialog = page.getByRole("dialog", { name: "브랜드 추가", exact: true });
  const brandInput = brandDialog.getByLabel("브랜드명", { exact: true });
  await brandInput.fill(brandName);
  await brandInput.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const selection = await brandInput.evaluate((element) => {
    const input = element as HTMLInputElement;
    return { start: input.selectionStart, end: input.selectionEnd, value: input.value };
  });
  assert.deepEqual(selection, { start: 0, end: brandName.length, value: brandName }, "Text inputs must select all on focus");
  await brandDialog.getByRole("button", { name: "저장", exact: true }).click();
  await brandDialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: `${brandName} 수정`, exact: true }).waitFor();

  await page.getByRole("button", { name: `${brandName} 수정`, exact: true }).click();
  brandDialog = page.getByRole("dialog", { name: "브랜드 수정", exact: true });
  await brandDialog.getByLabel("브랜드명", { exact: true }).fill(renamedBrand);
  await brandDialog.getByRole("button", { name: "저장", exact: true }).click();
  await brandDialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: `${renamedBrand} 수정`, exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: `${brandName} 수정`, exact: true }).count(), 0);

  await page.setViewportSize({ width: 1280, height: 720 });
  await noHorizontalOverflow("laptop brands 1280x720");
  await page.setViewportSize({ width: 1366, height: 768 });
  await navigate("낚시대 관리");
  await page.getByRole("button", { name: "낚시대 추가", exact: true }).click();
  let rodDialog = page.getByRole("dialog", { name: "낚시대 추가", exact: true });
  await rodDialog.getByLabel("브랜드", { exact: true }).selectOption({ label: renamedBrand });
  await rodDialog.getByLabel("낚시대명", { exact: true }).fill(rodName);
  await rodDialog.getByLabel("최소 칸수", { exact: true }).fill("18");
  await rodDialog.getByLabel("최대 칸수", { exact: true }).fill("22");
  await rodDialog.getByRole("button", { name: "범위 적용", exact: true }).click();
  assert.ok(await rodDialog.getByLabel("기준 칸수", { exact: true }).isVisible(), "Automatic pricing should be discoverable when adding a rod");
  assert.deepEqual(await rodDialog.getByLabel("적용 대상", { exact: true }).locator("option").allInnerTexts(), ["중고 판매가", "신품가"], "Bulk pricing targets one column at a time");
  assert.equal(await rodDialog.getByLabel("적용 대상", { exact: true }).inputValue(), "used");
  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("new");
  await rodDialog.getByLabel("기준 칸수", { exact: true }).selectOption("20");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("15000");
  await rodDialog.getByLabel("칸수별 가격 차이", { exact: true }).fill("5000");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "", "New-price generation must leave used prices blank");
  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("used");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("18칸 신품가", { exact: true }).inputValue(), "10000");
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "10000");
  assert.equal(await rodDialog.getByLabel("20칸 신품가", { exact: true }).inputValue(), "15000");
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).inputValue(), "15000");
  assert.equal(await rodDialog.getByLabel("22칸 신품가", { exact: true }).inputValue(), "20000");
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "20000");

  await rodDialog.getByLabel("18칸 신품가", { exact: true }).press("Enter");
  assert.ok(await rodDialog.isVisible(), "Enter in a complete price table must not save or close the editor");
  assert.ok(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).evaluate(element => element === document.activeElement), "New-price Enter must focus the same length's used price");
  await page.keyboard.press("7");
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "7", "Enter navigation must select all of the next price");
  await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).fill("10000");
  await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).press("Enter");
  assert.ok(await rodDialog.getByLabel("20칸 신품가", { exact: true }).evaluate(element => element === document.activeElement), "Used-price Enter must focus the next length's new price");
  await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).press("Enter");
  assert.ok(await rodDialog.isVisible(), "Enter in the last price must still require explicit save");
  assert.ok(await rodDialog.getByRole("button", { name: "가격표 저장", exact: true }).evaluate(element => element === document.activeElement), "Last price Enter must focus Save instead of Cancel");

  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("used");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("1000");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "0", "Prices below zero must stop at zero");
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).inputValue(), "1000");
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "6000");
  assert.equal(await rodDialog.getByLabel("18칸 신품가", { exact: true }).inputValue(), "10000", "Used-only generation must preserve new prices");
  assert.equal(await rodDialog.getByLabel("20칸 신품가", { exact: true }).inputValue(), "15000");
  assert.equal(await rodDialog.getByLabel("22칸 신품가", { exact: true }).inputValue(), "20000");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  await rodDialog.getByRole("alert").waitFor();
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "0", "Invalid settings must leave every generated price unchanged");
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).inputValue(), "1000");
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "6000");

  await rodDialog.getByRole("button", { name: "20칸 삭제", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("기준 칸수", { exact: true }).inputValue(), "", "Deleting the anchor must require a new explicit selection");
  assert.equal(await rodDialog.getByLabel("기준 금액", { exact: true }).inputValue(), "", "A deleted anchor must not leave its price active");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("15000");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  await rodDialog.getByRole("alert").waitFor();
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "0", "Missing anchor selection must not overwrite existing prices");
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "6000");
  await rodDialog.getByLabel("개별 칸수", { exact: true }).fill("30");
  await rodDialog.getByRole("button", { name: "칸수 추가", exact: true }).click();
  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("new");
  await rodDialog.getByLabel("기준 칸수", { exact: true }).selectOption("22");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("15000");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("used");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("18칸 중고 판매가", { exact: true }).inputValue(), "10000");
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "15000");
  assert.equal(await rodDialog.getByLabel("30칸 중고 판매가", { exact: true }).inputValue(), "20000", "Irregular lengths must use selected-length order instead of numeric distance");
  await rodDialog.getByRole("button", { name: "30칸 삭제", exact: true }).click();
  await rodDialog.getByLabel("개별 칸수", { exact: true }).fill("20");
  await rodDialog.getByRole("button", { name: "칸수 추가", exact: true }).click();
  await rodDialog.getByLabel("기준 칸수", { exact: true }).selectOption("20");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("15000");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  const selectedBrandId = await rodDialog.getByLabel("브랜드", { exact: true }).inputValue();
  await rodDialog.getByLabel("개별 칸수", { exact: true }).fill("31");
  await rodDialog.getByRole("button", { name: "칸수·가격 초기화", exact: true }).click();
  let resetConfirmation = rodDialog.getByRole("group", { name: "칸수·가격 초기화 확인", exact: true });
  await resetConfirmation.getByRole("button", { name: "초기화 취소", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "20000", "Canceling reset must preserve every price");
  assert.equal(await rodDialog.getByLabel("개별 칸수", { exact: true }).inputValue(), "31");
  await rodDialog.getByRole("button", { name: "칸수·가격 초기화", exact: true }).click();
  resetConfirmation = rodDialog.getByRole("group", { name: "칸수·가격 초기화 확인", exact: true });
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await noHorizontalOverflow(`rod reset confirmation ${viewport.width}`);
  }
  await resetConfirmation.getByRole("button", { name: "모두 초기화", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("낚시대명", { exact: true }).inputValue(), rodName);
  assert.equal(await rodDialog.getByLabel("브랜드", { exact: true }).inputValue(), selectedBrandId);
  for (const label of ["최소 칸수", "최대 칸수", "개별 칸수", "기준 금액", "칸수별 가격 차이"]) assert.equal(await rodDialog.getByLabel(label, { exact: true }).inputValue(), "", `Reset must clear ${label}`);
  assert.equal(await rodDialog.getByLabel("기준 칸수", { exact: true }).inputValue(), "");
  assert.equal(await rodDialog.getByLabel("18칸 신품가", { exact: true }).count(), 0);
  await rodDialog.getByLabel("최소 칸수", { exact: true }).fill("18");
  await rodDialog.getByLabel("최대 칸수", { exact: true }).fill("22");
  await rodDialog.getByRole("button", { name: "범위 적용", exact: true }).click();
  await rodDialog.getByLabel("기준 칸수", { exact: true }).selectOption("20");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("15000");
  await rodDialog.getByLabel("칸수별 가격 차이", { exact: true }).fill("5000");
  assert.equal(await rodDialog.getByLabel("적용 대상", { exact: true }).inputValue(), "used", "Reset must return the bulk target to used prices");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("new");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await noHorizontalOverflow(`stepped rod prices ${viewport.width}`);
    const saveBounds = await rodDialog.getByRole("button", { name: "가격표 저장", exact: true }).boundingBox();
    assert.ok(saveBounds && saveBounds.y >= 0 && saveBounds.y + saveBounds.height <= viewport.height, `Save must remain visible at ${viewport.width}px`);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.screenshot({ path: "outputs/next-migration/rod-stepped-pricing-laptop.png", fullPage: false });
  await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).fill("22000");
  await rodDialog.getByRole("button", { name: "가격표 저장", exact: true }).click();
  await rodDialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).waitFor();

  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).click();
  rodDialog = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  assert.equal(await rodDialog.getByLabel("18칸 신품가", { exact: true }).inputValue(), "10000");
  assert.equal(await rodDialog.getByLabel("20칸 신품가", { exact: true }).inputValue(), "15000");
  assert.equal(await rodDialog.getByLabel("22칸 중고 판매가", { exact: true }).inputValue(), "20000");
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).inputValue(), "22000");
  await rodDialog.getByRole("button", { name: "칸수·가격 초기화", exact: true }).click();
  await rodDialog.getByRole("button", { name: "모두 초기화", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).count(), 0);
  await rodDialog.getByRole("button", { name: "취소", exact: true }).click();
  await rodDialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).click();
  rodDialog = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).inputValue(), "22000", "Reset is local until Save; canceling the editor must retain the stored table");
  await rodDialog.getByText("가격 일괄 입력", { exact: true }).click();
  await rodDialog.getByLabel("적용 대상", { exact: true }).selectOption("new");
  await rodDialog.getByLabel("기준 칸수", { exact: true }).selectOption("22");
  await rodDialog.getByLabel("기준 금액", { exact: true }).fill("20000");
  await rodDialog.getByLabel("칸수별 가격 차이", { exact: true }).fill("5000");
  await rodDialog.getByRole("button", { name: "선택 칸수에 적용", exact: true }).click();
  assert.equal(await rodDialog.getByLabel("18칸 신품가", { exact: true }).inputValue(), "10000");
  assert.equal(await rodDialog.getByLabel("20칸 신품가", { exact: true }).inputValue(), "15000");
  assert.equal(await rodDialog.getByLabel("22칸 신품가", { exact: true }).inputValue(), "20000");
  assert.equal(await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).inputValue(), "22000", "New-only generation in the edit dialog must preserve used overrides");
  await rodDialog.getByLabel("20칸 중고 판매가", { exact: true }).fill("24500");
  await rodDialog.getByLabel("18칸 신품가", { exact: true }).fill("");
  await rodDialog.getByRole("button", { name: "가격표 저장", exact: true }).click();
  await rodDialog.waitFor({ state: "hidden" });
  const savedRow = page.getByRole("row").filter({ has: page.getByRole("button", { name: `${rodName} 수정`, exact: true }) });
  assert.equal(await savedRow.locator('[data-label="신품가"]').innerText(), "15,000원 ~ 20,000원", "A blank new price is saved as not entered");
  assert.equal(await savedRow.locator('[data-label="중고 판매가"]').innerText(), "10,000원 ~ 24,500원");
  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).click();
  rodDialog = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  assert.equal(await rodDialog.getByLabel("18칸 신품가", { exact: true }).inputValue(), "");
  await rodDialog.getByRole("button", { name: "취소", exact: true }).click();
  await rodDialog.waitFor({ state: "hidden" });
  await page.getByLabel("낚시대 검색", { exact: true }).fill(rodName);
  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "독야1 수정", exact: true }).count(), 0, "Search should hide unrelated rods");
  await noHorizontalOverflow("laptop rods 1366x768");
  await page.getByLabel("낚시대 검색", { exact: true }).fill("");
  const catalogRows = page.getByRole("table").getByRole("row").filter({ has: page.getByRole("cell") });
  const rowHeight = await catalogRows.first().evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(rowHeight <= 56, `Catalog rows should fit laptop screens, received ${rowHeight}px`);
  await page.setViewportSize({ width: 1280, height: 720 });
  await noHorizontalOverflow("laptop rods 1280x720");
  const compactRowHeight = await catalogRows.first().evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(compactRowHeight <= 56, `1280px catalog row should stay compact, received ${compactRowHeight}px`);
  if (await page.getByRole("button", { name: "알림 닫기", exact: true }).count()) await page.getByRole("button", { name: "알림 닫기", exact: true }).click();
  await page.setViewportSize({ width: 1366, height: 768 });
  await noHorizontalOverflow("catalog screenshot 1366x768");
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.screenshot({ path: "outputs/next-migration/catalog-laptop.png", fullPage: false });

  await navigate("시스템 설정");
  await noHorizontalOverflow("laptop settings 1366x768");
  await page.setViewportSize({ width: 1280, height: 720 });
  await noHorizontalOverflow("laptop settings 1280x720");
  const beforeImport = await exportBrands();
  assert.ok(beforeImport.some((brand) => brand.name === renamedBrand));
  await page.getByLabel("브랜드 JSON 파일", { exact: true }).setInputFiles({
    name: "invalid-brands.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify([{ id: "duplicate", name: "첫 브랜드" }, { id: "duplicate", name: "두 번째 브랜드" }])),
  });
  await page.getByRole("alert").filter({ hasText: "중복" }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0, "An invalid JSON file must not open a replacement confirmation");
  assert.deepEqual(await exportBrands(), beforeImport, "Invalid imports must leave the catalog unchanged");

  await page.getByRole("button", { name: "기본 브랜드 불러오기", exact: true }).click();
  let replacementDialog = page.getByRole("dialog", { name: "브랜드 데이터 교체", exact: true });
  await replacementDialog.waitFor();
  assert.ok(await replacementDialog.getByRole("button", { name: "기존 데이터 교체", exact: true }).isEnabled());
  await replacementDialog.getByRole("button", { name: "취소", exact: true }).click();
  await replacementDialog.waitFor({ state: "hidden" });
  assert.deepEqual(await exportBrands(), beforeImport, "Canceling default data replacement must preserve existing brands");

  await page.getByLabel("브랜드 JSON 파일", { exact: true }).setInputFiles({
    name: "brands-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(beforeImport)),
  });
  replacementDialog = page.getByRole("dialog", { name: "브랜드 데이터 교체", exact: true });
  await replacementDialog.waitFor();
  await replacementDialog.getByRole("button", { name: "취소", exact: true }).click();
  await replacementDialog.waitFor({ state: "hidden" });
  assert.deepEqual(await exportBrands(), beforeImport, "Canceling JSON replacement must preserve existing brands");

  await page.setViewportSize({ width: 390, height: 844 });
  await navigate("브랜드 관리");
  await noHorizontalOverflow("mobile brands");
  await page.getByRole("button", { name: `${renamedBrand} 수정`, exact: true }).click();
  brandDialog = page.getByRole("dialog", { name: "브랜드 수정", exact: true });
  await brandDialog.waitFor();
  await noHorizontalOverflow("mobile brand editor");
  await brandDialog.getByRole("button", { name: "취소", exact: true }).click();
  await navigate("낚시대 관리");
  await noHorizontalOverflow("mobile rods");
  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).click();
  rodDialog = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  await rodDialog.waitFor();
  await noHorizontalOverflow("mobile rod editor");
  await rodDialog.getByRole("button", { name: "취소", exact: true }).click();
  await rodDialog.waitFor({ state: "hidden" });
  if (await page.getByRole("button", { name: "알림 닫기", exact: true }).count()) await page.getByRole("button", { name: "알림 닫기", exact: true }).click();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.screenshot({ path: "outputs/next-migration/catalog-mobile.png", fullPage: true });
  await navigate("시스템 설정");
  await noHorizontalOverflow("mobile system settings");

  await page.setViewportSize({ width: 1366, height: 768 });
  await navigate("브랜드 관리");
  await page.getByRole("button", { name: `${renamedBrand} 삭제`, exact: true }).click();
  const brandDeleteDialog = page.getByRole("dialog", { name: "브랜드 삭제", exact: true });
  await brandDeleteDialog.waitFor();
  assert.match(await brandDeleteDialog.innerText(), /함께 삭제되지 않습니다/);
  await brandDeleteDialog.getByRole("button", { name: "삭제", exact: true }).click();
  await brandDeleteDialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: `${renamedBrand} 수정`, exact: true }).count(), 0);

  await navigate("낚시대 관리");
  await page.getByLabel("낚시대 검색", { exact: true }).fill(rodName);
  await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).waitFor();
  await page.getByText("삭제된 브랜드", { exact: true }).waitFor();
  await page.getByRole("button", { name: `${rodName} 삭제`, exact: true }).click();
  const rodDeleteDialog = page.getByRole("dialog", { name: "낚시대 삭제", exact: true });
  await rodDeleteDialog.getByRole("button", { name: "삭제", exact: true }).click();
  await rodDeleteDialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: `${rodName} 수정`, exact: true }).count(), 0);
  await page.getByText("검색 결과가 없습니다", { exact: true }).waitFor();
  await navigate("새 견적 만들기");
  if (originalViewport) await page.setViewportSize(originalViewport);
}

const moneyRange = (values: number[]) => { const minimum = Math.min(...values), maximum = Math.max(...values); return minimum === maximum ? formatMoney(minimum) : `${formatMoney(minimum)} ~ ${formatMoney(maximum)}`; };

/** The demo catalogue a freshly loaded page starts from. */
function initialDemoCatalog(): Promise<{ brands: Brand[]; rods: FishingRod[] }> {
  return demoCatalog(new DemoRepository());
}
function demoCatalog(repository: DemoRepository): Promise<{ brands: Brand[]; rods: FishingRod[] }> {
  return new Promise(resolve => {
    let brands: Brand[] = [];
    const stopBrands = repository.watchBrands(value => { brands = value; });
    const stopRods = repository.watchRods(rods => queueMicrotask(() => { stopBrands(); stopRods(); resolve({ brands, rods }); }));
  });
}

/** Expectations come from the planner run on the shipped list, not from particular entries. */
async function reviewedRodImportFlow(page: Page, navigate: (name: string) => Promise<void>, noHorizontalOverflow: (label: string) => Promise<void>) {
  const { brands, rods } = await initialDemoCatalog();
  const entries = validateReviewedRods(JSON.parse(await readFile(new URL("../src/lib/data/reviewed-rods.json", import.meta.url), "utf8")));
  const plan = planRodImport(brands, rods, entries);
  const pending = plan.entries.filter(entry => entry.action !== "unchanged");
  await page.setViewportSize({ width: 1280, height: 720 });
  await navigate("낚시대 관리");
  await page.getByRole("button", { name: "검토 낚시대 등록", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "검토 낚시대 등록", exact: true });
  await dialog.waitFor();
  if (!pending.length) {
    await dialog.getByText(/등록할 낚시대가 없습니다/).waitFor();
    await dialog.getByRole("button", { name: "취소", exact: true }).click();
    return;
  }
  const rows = dialog.getByTestId("rod-import-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), pending.length, "Every entry to create or fill must be listed");
  const summary = await dialog.innerText();
  for (const text of [`새 낚시대 ${plan.created}종`, `빈칸 보완 ${plan.updated}종`, `이미 반영 ${plan.unchanged}종`, `새 브랜드 ${plan.newBrands.length}개`]) assert.ok(summary.includes(text), `Summary must show ${text}`);
  assert.ok(summary.includes("0원으로 입력된 가격은 빈칸으로 봅니다"), "The hint must say a 0 price counts as blank");
  await dialog.getByLabel("처리 구분", { exact: true }).selectOption("create");
  assert.equal(await rows.count(), plan.created);
  await dialog.getByLabel("처리 구분", { exact: true }).selectOption("all");
  const register = dialog.getByRole("button", { name: `선택한 ${pending.length}종 등록`, exact: true });
  assert.ok(await register.isEnabled());
  const selectAll = dialog.getByRole("checkbox", { name: "보이는 항목 모두 선택", exact: true });
  await selectAll.uncheck();
  assert.ok(await dialog.getByRole("button", { name: "선택한 0종 등록", exact: true }).isDisabled(), "Nothing selected must disable registration");
  await selectAll.check();
  const first = pending[0];
  const expand = rows.first().getByRole("button", { name: first.entry.name, exact: true });
  await expand.click();
  assert.equal(await expand.getAttribute("aria-expanded"), "true");
  await dialog.locator("table table").first().waitFor();
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await noHorizontalOverflow(`reviewed rod dialog ${viewport.width}`);
    const bounds = await register.boundingBox();
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= viewport.height && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width, `Registration must stay reachable at ${viewport.width}px`);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.screenshot({ path: `outputs/next-migration/rod-import-${viewport.width}.png`, fullPage: false });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await register.click();
  await dialog.waitFor({ state: "hidden" });

  const created = pending.find(entry => entry.action === "create" && Object.keys(entry.addedNewPrices).length);
  if (created) {
    await page.getByLabel("낚시대 검색", { exact: true }).fill(created.entry.name);
    const row = page.getByRole("row").filter({ has: page.getByRole("button", { name: `${created.entry.name} 수정`, exact: true }) });
    await row.first().waitFor();
    assert.equal(await row.first().locator('[data-label="신품가"]').innerText(), moneyRange(Object.values(created.addedNewPrices)), "A registered rod shows its new prices");
  }
  // Every positive price the demo catalogue had before registration must survive it.
  const touched = rods.find(rod => pending.some(entry => entry.rodId === rod.id)) ?? rods[0];
  await page.getByLabel("낚시대 검색", { exact: true }).fill(touched.name);
  await page.getByRole("button", { name: `${touched.name} 수정`, exact: true }).click();
  const editor = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  for (const [length, price] of Object.entries(touched.usedLengthPrices)) if (price > 0) assert.equal(await editor.getByLabel(`${length}칸 중고 판매가`, { exact: true }).inputValue(), String(price), `${touched.name} ${length}칸 used price must not change`);
  for (const [length, price] of Object.entries(touched.newLengthPrices)) if (price > 0) assert.equal(await editor.getByLabel(`${length}칸 신품가`, { exact: true }).inputValue(), String(price));
  const filled = pending.find(entry => entry.rodId === touched.id);
  for (const [length, price] of Object.entries(filled?.addedNewPrices ?? {})) assert.equal(await editor.getByLabel(`${length}칸 신품가`, { exact: true }).inputValue(), String(price), "Blank new prices must be filled");
  await editor.getByRole("button", { name: "취소", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await page.getByLabel("낚시대 검색", { exact: true }).fill("");

  if (created) {
    await navigate("새 견적 만들기");
    await page.getByRole("button", { name: "낚시대 추가", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "낚시대 담기", exact: true });
    await picker.getByLabel("낚시대 선택", { exact: true }).selectOption({ label: `[${created.brandName}] ${created.entry.name}` });
    const text = await picker.innerText();
    for (const price of Object.values(created.addedNewPrices)) assert.ok(text.includes(`신품가 ${formatMoney(price)}`), "The picker shows new prices as reference");
    if (created.lengths.some(length => !(created.usedLengthPrices[length] > 0))) assert.ok(text.includes("중고 판매가 미입력"), "Lengths without a used price say so");
    await picker.getByRole("button", { name: "닫기", exact: true }).click();
    await picker.waitFor({ state: "hidden" });
  }
}

/**
 * 가격 정정 after the reviewed import registered every pending entry. Expectations come from the same
 * import run in memory and the planner fed like the page (shipped list and history plus the demo entries).
 */
async function rodPriceCorrectionFlow(page: Page, navigate: (name: string) => Promise<void>, noHorizontalOverflow: (label: string) => Promise<void>) {
  const shipped = JSON.parse(await readFile(new URL("../src/lib/data/reviewed-rods.json", import.meta.url), "utf8")) as unknown[];
  const shippedHistory = JSON.parse(await readFile(new URL("../src/lib/data/reviewed-rod-price-history.json", import.meta.url), "utf8")) as unknown[];
  const entries = validateReviewedRods([...shipped, ...demoReviewedRods]);
  const history = validateReviewedRodPriceHistory([...shippedHistory, ...demoReviewedRodHistory]);
  const simulated = new DemoRepository();
  await simulated.importRods(validateReviewedRods(shipped));
  const { brands, rods } = await demoCatalog(simulated);
  const plan = planRodCorrections(brands, rods, entries, history);
  const dokya = plan.entries.find(entry => entry.rodId === "rod-1");
  const example = plan.entries.find(entry => entry.rodId === "rod-3");
  assert.ok(dokya && example, "The demo rods must have corrections");
  assert.deepEqual(dokya.corrections, [{ length: 28, from: 210000, to: 198000 }, { length: 36, from: 290000, to: null }]);
  assert.deepEqual(example.corrections, [{ length: 30, from: 150000, to: 128000 }], "A 신품가 typed by hand (정정 예시대 32칸 99,000원) is not proposed");

  await page.setViewportSize({ width: 1280, height: 720 });
  await navigate("낚시대 관리");
  const open = page.getByTestId("rod-correction-open");
  await page.waitForFunction(count => document.querySelector('[data-testid="rod-correction-open"]')?.textContent?.includes(`${count}칸`), plan.cells);
  assert.match(await open.innerText(), new RegExp(`가격 정정\\s*${plan.cells}칸`));
  assert.ok(await open.isEnabled());
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await noHorizontalOverflow(`rod management with correction button ${viewport.width}`);
    const bounds = await open.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width, `The correction button must be visible at ${viewport.width}px`);
    await page.screenshot({ path: `outputs/next-migration/rod-correction-button-${viewport.width}.png`, fullPage: false });
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // Keyboard: the button opens with Enter, Escape closes like the import dialog.
  await open.focus();
  await page.keyboard.press("Enter");
  let dialog = page.getByRole("dialog", { name: "가격 정정", exact: true });
  await dialog.waitFor();
  assert.ok(await dialog.evaluate(element => element.contains(document.activeElement)), "Focus moves into the dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await open.click();
  dialog = page.getByRole("dialog", { name: "가격 정정", exact: true });
  const groups = dialog.getByTestId("rod-correction-group");
  await groups.first().waitFor();
  assert.equal(await groups.count(), plan.entries.length, "Every rod with a correction is listed");
  assert.equal(await dialog.getByTestId("rod-correction-cell").count(), plan.cells, "Every corrected cell is a row");
  const text = await dialog.innerText();
  assert.ok(text.includes(`정정할 신품가 ${plan.cells}칸`));
  assert.ok(text.includes("직접 수정한 가격"), "The hint says prices edited by hand are not included");
  const confirm = dialog.getByRole("button", { name: `선택한 ${plan.cells}칸 정정`, exact: true });
  assert.ok(await confirm.isEnabled());

  await dialog.getByLabel("정정 낚시대 검색", { exact: true }).fill("독야1");
  const dokyaGroup = groups.filter({ has: page.getByRole("checkbox", { name: "송원 독야1 정정", exact: true }) });
  await dokyaGroup.waitFor();
  const dokyaRows = await dokyaGroup.getByTestId("rod-correction-cell").allInnerTexts();
  assert.match(dokyaRows[0], /28칸[\s\S]*210,000원[\s\S]*198,000원[\s\S]*−12,000원/);
  assert.match(dokyaRows[1], /36칸[\s\S]*290,000원[\s\S]*비움/);
  await dialog.getByLabel("정정 구분", { exact: true }).selectOption("clear");
  assert.equal(await dokyaGroup.getByTestId("rod-correction-cell").count(), 1, "The filter shows only cleared cells");
  await dialog.getByLabel("정정 구분", { exact: true }).selectOption("all");
  // Deselect 독야1 with the keyboard.
  const dokyaCheck = dialog.getByRole("checkbox", { name: "송원 독야1 정정", exact: true });
  await dokyaCheck.focus();
  await page.keyboard.press("Space");
  assert.equal(await dokyaCheck.isChecked(), false);
  await dialog.getByLabel("정정 낚시대 검색", { exact: true }).fill("");
  const selectedCells = plan.cells - dokya.corrections.length;
  const confirmSelected = dialog.getByRole("button", { name: `선택한 ${selectedCells}칸 정정`, exact: true });
  await confirmSelected.waitFor();
  assert.ok(await dialog.getByRole("checkbox", { name: "송원 정정 예시대 정정", exact: true }).isChecked(), "Other rods stay selected");
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await noHorizontalOverflow(`rod correction dialog ${viewport.width}`);
    const bounds = await confirmSelected.boundingBox();
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= viewport.height && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width, `Correction must stay reachable at ${viewport.width}px`);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.screenshot({ path: `outputs/next-migration/rod-correction-dialog-${viewport.width}.png`, fullPage: false });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await confirmSelected.click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText(new RegExp(`낚시대 ${plan.entries.length - 1}종의 신품가 ${selectedCells}칸을 정정했습니다`)).waitFor();

  // The list and the stored prices reflect the correction; the deselected rod and used prices are unchanged.
  await page.getByLabel("낚시대 검색", { exact: true }).fill("정정 예시대");
  const exampleRow = page.getByRole("row").filter({ has: page.getByRole("button", { name: "정정 예시대 수정", exact: true }) });
  assert.equal(await exampleRow.locator('[data-label="신품가"]').innerText(), moneyRange([99000, 128000]));
  await page.getByRole("button", { name: "정정 예시대 수정", exact: true }).click();
  let editor = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  assert.equal(await editor.getByLabel("30칸 신품가", { exact: true }).inputValue(), "128000");
  assert.equal(await editor.getByLabel("32칸 신품가", { exact: true }).inputValue(), "99000", "A price typed by hand stays");
  assert.equal(await editor.getByLabel("30칸 중고 판매가", { exact: true }).inputValue(), "70000");
  assert.equal(await editor.getByLabel("32칸 중고 판매가", { exact: true }).inputValue(), "80000");
  await editor.getByRole("button", { name: "취소", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await page.getByLabel("낚시대 검색", { exact: true }).fill("독야1");
  await page.getByLabel("브랜드 필터", { exact: true }).selectOption({ label: "송원" });
  await page.getByRole("button", { name: "독야1 수정", exact: true }).click();
  editor = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  assert.equal(await editor.getByLabel("28칸 신품가", { exact: true }).inputValue(), "210000", "A deselected rod is not corrected");
  assert.equal(await editor.getByLabel("36칸 신품가", { exact: true }).inputValue(), "290000");
  await editor.getByRole("button", { name: "취소", exact: true }).click();
  await editor.waitFor({ state: "hidden" });

  // The rest can be corrected later; afterwards nothing is offered.
  await page.waitForFunction(count => document.querySelector('[data-testid="rod-correction-open"]')?.textContent?.includes(`${count}칸`), dokya.corrections.length);
  await open.click();
  dialog = page.getByRole("dialog", { name: "가격 정정", exact: true });
  await dialog.getByRole("button", { name: `선택한 ${dokya.corrections.length}칸 정정`, exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "독야1 수정", exact: true }).click();
  editor = page.getByRole("dialog", { name: "낚시대 수정", exact: true });
  assert.equal(await editor.getByLabel("28칸 신품가", { exact: true }).inputValue(), "198000");
  assert.equal(await editor.getByLabel("36칸 신품가", { exact: true }).inputValue(), "", "A 신품가 the list no longer has is cleared");
  assert.equal(await editor.getByLabel("36칸 중고 판매가", { exact: true }).inputValue(), "120000", "The length and its used price stay");
  await editor.getByRole("button", { name: "취소", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  assert.match(await open.innerText(), /없음/);
  assert.ok(await open.isDisabled(), "Nothing to correct disables the action");
  await page.getByLabel("브랜드 필터", { exact: true }).selectOption("");
  await page.getByLabel("낚시대 검색", { exact: true }).fill("");
}
