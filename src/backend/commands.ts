import { normalizeBrand, normalizeFishingRod, normalizeQuoteRecord } from '../lib/domain';
import {
  normalizeEquipmentCategory,
  normalizeEquipmentProduct,
  validateEquipmentCategory,
  validateEquipmentProduct,
} from '../lib/equipment';
import {
  assertBrandAvailable,
  assertBrandDeletable,
  brandDocumentId,
  mergedBrandIdsFor,
  normalizeBrandAliases,
  planBrandImport,
  resolveBrandId,
  validateBrandInput,
} from '../lib/brands';
import { planEquipmentCategoryImport } from '../lib/equipment-category-import';
import { buildPurchaseOutcome, emptyPurchaseOutcome } from '../lib/purchase-outcome';
import { planRodImport, validateReviewedRods } from '../lib/rod-import';
import { planRodCorrections, validateReviewedRodPriceHistory } from '../lib/rod-price-correction';
import {
  categoryImportData,
  correctedRodUpdate,
  documentId,
  importedRodData,
  importedRodUpdate,
  quoteData,
  QuoteConflictError,
  requiredName,
  rodData,
} from '../lib/repository';
import {
  SYSTEM_SETTINGS_ADMIN_UID,
  RequestError,
  type Fields,
  type RecordRow,
  type CollectionName,
  type Operation,
} from '../lib/helper-contract';

type Edit = { kind: CollectionName; id: string; data: Fields | null };
export class Changes {
  readonly edits: Edit[] = [];
  constructor(readonly rows: RecordRow[]) {}
  list(kind: CollectionName) {
    return this.rows.filter((row) => row.kind === kind);
  }
  get(kind: CollectionName, id: string) {
    return this.rows.find((row) => row.kind === kind && row.id === id);
  }
  set(kind: CollectionName, id: string, data: object | null) {
    this.edits.push({ kind, id: documentId(id), data: data as Fields | null });
  }
  patch(kind: CollectionName, id: string, changes: object) {
    const previous = this.get(kind, id);
    if (!previous) throw new RequestError('다른 직원이 삭제한 항목입니다. 목록을 확인해주세요.', 409);
    this.set(kind, id, { ...previous.data, ...changes });
  }
  replace(kind: CollectionName, values: { id: string }[]) {
    const ids = new Set(values.map((value) => documentId(value.id)));
    if (!ids.size || ids.size !== values.length)
      throw new Error('목록이 비어 있거나 중복된 문서 ID가 있습니다.');
    for (const row of this.list(kind)) if (!ids.has(row.id)) this.set(kind, row.id, null);
    for (const value of values) this.set(kind, value.id, value);
  }
}

// A live list can refresh while the editor still shows an older copy. Compare
// against the copy the editor opened, even if the subscription has already caught up.
function checkEdit(
  original: { updatedAt?: string | null } | null | undefined,
  stored?: { updatedAt?: string | null },
) {
  if (original === undefined) return;
  if (original === null ? !!stored : !stored || (stored.updatedAt ?? null) !== (original.updatedAt ?? null))
    throw new RequestError(
      '다른 직원이 이 항목을 변경했습니다. 창을 닫고 최신 내역을 열어 다시 수정해주세요.',
      409,
    );
}

// The caller holds the state row lock throughout planning and applying this change.
// No device supplies the actor, stored revision, original creation time or quote totals.
export function planChange(tx: Changes, op: Operation, uid: string, now: string) {
  const brands = tx.list('brands').map((row) => normalizeBrand(row.data, row.id));
  const rods = () =>
    tx.list('fishing_rods').map((row) => {
      const rod = normalizeFishingRod(row.data, row.id);
      return { ...rod, brandId: resolveBrandId(brands, rod.brandId) };
    });
  function addBrand(name: string, aliases?: readonly string[]) {
    const value = validateBrandInput({ name, aliases });
    assertBrandAvailable(brands, value);
    const id = brandDocumentId(value.name);
    if (brands.some((b) => b.id === id)) throw new Error('브랜드 주소가 기존 데이터와 겹칩니다.');
    const data = { ...value, createdAt: now, updatedAt: null };
    tx.set('brands', id, data);
    const result = normalizeBrand(data, id);
    brands.push(result);
    return result;
  }
  if ((op.action === 'replaceBrands' || op.action === 'replaceRods') && uid !== SYSTEM_SETTINGS_ADMIN_UID)
    throw new RequestError('관리자만 전체 목록을 교체할 수 있습니다.', 403);
  switch (op.action) {
    case 'createBrand':
      return addBrand(...op.args);
    case 'updateBrand': {
      const [id, name, aliases] = op.args;
      const previous = brands.find((b) => b.id === documentId(id));
      if (!previous) throw new Error('삭제된 브랜드입니다. 목록을 새로 불러와주세요.');
      if (resolveBrandId(brands, id) !== id) throw new Error('대표 브랜드를 수정해주세요.');
      const value = validateBrandInput({
        name,
        aliases: [
          ...(aliases ?? previous.aliases ?? []),
          ...(previous.name !== name.trim() ? [previous.name] : []),
        ],
      });
      assertBrandAvailable(brands, value, id);
      const changes = { ...value, updatedAt: now };
      tx.patch('brands', id, changes);
      return normalizeBrand({ ...previous, ...changes }, id);
    }
    case 'importBrands': {
      const inputs = op.args[0].map(validateBrandInput);
      const plan = planBrandImport(brands, inputs);
      if (plan.conflicts) throw new Error('브랜드 이름 또는 별칭이 겹칩니다. 미리보기를 다시 확인해주세요.');
      for (const entry of plan.entries) {
        if (entry.action === 'unchanged') continue;
        const value = { name: entry.name, aliases: entry.aliases, updatedAt: now };
        if (entry.action === 'update' && entry.id) {
          tx.patch('brands', entry.id, {
            ...value,
            ...(entry.mergeIds?.length
              ? { mergedBrandIds: mergedBrandIdsFor(brands, entry.id, entry.mergeIds) }
              : {}),
          });
          for (const id of entry.mergeIds ?? [])
            tx.patch('brands', id, { mergedInto: entry.id, updatedAt: now });
        } else if (entry.action === 'create') {
          const id = brandDocumentId(entry.name);
          if (brands.some((b) => b.id === id)) throw new Error('브랜드 주소가 기존 데이터와 겹칩니다.');
          tx.set('brands', id, { ...value, createdAt: now });
        }
      }
      return { created: plan.created, updated: plan.updated, unchanged: plan.unchanged };
    }
    case 'deleteBrand':
      assertBrandDeletable(brands, op.args[0]);
      tx.set('brands', op.args[0], null);
      return;
    case 'replaceBrands':
      tx.replace(
        'brands',
        op.args[0].map((value) => ({
          ...normalizeBrand({ ...value }),
          name: requiredName(value.name),
          aliases: normalizeBrandAliases(value.name, value.aliases),
        })),
      );
      return;
    case 'saveRod': {
      const value = rodData(op.args[0]);
      const old = tx.get('fishing_rods', value.id);
      checkEdit(op.args[1], old && normalizeFishingRod(old.data, old.id));
      tx.set('fishing_rods', value.id, {
        ...old?.data,
        ...value,
        createdAt: old?.data.createdAt ?? now,
        updatedAt: now,
      });
      return;
    }
    case 'deleteRod':
      tx.set('fishing_rods', op.args[0], null);
      return;
    case 'replaceRods':
      tx.replace('fishing_rods', op.args[0].map(rodData));
      return;
    case 'importRods': {
      const entries = validateReviewedRods(op.args[0]);
      const missing = planRodImport(brands, [], entries).newBrands;
      for (const name of missing) addBrand(name);
      const current = rods();
      const plan = planRodImport(brands, current, entries);
      if (plan.newBrands.length) throw new Error('브랜드를 먼저 등록해주세요.');
      for (const entry of plan.entries) {
        if (entry.action === 'create') {
          const id = crypto.randomUUID();
          tx.set('fishing_rods', id, importedRodData(entry, id, now));
        } else if (entry.action === 'update' && entry.rodId) {
          const rod = current.find((r) => r.id === entry.rodId)!;
          tx.patch('fishing_rods', rod.id, importedRodUpdate(entry, rod, now));
        }
      }
      return {
        created: plan.created,
        updated: plan.updated,
        unchanged: plan.unchanged,
        brandsCreated: missing.length,
      };
    }
    case 'correctRodPrices': {
      const current = rods();
      const values = validateReviewedRods(op.args[0]);
      const history = validateReviewedRodPriceHistory(op.args[1]);
      const plan = planRodCorrections(brands, current, values, history);
      for (const item of plan.entries) {
        const stored = tx.get('fishing_rods', item.rodId)!;
        const rod = current.find((r) => r.id === item.rodId)!;
        tx.patch('fishing_rods', rod.id, correctedRodUpdate(stored.data, rod, item, now));
      }
      return {
        corrected: plan.entries.length,
        cells: plan.cells,
        unchanged: values.length - plan.entries.length,
      };
    }
    case 'saveEquipmentCategory':
    case 'saveEquipmentProduct': {
      const value = op.args[0];
      const category = op.action === 'saveEquipmentCategory';
      if (op.action === 'saveEquipmentCategory') validateEquipmentCategory(op.args[0]);
      else validateEquipmentProduct(op.args[0]);
      const kind = category ? 'equipment_categories' : 'equipment_products';
      const normalized = (category ? normalizeEquipmentCategory : normalizeEquipmentProduct)(
        { ...value },
        documentId(value.id),
      );
      const previous = tx.get(kind, value.id);
      checkEdit(
        op.args[1],
        previous &&
          (category ? normalizeEquipmentCategory : normalizeEquipmentProduct)(previous.data, value.id),
      );
      tx.set(kind, value.id, {
        ...previous?.data,
        ...normalized,
        createdAt: previous?.data.createdAt ?? now,
        updatedAt: now,
      });
      return;
    }
    case 'importEquipmentCategories': {
      const [drafts, aliases] = op.args;
      const existing = tx.list('equipment_categories').map((row) => categoryImportData(row.data, row.id));
      if (planEquipmentCategoryImport([], drafts, aliases).conflicts)
        throw new Error('분류 초안이 겹칩니다.');
      const plan = planEquipmentCategoryImport(existing, drafts, aliases);
      if (plan.conflicts)
        throw new Error('기존 분류와 안전하게 연결할 수 없는 항목이 있습니다. 미리보기를 다시 확인해주세요.');
      for (const entry of plan.entries) {
        if (entry.action === 'create')
          tx.set('equipment_categories', entry.category.id, {
            ...entry.category,
            createdAt: now,
            updatedAt: now,
          });
        if (entry.action === 'update')
          tx.patch('equipment_categories', entry.category.id, {
            optionGroups: entry.category.optionGroups,
            updatedAt: now,
          });
      }
      return { created: plan.created, updated: plan.updated, unchanged: plan.unchanged };
    }
    case 'deleteEquipmentCategory':
      tx.set('equipment_categories', op.args[0], null);
      return;
    case 'deleteEquipmentProduct':
      tx.set('equipment_products', op.args[0], null);
      return;
    case 'createQuote': {
      const data = quoteData(op.args[0]);
      const id = crypto.randomUUID();
      tx.set('quote_records', id, {
        ...data,
        ...(data.mode === 'purchase' ? { purchaseOutcome: emptyPurchaseOutcome('in_progress') } : {}),
        createdBy: uid,
        createdAt: now,
        clientCreatedAt: now,
        updatedAt: null,
        revision: 0,
      });
      return id;
    }
    case 'updateQuote':
    case 'updatePurchaseOutcome': {
      const record = op.args[0];
      const stored = tx.get('quote_records', documentId(record.id));
      if (!stored) throw new RequestError('삭제된 견적입니다. 견적 내역을 다시 확인해주세요.', 409);
      const latest = normalizeQuoteRecord(stored.data, record.id);
      if (latest.revision !== record.revision) throw new QuoteConflictError();
      const changes =
        op.action === 'updateQuote'
          ? quoteData(record)
          : {
              purchaseOutcome: {
                ...buildPurchaseOutcome(latest, op.args[1]),
                updatedAt: now,
                updatedBy: uid,
              },
            };
      tx.patch('quote_records', record.id, {
        ...changes,
        revision: latest.revision + 1,
        updatedAt: now,
        clientUpdatedAt: now,
      });
      return;
    }
    case 'deleteQuote':
      tx.set('quote_records', op.args[0], null);
      return;
    default:
      throw new RequestError('지원하지 않는 작업입니다.');
  }
}
