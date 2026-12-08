import { availableLengths, priceForLength, sortedLengths, type Brand, type FishingRod, type PriceMap } from './domain';
import { activeBrands, brandKey } from './brands';

export interface ReviewedRod {
  brand: string;
  name: string;
  matchNames?: string[];
  /** 칸 × 10 integers, 1..200. */
  lengths: number[];
  /** 신품가 by length. */
  newPrices?: Record<string, number>;
  /** 중고 판매가 by length. */
  usedPrices?: Record<string, number>;
  newPriceSource?: string;
  usedPriceSource?: string;
  note?: string;
}
export type RodImportAction = 'create' | 'update' | 'unchanged';
export interface RodImportPlanEntry {
  key: string;
  entry: ReviewedRod;
  action: RodImportAction;
  /** Registered brand, or null when `newBrand` will be created. */
  brandId: string | null;
  brandName: string;
  newBrand: string | null;
  rodId: string | null;
  addedLengths: number[];
  addedNewPrices: PriceMap;
  addedUsedPrices: PriceMap;
  /** Complete lineup and price maps after registration. */
  lengths: number[];
  usedLengthPrices: PriceMap;
  newLengthPrices: PriceMap;
}
export interface RodImportResult { created: number; updated: number; unchanged: number; brandsCreated: number }
export interface RodImportPlan { entries: RodImportPlanEntry[]; created: number; updated: number; unchanged: number; newBrands: string[] }

const allowedKeys = new Set(['brand', 'name', 'matchNames', 'lengths', 'newPrices', 'usedPrices', 'newPriceSource', 'usedPriceSource', 'note']);
export const MAX_REVIEWED_RODS = 5000;

function requiredText(value: unknown, label: string, maximum = 120): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) throw new Error(`${label}: 1~${maximum}자의 문자열이어야 합니다.`);
  return value.trim();
}
function optionalText(value: unknown, label: string, maximum: number): string | undefined {
  return value === undefined ? undefined : requiredText(value, label, maximum);
}
function prices(value: unknown, lengths: readonly number[], label: string): Record<string, number> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}: 칸수별 가격 객체여야 합니다.`);
  const result: Record<string, number> = {};
  for (const [key, price] of Object.entries(value)) {
    if (!/^[1-9]\d*$/.test(key) || !lengths.includes(Number(key))) throw new Error(`${label}: ${key}칸이 칸수 목록(lengths)에 없습니다.`);
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) throw new Error(`${label}: ${key}칸 가격은 0보다 큰 숫자여야 합니다.`);
    result[key] = price;
  }
  return result;
}
function sourceUrl(value: unknown, label: string): string | undefined {
  const text = optionalText(value, label, 2000);
  if (text === undefined) return undefined;
  let url: URL;
  try { url = new URL(text); } catch { throw new Error(`${label}: 올바른 주소가 아닙니다.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${label}: http 또는 https 주소여야 합니다.`);
  return text;
}
export function reviewedRodKey(brand: string, name: string): string { return `${brandKey(brand)}\u0000${brandKey(name)}`; }

/** Strict: the reviewed list is registered into production prices. */
export function validateReviewedRods(value: unknown): ReviewedRod[] {
  if (!Array.isArray(value) || value.length > MAX_REVIEWED_RODS) throw new Error(`검토 낚시대 목록은 ${MAX_REVIEWED_RODS.toLocaleString('ko-KR')}개 이하의 배열이어야 합니다.`);
  const keys = new Map<string, number>();
  return value.map((raw, index) => {
    const label = `검토 낚시대 ${index + 1}번째`;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}: 객체 형식이어야 합니다.`);
    const data = raw as Record<string, unknown>;
    const unknown = Object.keys(data).filter(key => !allowedKeys.has(key));
    if (unknown.length) throw new Error(`${label}: 알 수 없는 항목 ${unknown.join(', ')}이 있습니다.`);
    const brand = requiredText(data.brand, `${label} 브랜드`), name = requiredText(data.name, `${label} 낚시대명`);
    const named = `${label} (${brand} ${name})`;
    if (data.matchNames !== undefined && (!Array.isArray(data.matchNames) || data.matchNames.length > 20)) throw new Error(`${named}: 다른 표기(matchNames)는 20개 이하의 배열이어야 합니다.`);
    const matchNames = (data.matchNames as unknown[] | undefined)?.map(value => requiredText(value, `${named} 다른 표기`));
    if (!Array.isArray(data.lengths) || !data.lengths.length || data.lengths.some(length => typeof length !== 'number' || !Number.isInteger(length) || length < 1 || length > 200)) throw new Error(`${named}: 칸수(lengths)는 1~200 정수 한 개 이상이어야 합니다.`);
    const lengths = data.lengths as number[];
    if (new Set(lengths).size !== lengths.length) throw new Error(`${named}: 칸수가 중복되어 있습니다.`);
    const key = reviewedRodKey(brand, name);
    const previous = keys.get(key);
    if (previous !== undefined) throw new Error(`${named}: ${previous + 1}번째 항목과 브랜드·낚시대명이 같습니다.`);
    keys.set(key, index);
    const newPrices = prices(data.newPrices, lengths, `${named} 신품가`);
    const usedPrices = prices(data.usedPrices, lengths, `${named} 중고 판매가`);
    const newPriceSource = sourceUrl(data.newPriceSource, `${named} 신품가 출처`);
    const usedPriceSource = optionalText(data.usedPriceSource, `${named} 중고 판매가 출처`, 300);
    const note = optionalText(data.note, `${named} 메모`, 1000);
    return {
      brand, name, ...(matchNames?.length ? { matchNames } : {}), lengths: sortedLengths(lengths),
      ...(newPrices ? { newPrices } : {}), ...(usedPrices ? { usedPrices } : {}),
      ...(newPriceSource ? { newPriceSource } : {}), ...(usedPriceSource ? { usedPriceSource } : {}), ...(note ? { note } : {}),
    };
  });
}

function resolveBrand(active: readonly Brand[], name: string): Brand | undefined {
  const key = brandKey(name);
  const matches = active.filter(brand => [brand.name, ...(brand.aliases ?? [])].some(value => brandKey(value) === key));
  return matches.sort((a, b) => Number(brandKey(b.name) === key) - Number(brandKey(a.name) === key) || a.id.localeCompare(b.id))[0];
}

/** Several stored rods may share a name; prefer the one holding the most prices. */
function chooseRod(matches: readonly FishingRod[]): FishingRod | undefined {
  return [...matches].sort((a, b) => Object.keys(b.usedLengthPrices).length - Object.keys(a.usedLengthPrices).length
    || availableLengths(b).length - availableLengths(a).length || a.id.localeCompare(b.id))[0];
}

/** Thrown when the import failed after some brands or rods may already have been written. */
export class RodImportPartialError extends Error {
  constructor(readonly reason: unknown) {
    const detail = reason instanceof Error && reason.message.trim() && reason.message.length <= 300 ? ` (원인: ${reason.message.trim()})` : '';
    super(`등록 도중 문제가 생겨 목록의 일부는 이미 등록되었을 수 있습니다. 다시 등록을 눌러도 이미 등록된 항목은 건너뛰므로 안전합니다.${detail}`);
    this.name = 'RodImportPartialError';
  }
}

export type RodFill = Pick<RodImportPlanEntry, 'action' | 'addedLengths' | 'addedNewPrices' | 'addedUsedPrices' | 'lengths' | 'usedLengthPrices' | 'newLengthPrices'>;

/**
 * Fill-only rule for one reviewed entry against one stored rod; shared by the preview plan and the
 * per-rod write, which applies it again to the freshly read document.
 */
export function planRodFill(rod: FishingRod, entry: ReviewedRod): RodFill {
  const lineup = availableLengths(rod);
  const addedLengths = entry.lengths.filter(length => !lineup.includes(length));
  const addedNewPrices: PriceMap = {}, addedUsedPrices: PriceMap = {};
  for (const [length, price] of Object.entries(entry.newPrices ?? {})) if (!((rod.newLengthPrices[length] ?? 0) > 0)) addedNewPrices[length] = price;
  // A rod priced only by the legacy average (same condition as priceForLength: empty used map) counts
  // as priced on the lengths of its lineup, not on lengths it does not have yet; those get the reviewed price.
  const legacyAverage = Object.keys(rod.usedLengthPrices).length === 0 && rod.usedPrice > 0;
  const priced = (length: string) => (rod.usedLengthPrices[length] ?? 0) > 0 || (legacyAverage && lineup.includes(Number(length)));
  for (const [length, price] of Object.entries(entry.usedPrices ?? {})) if (!priced(length)) addedUsedPrices[length] = price;
  const changed = addedLengths.length > 0 || Object.keys(addedNewPrices).length > 0 || Object.keys(addedUsedPrices).length > 0;
  // Once the used map holds a price the average no longer applies, so the lineup keeps it explicitly.
  const kept: PriceMap = legacyAverage && Object.keys(addedUsedPrices).length ? Object.fromEntries(lineup.map(length => [String(length), priceForLength(rod, length)])) : {};
  return { action: changed ? 'update' : 'unchanged', addedLengths, addedNewPrices, addedUsedPrices,
    lengths: sortedLengths([...lineup, ...entry.lengths]), usedLengthPrices: { ...kept, ...rod.usedLengthPrices, ...addedUsedPrices }, newLengthPrices: { ...rod.newLengthPrices, ...addedNewPrices } };
}

/** Normalized names a reviewed entry matches: its name and its other spellings (matchNames). */
export function reviewedRodNames(entry: ReviewedRod): Set<string> {
  return new Set([entry.name, ...(entry.matchNames ?? [])].map(brandKey));
}

export interface ReviewedRodMatch {
  key: string;
  entry: ReviewedRod;
  /** Registered brand, or undefined when `newBrand` would have to be created. */
  brand: Brand | undefined;
  newBrand: string | null;
  /** Stored rod the entry refers to, or undefined when it does not exist yet. */
  rod: FishingRod | undefined;
}

/**
 * Identity of reviewed entries in the stored catalogue, shared by the import and the price correction:
 * brand by name or alias among active brands, rod by name or matchNames within that brand (chooseRod).
 * Throws when two entries point to the same rod. `rods` must carry resolved brand IDs.
 */
export function matchReviewedRods(brands: readonly Brand[], rods: readonly FishingRod[], entries: readonly ReviewedRod[]): { matches: ReviewedRodMatch[]; newBrands: string[] } {
  const active = activeBrands(brands);
  const newBrands = new Map<string, string>();
  const claimed = new Map<string, string>();
  const matches = entries.map((entry): ReviewedRodMatch => {
    const brand = resolveBrand(active, entry.brand);
    const key = reviewedRodKey(entry.brand, entry.name);
    let newBrand: string | null = null;
    if (!brand) { const brandId = brandKey(entry.brand); if (!newBrands.has(brandId)) newBrands.set(brandId, entry.brand.trim()); newBrand = newBrands.get(brandId)!; }
    const names = reviewedRodNames(entry);
    const rod = brand ? chooseRod(rods.filter(value => value.brandId === brand.id && names.has(brandKey(value.name)))) : undefined;
    const target = rod ? `rod:${rod.id}` : `new:${brand?.id ?? `+${brandKey(entry.brand)}`}:${brandKey(entry.name)}`;
    const other = claimed.get(target);
    if (other) throw new Error(`검토 목록의 ‘${other}’와 ‘${entry.brand} ${entry.name}’가 같은 낚시대를 가리킵니다. 하나로 합쳐주세요.`);
    claimed.set(target, `${entry.brand} ${entry.name}`);
    return { key, entry, brand, newBrand, rod };
  });
  return { matches, newBrands: [...newBrands.values()] };
}

/**
 * Additive only: adds missing rods and fills blanks. A stored positive price is never changed;
 * a stored 0 was a placeholder and counts as blank. `rods` must carry resolved brand IDs.
 */
export function planRodImport(brands: readonly Brand[], rods: readonly FishingRod[], entries: readonly ReviewedRod[]): RodImportPlan {
  const { matches, newBrands } = matchReviewedRods(brands, rods, entries);
  const planned = matches.map(({ key, entry, brand, newBrand, rod }): RodImportPlanEntry => {
    const base = { key, entry, brandId: brand?.id ?? null, brandName: brand?.name ?? newBrand ?? entry.brand, newBrand };
    if (!rod) {
      return { ...base, action: 'create', rodId: null, addedLengths: [...entry.lengths], addedNewPrices: { ...entry.newPrices }, addedUsedPrices: { ...entry.usedPrices },
        lengths: [...entry.lengths], usedLengthPrices: { ...entry.usedPrices }, newLengthPrices: { ...entry.newPrices } };
    }
    return { ...base, rodId: rod.id, ...planRodFill(rod, entry) };
  });
  return { entries: planned, created: planned.filter(entry => entry.action === 'create').length, updated: planned.filter(entry => entry.action === 'update').length,
    unchanged: planned.filter(entry => entry.action === 'unchanged').length, newBrands };
}
