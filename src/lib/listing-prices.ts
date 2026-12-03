import { firebaseServices } from "./firebase";
import { formatMoney } from "./format";

/** Past listings on fishjoongo.com, for reference only. They never enter a quote or a receipt. */
export type ListingCategory = "tent" | "stand" | "frame";
export type ListingPrice = { min: number; max: number; mixed: boolean };
export type PastListing = { id: string; url: string; title: string; kind: "same" | "similar"; price: ListingPrice | null; salesStatus: string; createdAt: string; thumbnailUrl: string | null; lines: string[] };
export type ListingResult = { range: { min: number; max: number; count: number } | null; total: number; otherSpecification: boolean; severalCategories: boolean; approximate: boolean; listings: PastListing[] };
/** An empty category searches tents, stands and rod frames together. */
export type ListingRequest = { category: ListingCategory | ""; name: string; brand: string; specification: string };

const endpoint = "https://fishjoongo.com/api/helper/listings";

/** The category name decides which board to search, then the product name. Null means goods we have no listings for yet. */
export function listingCategoryFor(categoryName: string, productName = ""): ListingCategory | "" | null {
  for (const text of [categoryName, productName]) {
    if (/받침틀/u.test(text)) return "frame";
    if (/좌대|발판/u.test(text)) return "stand";
    if (/텐트/u.test(text)) return "tent";
  }
  return /^(?:기타(?:\s*용품)?)?$/u.test(categoryName.trim()) ? "" : null;
}

export function formatListingPrice(price: { min: number; max: number } | null): string {
  if (!price) return "가격 확인 필요";
  return price.min === price.max ? formatMoney(price.min) : `${formatMoney(price.min)} ~ ${formatMoney(price.max)}`;
}

export async function fetchPastListings(request: ListingRequest, signal: AbortSignal): Promise<ListingResult> {
  const token = await firebaseServices().auth.currentUser?.getIdToken();
  if (!token) throw new Error("직원 로그인이 필요합니다.");
  const response = await fetch(`${endpoint}?${new URLSearchParams(request)}`, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!response.ok) throw new Error(response.status === 401 ? "직원 로그인을 확인해주세요." : "판매글을 불러오지 못했습니다.");
  return await response.json() as ListingResult;
}
