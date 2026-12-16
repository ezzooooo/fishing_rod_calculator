import type { AppRepository } from './repository';

export const SYSTEM_SETTINGS_ADMIN_UID = 'dQtjIk9jVyg347foJj1mqcznI2x2';

export const collections = [
  'brands',
  'fishing_rods',
  'equipment_categories',
  'equipment_products',
  'quote_records',
] as const;
export type CollectionName = (typeof collections)[number];
export type Topic = 'catalog' | 'equipment' | 'quotes';
export type Fields = Record<string, unknown>;
export type RecordRow = { kind: CollectionName; id: string; data: Fields; version: number };
export type WatchKey = Topic | `quote:${string}`;
export type Snapshot = { revision: number; rows?: RecordRow[] };
export type Action = Exclude<keyof AppRepository, `watch${string}`>;
export type Operation = { [A in Action]: { action: A; args: Parameters<AppRepository[A]> } }[Action];
export type OperationResult<A extends Action> = Awaited<ReturnType<AppRepository[A]>>;

export const actionTopics = {
  createBrand: 'catalog',
  updateBrand: 'catalog',
  importBrands: 'catalog',
  deleteBrand: 'catalog',
  replaceBrands: 'catalog',
  saveRod: 'catalog',
  importRods: 'catalog',
  correctRodPrices: 'catalog',
  deleteRod: 'catalog',
  replaceRods: 'catalog',
  saveEquipmentCategory: 'equipment',
  importEquipmentCategories: 'equipment',
  deleteEquipmentCategory: 'equipment',
  saveEquipmentProduct: 'equipment',
  deleteEquipmentProduct: 'equipment',
  createQuote: 'quotes',
  updateQuote: 'quotes',
  updatePurchaseOutcome: 'quotes',
  deleteQuote: 'quotes',
} as const satisfies Record<Action, Topic>;

export function topicOf(key: string): Topic {
  if (key === 'catalog' || key === 'equipment' || key === 'quotes') return key;
  if (key.startsWith('quote:') && key.length > 6 && key.length <= 1506) return 'quotes';
  throw new Error('알 수 없는 목록입니다.');
}
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
