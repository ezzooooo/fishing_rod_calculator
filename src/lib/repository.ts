import { normalizeFishingRod, quoteTotals, rodStorageFields, validateQuote, type Brand, type FishingRod, type QuoteRecord } from './domain';
import { cloneEquipmentItem, normalizeEquipmentCategory, type EquipmentCategory, type EquipmentProduct } from './equipment';
import { brandKey, type BrandImportResult, type BrandInput } from './brands';
import type { EquipmentCategoryImportAliases, EquipmentCategoryImportResult } from './equipment-category-import';
import type { PurchaseOutcomeInput } from './purchase-outcome';
import { planRodFill, reviewedRodNames, type ReviewedRod, type RodImportPlanEntry, type RodImportResult } from './rod-import';
import { planRodPriceCorrection, type ReviewedRodHistoryPrices, type ReviewedRodPriceHistory, type RodCorrection, type RodCorrectionResult } from './rod-price-correction';

export type QuoteInput = Pick<QuoteRecord, 'title' | 'note' | 'customerName' | 'mode' | 'items'>;
type Receive<T> = (value: T) => void;
type Fail = (error: Error) => void;
export interface AppRepository {
  watchBrands(receive: Receive<Brand[]>, fail: Fail): () => void;
  watchRods(receive: Receive<FishingRod[]>, fail: Fail): () => void;
  watchEquipmentCategories(receive: Receive<EquipmentCategory[]>, fail: Fail): () => void;
  watchEquipmentProducts(receive: Receive<EquipmentProduct[]>, fail: Fail): () => void;
  saveEquipmentCategory(value: EquipmentCategory, original?: {updatedAt?: string | null} | null): Promise<void>;
  importEquipmentCategories(drafts: readonly EquipmentCategory[], aliases?: EquipmentCategoryImportAliases): Promise<EquipmentCategoryImportResult>;
  deleteEquipmentCategory(id: string): Promise<void>;
  saveEquipmentProduct(value: EquipmentProduct, original?: {updatedAt?: string | null} | null): Promise<void>;
  deleteEquipmentProduct(id: string): Promise<void>;
  watchQuotes(receive: Receive<QuoteRecord[]>, fail: Fail): () => void;
  watchQuote(id: string, receive: Receive<QuoteRecord | null>, fail: Fail): () => void;
  createBrand(name: string, aliases?: readonly string[]): Promise<Brand>;
  updateBrand(id: string, name: string, aliases?: readonly string[]): Promise<Brand>;
  importBrands(entries: readonly BrandInput[]): Promise<BrandImportResult>;
  deleteBrand(id: string): Promise<void>;
  saveRod(rod: FishingRod, original?: {updatedAt?: string | null} | null): Promise<void>;
  importRods(entries: readonly ReviewedRod[]): Promise<RodImportResult>;
  /** Corrects stored 신품가 that an earlier reviewed list shipped (see `rod-price-correction.ts`). */
  correctRodPrices(entries: readonly ReviewedRod[], history: readonly ReviewedRodPriceHistory[]): Promise<RodCorrectionResult>;
  deleteRod(id: string): Promise<void>;
  replaceBrands(brands: Brand[]): Promise<void>;
  replaceRods(rods: FishingRod[]): Promise<void>;
  createQuote(input: QuoteInput): Promise<string>;
  updateQuote(record: QuoteRecord): Promise<void>;
  updatePurchaseOutcome(record: QuoteRecord, input: PurchaseOutcomeInput): Promise<void>;
  deleteQuote(id: string): Promise<void>;
}
export class QuoteConflictError extends Error {
  constructor() { super('다른 직원이 이 견적을 수정했습니다. 최신 내역을 확인한 뒤 다시 수정해주세요.'); this.name = 'QuoteConflictError'; }
}
export function documentId(id: string): string {
  if (typeof id !== 'string' || !id || id.length > 1500 || /[\x00-\x1f/]/u.test(id)) throw new Error('잘못된 문서 주소입니다.');
  return id;
}
export function requiredName(name: string): string {
  const value = name.trim();
  if (!value || value.length > 120) throw new Error('이름을 1~120자로 입력해주세요.');
  return value;
}
export function rodData(rod: FishingRod) {
  const value = normalizeFishingRod(rod as unknown as Record<string, unknown>, documentId(rod.id));
  requiredName(value.name);
  if (!value.brandId) throw new Error('브랜드를 선택해주세요.');
  // rodStorageFields also mirrors the used prices into lengthPrices / purchaseLengthPrices /
  // saleLengthPrices, which tabs still open on the previous version read.
  return { ...value, ...rodStorageFields(value), createdAt: value.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString() };
}
/** Document data of a reviewed rod that does not exist yet. */
export function importedRodData(entry: RodImportPlanEntry, id: string, now: string) {
  if (!entry.brandId) throw new Error(`‘${entry.brandName}’ 브랜드를 먼저 등록해주세요.`);
  return { ...rodData({ id, name: entry.entry.name, brandId: entry.brandId, minValue: 18, maxValue: 60, usedPrice: 0, lengths: entry.lengths, usedLengthPrices: entry.usedLengthPrices, newLengthPrices: entry.newLengthPrices, createdAt: now }), updatedAt: now };
}
/**
 * Only the fields a fill-only import changes on an existing rod. The price maps are written whole,
 * not as dotted field paths: most production documents are old-shape without `usedLengthPrices`, and
 * creating that field with only the added keys would hide the prices still stored in the purchase map.
 */
export function importedRodUpdate(entry: Pick<RodImportPlanEntry, 'lengths' | 'usedLengthPrices' | 'newLengthPrices'>, rod: FishingRod, now: string) {
  const { lengths, usedLengthPrices, newLengthPrices, usedPrice, minValue, maxValue, lengthPrices, purchaseLengthPrices, saleLengthPrices } = rodStorageFields({ ...rod, lengths: entry.lengths, usedLengthPrices: entry.usedLengthPrices, newLengthPrices: entry.newLengthPrices });
  return { lengths, usedLengthPrices, newLengthPrices, usedPrice, minValue, maxValue, lengthPrices, purchaseLengthPrices, saleLengthPrices, updatedAt: now };
}
/** The part of a document transaction the per-rod fill uses. */
export interface RodFillTransaction<Reference> {
  get(reference: Reference): Promise<{ exists(): boolean; id: string; data(): Record<string, unknown> | undefined }>;
  update(reference: Reference, data: ReturnType<typeof importedRodUpdate>): unknown;
}
/**
 * Read-modify-write of one existing rod inside a transaction: the fill-only rule is applied again to
 * the fresh document, so a price entered by someone else after the preview is never overwritten.
 * Returns whether anything was written; a deleted rod or a rod with nothing left to add is untouched.
 */
export async function fillImportedRod<Reference>(transaction: RodFillTransaction<Reference>, reference: Reference, entry: ReviewedRod, now: string): Promise<boolean> {
  const snapshot = await transaction.get(reference);
  const data = snapshot.exists() ? snapshot.data() : undefined;
  if (!data) return false;
  const rod = normalizeFishingRod(data, snapshot.id);
  const fill = planRodFill(rod, entry);
  if (fill.action !== 'update') return false;
  transaction.update(reference, importedRodUpdate(fill, rod, now));
  return true;
}
/**
 * Only the 신품가 map (written whole) and the time. Used prices and legacy maps are not written. `lengths`
 * is written only when removing a cell would otherwise drop that length from an old document's lineup.
 */
export function correctedRodUpdate(raw: Record<string, unknown>, rod: FishingRod, correction: RodCorrection, now: string) {
  const lineup = normalizeFishingRod({ ...raw, newLengthPrices: correction.newLengthPrices }, rod.id).lengths;
  const kept = lineup.length === rod.lengths.length && lineup.every((length, index) => length === rod.lengths[index]);
  return { newLengthPrices: { ...correction.newLengthPrices }, ...(kept ? {} : { lengths: [...rod.lengths] }), updatedAt: now };
}
/** The part of a document transaction the per-rod price correction uses. */
export interface RodCorrectionTransaction<Reference> {
  get(reference: Reference): Promise<{ exists(): boolean; id: string; data(): Record<string, unknown> | undefined }>;
  update(reference: Reference, data: ReturnType<typeof correctedRodUpdate>): unknown;
}
/**
 * Read-modify-write of one rod inside a transaction: the correction rule is applied again to the fresh
 * document, so a 신품가 changed by hand after the preview (no longer an earlier reviewed value) stays.
 * Returns the number of corrected cells; a deleted or renamed rod, or one with nothing left, is untouched.
 */
export async function correctReviewedRod<Reference>(transaction: RodCorrectionTransaction<Reference>, reference: Reference, entry: ReviewedRod, history: ReviewedRodHistoryPrices, now: string): Promise<number> {
  const snapshot = await transaction.get(reference);
  const data = snapshot.exists() ? snapshot.data() : undefined;
  if (!data) return 0;
  const rod = normalizeFishingRod(data, snapshot.id);
  if (!reviewedRodNames(entry).has(brandKey(rod.name))) return 0;
  const correction = planRodPriceCorrection(rod, entry, history);
  if (!correction.corrections.length) return 0;
  transaction.update(reference, correctedRodUpdate(data, rod, correction, now));
  return correction.corrections.length;
}
export function quoteData(input: QuoteInput) {
  if (!['purchase','sale'].includes(input.mode) || !Array.isArray(input.items) ||
      input.items.some(item => item.kind!==undefined && item.kind!=='rod' && item.kind!=='equipment')) throw new Error('견적 구분을 확인해주세요.');
  validateQuote(input);
  const totals = quoteTotals(input.items);
  return { title: input.title.trim(), note: input.note.trim(), customerName: input.customerName.trim(), mode: input.mode, items: input.items.map(item => item.kind === 'equipment' ? cloneEquipmentItem(item) : ({ ...item })), totalQuantity: totals.totalQuantity, totalPrice: totals.totalPrice };
}
export function categoryImportData(raw: Record<string, unknown>, id: string): EquipmentCategory {
  const category = normalizeEquipmentCategory(raw, id);
  const groups = Array.isArray(raw.optionGroups) ? raw.optionGroups : [];
  // Keep unrecognized metadata too; this import only appends missing template data.
  return { ...raw, ...category, optionGroups: category.optionGroups.map((group, index) => {
    const stored = groups[index] as Record<string, unknown>;
    const choices = Array.isArray(stored?.choices) ? stored.choices : [];
    return { ...stored, ...group, choices: group.choices.map((choice, choiceIndex) => ({ ...choices[choiceIndex], ...choice })) };
  }) };
}
export function asError(error: unknown): Error { return error instanceof Error ? error : new Error('요청을 처리하지 못했습니다. 다시 시도해주세요.'); }
