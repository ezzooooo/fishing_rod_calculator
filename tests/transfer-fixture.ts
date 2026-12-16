import { collections, type CollectionName, type RecordRow } from '../src/lib/helper-contract';
import { createEquipmentPreset } from '../src/lib/equipment';
import { project, type ExportFile } from '../scripts/firestore-transfer';
export const quote = {
  title: '이전 견적',
  customerName: '연습용 고객',
  mode: 'purchase' as const,
  note: '원본',
  items: [
    {
      fishingRodId: 'r1',
      fishingRodName: '설화수 골드',
      brandName: '천류',
      length: 34,
      quantity: 2,
      unitPrice: 110000,
      rate: 0.7,
      finalUnitPrice: 77000,
    },
  ],
};
export function fixture(): ExportFile {
  const category = { ...createEquipmentPreset('tent'), id: 'cat' };
  const data: Record<CollectionName, Record<string, object>> = {
    brands: { b1: { name: '천류', aliases: ['천류사'] }, b2: { name: '구천류', mergedInto: 'b1' } },
    fishing_rods: {
      r1: {
        name: '설화수 골드',
        brandId: 'b2',
        lengths: [30, 34, 44],
        purchaseLengthPrices: { 30: 90000, 34: 110000 },
        newLengthPrices: { 34: 220000, 44: 290000 },
        custom: null,
      },
    },
    equipment_categories: { cat: category },
    equipment_products: {
      p1: {
        name: '낚시 텐트',
        categoryId: 'cat',
        unit: '개',
        brandId: 'b1',
        specification: '2인용',
        purchasePrice: null,
        salePrice: 170000,
        optionGroups: category.optionGroups,
      },
    },
    quote_records: {
      q1: {
        ...quote,
        createdAt: new Date('2026-10-01T03:00:00Z'),
        createdBy: 'owner',
        totalPrice: 154000,
        totalQuantity: 2,
        revision: 0,
      },
    },
  };
  function convert(v: unknown): unknown {
    if (v === null) return { nullValue: null };
    if (v instanceof Date) return { timestampValue: v.toISOString() };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(convert) } };
    if (typeof v === 'object') return { mapValue: { fields: pack(v) } };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    return { stringValue: String(v) };
  }
  function pack(o: object) {
    return Object.fromEntries(
      Object.entries(o)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, convert(v)]),
    );
  }
  const documents = Object.fromEntries(
    collections.map((kind) => [
      kind,
      Object.entries(data[kind]).map(([id, o]) => ({
        name: `projects/${project}/databases/(default)/documents/${kind}/${id}`,
        fields: pack(o),
      })),
    ]),
  ) as ExportFile['documents'];
  return { project, documents, readTime: '2026-12-01T12:00:00Z' };
}

export const row = (rows: RecordRow[], id: string) => rows.find((r) => r.id === id)!;
