import { addDoc, collection, deleteDoc, doc, getDocs, onSnapshot, orderBy, query, runTransaction, serverTimestamp, setDoc, writeBatch, type DocumentData, type DocumentReference, type Firestore, type Transaction } from 'firebase/firestore';
import { normalizeBrand, normalizeFishingRod, normalizeQuoteRecord, quoteTotals, rodStorageFields, validateQuote, type Brand, type FishingRod, type QuoteRecord } from './domain';
import { cloneEquipmentItem, normalizeEquipmentCategory, normalizeEquipmentProduct, validateEquipmentCategory, validateEquipmentProduct, type EquipmentCategory, type EquipmentProduct } from './equipment';
import { activeBrands, assertBrandAvailable, assertBrandDeletable, brandDocumentId, brandKey, mergedBrandIdsFor, normalizeBrandAliases, planBrandImport, resolveBrandId, validateBrandInput, type BrandImportResult, type BrandInput } from './brands';
import { planEquipmentCategoryImport, type EquipmentCategoryImportAliases, type EquipmentCategoryImportResult } from './equipment-category-import';
import { buildPurchaseOutcome, emptyPurchaseOutcome, type PurchaseOutcomeInput } from './purchase-outcome';
import { planRodFill, planRodImport, reviewedRodNames, RodImportPartialError, validateReviewedRods, type ReviewedRod, type RodImportPlanEntry, type RodImportResult } from './rod-import';
import { planRodCorrections, planRodPriceCorrection, RodCorrectionPartialError, validateReviewedRodPriceHistory, type ReviewedRodHistoryPrices, type ReviewedRodPriceHistory, type RodCorrection, type RodCorrectionResult } from './rod-price-correction';

export type QuoteInput = Pick<QuoteRecord, 'title' | 'note' | 'customerName' | 'mode' | 'items'>;
type Receive<T> = (value: T) => void;
type Fail = (error: Error) => void;
export interface AppRepository {
  watchBrands(receive: Receive<Brand[]>, fail: Fail): () => void;
  watchRods(receive: Receive<FishingRod[]>, fail: Fail): () => void;
  watchEquipmentCategories(receive: Receive<EquipmentCategory[]>, fail: Fail): () => void;
  watchEquipmentProducts(receive: Receive<EquipmentProduct[]>, fail: Fail): () => void;
  saveEquipmentCategory(value: EquipmentCategory): Promise<void>;
  importEquipmentCategories(drafts: readonly EquipmentCategory[], aliases?: EquipmentCategoryImportAliases): Promise<EquipmentCategoryImportResult>;
  deleteEquipmentCategory(id: string): Promise<void>;
  saveEquipmentProduct(value: EquipmentProduct): Promise<void>;
  deleteEquipmentProduct(id: string): Promise<void>;
  watchQuotes(receive: Receive<QuoteRecord[]>, fail: Fail): () => void;
  watchQuote(id: string, receive: Receive<QuoteRecord | null>, fail: Fail): () => void;
  createBrand(name: string, aliases?: readonly string[]): Promise<Brand>;
  updateBrand(id: string, name: string, aliases?: readonly string[]): Promise<Brand>;
  importBrands(entries: readonly BrandInput[]): Promise<BrandImportResult>;
  deleteBrand(id: string): Promise<void>;
  saveRod(rod: FishingRod): Promise<void>;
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
function documentId(id: string): string {
  if (!id || id.includes('/')) throw new Error('잘못된 문서 주소입니다.');
  return id;
}
function requiredName(name: string): string {
  const value = name.trim();
  if (!value || value.length > 120) throw new Error('이름을 1~120자로 입력해주세요.');
  return value;
}
function rodData(rod: FishingRod) {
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
/** The part of a Firestore transaction the per-rod fill uses. */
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
/** The part of a Firestore transaction the per-rod price correction uses. */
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
const ROD_FILL_GROUP = 10;
function quoteData(input: QuoteInput) {
  validateQuote(input);
  const totals = quoteTotals(input.items);
  return { title: input.title.trim(), note: input.note.trim(), customerName: input.customerName.trim(), mode: input.mode, items: input.items.map(item => item.kind === 'equipment' ? cloneEquipmentItem(item) : ({ ...item })), totalQuantity: totals.totalQuantity, totalPrice: totals.totalPrice };
}
function categoryImportData(raw: Record<string, unknown>, id: string): EquipmentCategory {
  const category = normalizeEquipmentCategory(raw, id);
  const groups = Array.isArray(raw.optionGroups) ? raw.optionGroups : [];
  // Keep unrecognized metadata too; this import only appends missing template data.
  return { ...raw, ...category, optionGroups: category.optionGroups.map((group, index) => {
    const stored = groups[index] as Record<string, unknown>;
    const choices = Array.isArray(stored?.choices) ? stored.choices : [];
    return { ...stored, ...group, choices: group.choices.map((choice, choiceIndex) => ({ ...choices[choiceIndex], ...choice })) };
  }) };
}
export class FirebaseRepository implements AppRepository {
  constructor(private readonly database: Firestore, private readonly session: () => { uid: string | null; authorized: boolean }) {}
  private authorize() {
    const session = this.session();
    if (!session.authorized || !session.uid) throw new Error('로그인한 직원만 데이터를 변경할 수 있습니다.');
    return session.uid;
  }
  watchBrands(receive: Receive<Brand[]>, fail: Fail) {
    this.authorize();
    return onSnapshot(collection(this.database, 'brands'), snapshot => {
      try { receive(activeBrands(snapshot.docs.map(value => normalizeBrand(value.data(), value.id))).sort((a,b) => a.name.localeCompare(b.name, 'ko'))); } catch(error) { fail(asError(error)); }
    }, fail);
  }
  watchRods(receive: Receive<FishingRod[]>, fail: Fail) {
    return this.watchBrandedCollection('fishing_rods', normalizeFishingRod, receive, fail);
  }
  watchEquipmentCategories(receive: Receive<EquipmentCategory[]>, fail: Fail) {
    this.authorize();
    return onSnapshot(collection(this.database, 'equipment_categories'), snapshot => {
      try { receive(snapshot.docs.map(value => { const category = normalizeEquipmentCategory(value.data(), value.id); validateEquipmentCategory(category); return category; }).sort((a,b) => a.name.localeCompare(b.name, 'ko'))); } catch(error) { fail(asError(error)); }
    }, fail);
  }
  watchEquipmentProducts(receive: Receive<EquipmentProduct[]>, fail: Fail) {
    return this.watchBrandedCollection('equipment_products', (raw, id) => { const product = normalizeEquipmentProduct(raw, id); validateEquipmentProduct(product); return product; }, receive, fail);
  }
  private watchBrandedCollection<T extends { name: string; brandId: string }>(path: string, normalize: (raw: Record<string, unknown>, id: string) => T, receive: Receive<T[]>, fail: Fail) {
    this.authorize();
    let brands: Brand[] | null = null;
    let values: T[] | null = null;
    const publish = () => {
      if (!brands || !values) return;
      receive(values.map(value => ({ ...value, brandId: resolveBrandId(brands!, value.brandId) })).sort((a, b) => a.name.localeCompare(b.name, 'ko')));
    };
    const stopBrands = onSnapshot(collection(this.database, 'brands'), snapshot => {
      try { brands = snapshot.docs.map(value => normalizeBrand(value.data(), value.id)); publish(); } catch (error) { fail(asError(error)); }
    }, fail);
    const stopValues = onSnapshot(collection(this.database, path), snapshot => {
      try { values = snapshot.docs.map(value => normalize(value.data(), value.id)); publish(); } catch (error) { fail(asError(error)); }
    }, fail);
    return () => { stopBrands(); stopValues(); };
  }
  async saveEquipmentCategory(value: EquipmentCategory) {
    this.authorize(); validateEquipmentCategory(value);
    const category = normalizeEquipmentCategory(value as unknown as Record<string,unknown>, documentId(value.id));
    await setDoc(doc(this.database, 'equipment_categories', category.id), { ...category, createdAt:value.createdAt??new Date().toISOString(), updatedAt:new Date().toISOString() });
  }
  async importEquipmentCategories(drafts: readonly EquipmentCategory[], aliases: EquipmentCategoryImportAliases = {}): Promise<EquipmentCategoryImportResult> {
    this.authorize();
    const initial = planEquipmentCategoryImport([], drafts, aliases);
    if (initial.conflicts) throw new Error(`분류 초안이 겹치는 항목 ${initial.conflicts}개가 있습니다. 미리보기를 다시 확인해주세요.`);
    const inventory = await getDocs(collection(this.database, 'equipment_categories'));
    const ids = [...new Set([...inventory.docs.map(value => value.id), ...drafts.map(value => value.id)])];
    if (ids.length > 400) throw new Error('분류가 400개를 초과해 한 번에 등록할 수 없습니다.');
    return runTransaction(this.database, async transaction => {
      this.authorize();
      const latest = await Promise.all(ids.map(id => transaction.get(doc(this.database, 'equipment_categories', documentId(id)))));
      const existing = latest.filter(value => value.exists()).map(value => categoryImportData(value.data()!, value.id));
      const plan = planEquipmentCategoryImport(existing, drafts, aliases);
      if (plan.conflicts) throw new Error(`기존 분류와 안전하게 연결할 수 없는 항목 ${plan.conflicts}개가 있습니다. 미리보기를 다시 확인해주세요.`);
      const now = new Date().toISOString();
      for (const entry of plan.entries) {
        const reference = doc(this.database, 'equipment_categories', entry.category.id);
        if (entry.action === 'create') transaction.set(reference, { ...entry.category, createdAt: now, updatedAt: now });
        if (entry.action === 'update') transaction.update(reference, { optionGroups: entry.category.optionGroups, updatedAt: now });
      }
      return { created: plan.created, updated: plan.updated, unchanged: plan.unchanged };
    });
  }
  async deleteEquipmentCategory(id: string) { this.authorize(); await deleteDoc(doc(this.database,'equipment_categories',documentId(id))); }
  async saveEquipmentProduct(value: EquipmentProduct) {
    this.authorize(); validateEquipmentProduct(value);
    const product = normalizeEquipmentProduct(value as unknown as Record<string,unknown>, documentId(value.id));
    await setDoc(doc(this.database, 'equipment_products', product.id), { ...product, createdAt:value.createdAt??new Date().toISOString(), updatedAt:new Date().toISOString() });
  }
  async deleteEquipmentProduct(id: string) { this.authorize(); await deleteDoc(doc(this.database,'equipment_products',documentId(id))); }
  watchQuotes(receive: Receive<QuoteRecord[]>, fail: Fail) {
    this.authorize();
    return onSnapshot(query(collection(this.database, 'quote_records'), orderBy('createdAt','desc')), snapshot => {
      try { receive(snapshot.docs.map(value => normalizeQuoteRecord(value.data(), value.id))); } catch(error) { fail(asError(error)); }
    }, fail);
  }
  watchQuote(id: string, receive: Receive<QuoteRecord | null>, fail: Fail) {
    this.authorize();
    return onSnapshot(doc(this.database,'quote_records',documentId(id)), snapshot => {
      try { receive(snapshot.exists() ? normalizeQuoteRecord(snapshot.data(),snapshot.id) : null); } catch(error) { fail(asError(error)); }
    }, fail);
  }
  private async brandTransaction<T>(names: readonly string[], apply: (transaction: Transaction, brands: Brand[]) => T): Promise<T> {
    this.authorize();
    const existing = await getDocs(collection(this.database, 'brands'));
    const ids = [...new Set([...existing.docs.map(value => value.id), ...names.map(brandDocumentId)])];
    return runTransaction(this.database, async transaction => {
      this.authorize();
      // Read again inside the transaction, so edits/deletions since preview cannot be overwritten.
      const latest = await Promise.all(ids.map(id => transaction.get(doc(this.database, 'brands', documentId(id)))));
      return apply(transaction, latest.filter(value => value.exists()).map(value => normalizeBrand(value.data()!, value.id)));
    });
  }
  async createBrand(name: string, aliases?: readonly string[]): Promise<Brand> {
    this.authorize();
    const value = validateBrandInput({ name, aliases });
    return this.brandTransaction([value.name], (transaction, brands) => {
      assertBrandAvailable(brands, value);
      const id = brandDocumentId(value.name);
      if (brands.some(brand => brand.id === id)) throw new Error('브랜드 주소가 기존 데이터와 겹칩니다. 이름을 확인해주세요.');
      const data = { ...value, createdAt: new Date().toISOString(), updatedAt: null };
      transaction.set(doc(this.database, 'brands', id), data);
      return normalizeBrand(data, id);
    });
  }
  async updateBrand(id: string, name: string, aliases?: readonly string[]): Promise<Brand> {
    this.authorize(); documentId(id);
    validateBrandInput({ name, aliases });
    return this.brandTransaction([name], (transaction, brands) => {
      const previous = brands.find(brand => brand.id === id);
      if (!previous) throw new Error('삭제된 브랜드입니다. 목록을 새로 불러와주세요.');
      if (resolveBrandId(brands, id) !== id) throw new Error('다른 대표명에 연결된 브랜드입니다. 대표 브랜드를 수정해주세요.');
      const value = validateBrandInput({ name, aliases: [...(aliases ?? previous.aliases ?? []), ...(previous.name !== name.trim() ? [previous.name] : [])] });
      assertBrandAvailable(brands, value, id);
      const data = { ...value, updatedAt: new Date().toISOString() };
      transaction.update(doc(this.database, 'brands', id), data);
      return normalizeBrand({ ...previous, ...data }, id);
    });
  }
  async importBrands(entries: readonly BrandInput[]): Promise<BrandImportResult> {
    this.authorize();
    const inputs = entries.map(validateBrandInput);
    // Validate the complete request before opening the transaction or writing any document.
    planBrandImport([], inputs);
    return this.brandTransaction(inputs.map(value => value.name), (transaction, brands) => {
      const plan = planBrandImport(brands, inputs);
      if (plan.conflicts) throw new Error(`브랜드 이름 또는 별칭이 겹치는 항목 ${plan.conflicts}개가 있습니다. 미리보기를 다시 확인해주세요.`);
      const now = new Date().toISOString();
      for (const entry of plan.entries) {
        if (entry.action === 'unchanged') continue;
        const value = { name: entry.name, aliases: entry.aliases, updatedAt: now };
        if (entry.action === 'update' && entry.id) {
          transaction.update(doc(this.database, 'brands', entry.id), { ...value, ...(entry.mergeIds?.length ? { mergedBrandIds: mergedBrandIdsFor(brands, entry.id, entry.mergeIds) } : {}) });
          for (const id of entry.mergeIds ?? []) transaction.update(doc(this.database, 'brands', id), { mergedInto: entry.id, updatedAt: now });
        }
        else if (entry.action === 'create') {
          const id = brandDocumentId(entry.name);
          if (brands.some(brand => brand.id === id)) throw new Error('브랜드 주소가 기존 데이터와 겹칩니다. 미리보기를 다시 확인해주세요.');
          transaction.set(doc(this.database, 'brands', id), { ...value, createdAt: now });
        }
      }
      return { created: plan.created, updated: plan.updated, unchanged: plan.unchanged };
    });
  }
  async deleteBrand(id: string) {
    this.authorize(); documentId(id);
    await this.brandTransaction([], (transaction, brands) => {
      assertBrandDeletable(brands, id);
      transaction.delete(doc(this.database, 'brands', id));
    });
  }
  async saveRod(rod: FishingRod) { this.authorize(); await setDoc(doc(this.database,'fishing_rods',documentId(rod.id)),rodData(rod)); }
  async importRods(entries: readonly ReviewedRod[]): Promise<RodImportResult> {
    this.authorize();
    const values = validateReviewedRods(entries);
    if (!values.length) return { created: 0, updated: 0, unchanged: 0, brandsCreated: 0 };
    // Set once anything may have been committed, so a later failure tells staff a retry is safe.
    let wrote = false;
    try {
      // Missing brands follow the createBrand rules and document IDs, inside one brand transaction.
      const brandsCreated = await this.brandTransaction([...new Set(values.map(value => value.brand))], (transaction, brands) => {
        const missing = planRodImport(brands, [], values).newBrands;
        const now = new Date().toISOString();
        for (const name of missing) {
          const value = validateBrandInput({ name });
          assertBrandAvailable(brands, value);
          const id = brandDocumentId(value.name);
          if (brands.some(brand => brand.id === id)) throw new Error(`‘${value.name}’ 브랜드 주소가 기존 데이터와 겹칩니다. 브랜드를 확인해주세요.`);
          transaction.set(doc(this.database, 'brands', id), { ...value, createdAt: now, updatedAt: null });
        }
        return missing.length;
      });
      wrote = brandsCreated > 0;
      // Plan again against the latest catalogue to find which rods to create and which to fill.
      const [brandSnapshot, rodSnapshot] = await Promise.all([getDocs(collection(this.database, 'brands')), getDocs(collection(this.database, 'fishing_rods'))]);
      this.authorize();
      const brands = brandSnapshot.docs.map(value => normalizeBrand(value.data(), value.id));
      const rods = rodSnapshot.docs.map(value => { const rod = normalizeFishingRod(value.data(), value.id); return { ...rod, brandId: resolveBrandId(brands, rod.brandId) }; });
      const plan = planRodImport(brands, rods, values);
      if (plan.newBrands.length) throw new Error('새 브랜드를 등록하지 못했습니다. 다시 시도해주세요.');
      const now = new Date().toISOString();
      const creates = plan.entries.filter(entry => entry.action === 'create');
      for (let offset = 0; offset < creates.length; offset += 400) {
        const batch = writeBatch(this.database);
        for (const entry of creates.slice(offset, offset + 400)) { const id = crypto.randomUUID(); batch.set(doc(this.database, 'fishing_rods', id), importedRodData(entry, id, now)); }
        this.authorize();
        await batch.commit();
        wrote = true;
      }
      // Existing rods: one read-modify-write transaction each, in small sequential groups.
      const updates = plan.entries.filter(entry => entry.action === 'update');
      let updated = 0;
      for (let offset = 0; offset < updates.length; offset += ROD_FILL_GROUP) {
        const results = await Promise.allSettled(updates.slice(offset, offset + ROD_FILL_GROUP).map(entry => runTransaction(this.database, transaction => {
          this.authorize();
          return fillImportedRod<DocumentReference<DocumentData>>(transaction, doc(this.database, 'fishing_rods', documentId(entry.rodId!)), entry.entry, now);
        })));
        for (const result of results) if (result.status === 'fulfilled' && result.value) { updated += 1; wrote = true; }
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
      }
      return { created: creates.length, updated, unchanged: plan.unchanged + updates.length - updated, brandsCreated };
    } catch (error) {
      throw wrote ? new RodImportPartialError(error) : error;
    }
  }
  async correctRodPrices(entries: readonly ReviewedRod[], history: readonly ReviewedRodPriceHistory[]): Promise<RodCorrectionResult> {
    this.authorize();
    const values = validateReviewedRods(entries);
    const earlier = validateReviewedRodPriceHistory(history);
    if (!values.length) return { corrected: 0, cells: 0, unchanged: 0 };
    let wrote = false;
    try {
      // Plan against the latest catalogue (same identity as the import), then re-check each rod in its transaction.
      const [brandSnapshot, rodSnapshot] = await Promise.all([getDocs(collection(this.database, 'brands')), getDocs(collection(this.database, 'fishing_rods'))]);
      this.authorize();
      const brands = brandSnapshot.docs.map(value => normalizeBrand(value.data(), value.id));
      const rods = rodSnapshot.docs.map(value => { const rod = normalizeFishingRod(value.data(), value.id); return { ...rod, brandId: resolveBrandId(brands, rod.brandId) }; });
      const plan = planRodCorrections(brands, rods, values, earlier);
      const now = new Date().toISOString();
      let corrected = 0, cells = 0;
      for (let offset = 0; offset < plan.entries.length; offset += ROD_FILL_GROUP) {
        const results = await Promise.allSettled(plan.entries.slice(offset, offset + ROD_FILL_GROUP).map(entry => runTransaction(this.database, transaction => {
          this.authorize();
          return correctReviewedRod<DocumentReference<DocumentData>>(transaction, doc(this.database, 'fishing_rods', documentId(entry.rodId)), entry.entry, entry.history, now);
        })));
        for (const result of results) if (result.status === 'fulfilled' && result.value > 0) { corrected += 1; cells += result.value; wrote = true; }
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
      }
      return { corrected, cells, unchanged: values.length - corrected };
    } catch (error) {
      throw wrote ? new RodCorrectionPartialError(error) : error;
    }
  }
  async deleteRod(id: string) { this.authorize(); await deleteDoc(doc(this.database,'fishing_rods',documentId(id))); }
  private async replace<T extends {id: string}>(path: string, values: T[]) {
    this.authorize();
    if(new Set(values.map(value=>value.id)).size!==values.length) throw new Error('중복된 문서 ID가 있습니다.');
    values.forEach(value=>documentId(value.id));
    const existing=await getDocs(collection(this.database,path));
    const ids=new Set(values.map(value=>value.id));
    const operations=[...existing.docs.filter(value=>!ids.has(value.id)).map(value=>({id:value.id,data:null as T|null})),...values.map(value=>({id:value.id,data:value as T|null}))];
    for(let offset=0;offset<operations.length;offset+=400){
      const batch=writeBatch(this.database);
      for(const operation of operations.slice(offset,offset+400)){
        const reference=doc(this.database,path,operation.id);
        if(operation.data===null) batch.delete(reference); else batch.set(reference,operation.data);
      }
      await batch.commit();
    }
  }
  async replaceBrands(brands: Brand[]) {
    const values=brands.map(value=>({...value,name:requiredName(value.name),aliases:normalizeBrandAliases(value.name,value.aliases),createdAt:value.createdAt??null,updatedAt:value.updatedAt??null}));
    await this.replace('brands',values);
  }
  async replaceRods(rods: FishingRod[]) { await this.replace('fishing_rods',rods.map(rodData)); }
  async createQuote(input: QuoteInput) {
    const uid=this.authorize();
    const reference=await addDoc(collection(this.database,'quote_records'),{...quoteData(input),...(input.mode==='purchase'?{purchaseOutcome:emptyPurchaseOutcome('in_progress')}:{}),createdBy:uid,createdAt:serverTimestamp(),clientCreatedAt:new Date().toISOString(),updatedAt:null,revision:0});
    return reference.id;
  }
  async updateQuote(record: QuoteRecord) {
    this.authorize();
    const data=quoteData(record);
    const reference=doc(this.database,'quote_records',documentId(record.id));
    await runTransaction(this.database,async transaction=>{
      const previous=await transaction.get(reference);
      if(!previous.exists()) throw new Error('삭제된 견적입니다. 견적 내역을 다시 확인해주세요.');
      if(Number(previous.data().revision??0)!==record.revision) throw new QuoteConflictError();
      transaction.update(reference,{...data,revision:record.revision+1,updatedAt:serverTimestamp(),clientUpdatedAt:new Date().toISOString()});
    });
  }
  async updatePurchaseOutcome(record: QuoteRecord, input: PurchaseOutcomeInput) {
    const uid=this.authorize();
    const reference=doc(this.database,'quote_records',documentId(record.id));
    await runTransaction(this.database,async transaction=>{
      if(this.authorize()!==uid)throw new Error('로그인한 직원이 변경되었습니다. 다시 시도해주세요.');
      const previous=await transaction.get(reference);
      if(this.authorize()!==uid)throw new Error('로그인한 직원이 변경되었습니다. 다시 시도해주세요.');
      if(!previous.exists())throw new Error('삭제된 견적입니다. 견적 내역을 다시 확인해주세요.');
      if(Number(previous.data().revision??0)!==record.revision)throw new QuoteConflictError();
      const latest=normalizeQuoteRecord(previous.data(),previous.id);
      const outcome=buildPurchaseOutcome(latest,input);
      transaction.update(reference,{purchaseOutcome:{...outcome,updatedAt:serverTimestamp(),updatedBy:uid},revision:record.revision+1,updatedAt:serverTimestamp(),clientUpdatedAt:new Date().toISOString()});
    });
  }
  async deleteQuote(id: string) { this.authorize(); await deleteDoc(doc(this.database,'quote_records',documentId(id))); }
}
export function asError(error: unknown): Error { return error instanceof Error ? error : new Error('요청을 처리하지 못했습니다. 다시 시도해주세요.'); }
