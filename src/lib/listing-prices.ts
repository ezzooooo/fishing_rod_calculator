import { firebaseServices } from "./firebase";
import { formatMoney } from "./format";

/** Past listings on fishjoongo.com, for reference only. They never enter a quote or a receipt. */
export type ListingCategory = "tent" | "stand" | "frame" | "parasol" | "chair" | "bag" | "float" | "reel" | "prop";
export type ListingPrice = { min: number; max: number; mixed: boolean };
export type PastListing = { id: string; url: string; title: string; kind: "same" | "similar"; price: ListingPrice | null; salesStatus: string; createdAt: string; thumbnailUrl: string | null; partsOnly?: boolean; lines: string[] };
export type ListingResult = { range: { min: number; max: number; count: number } | null; total: number; otherSpecification: boolean; severalCategories: boolean; broad: boolean; approximate: boolean; listings: PastListing[] };
/** An empty category searches every equipment board. Rods are not included. */
export type ListingRequest = { category: ListingCategory | ""; name: string; brand: string; specification: string };

const endpoint = "https://fishjoongo.com/api/helper/listings";

const boards: [RegExp, ListingCategory][] = [
  [/받침틀/u, "frame"], [/좌대|발판/u, "stand"], [/텐트/u, "tent"], [/파라솔/u, "parasol"], [/의자/u, "chair"],
  [/가방|케이스/u, "bag"], [/찌/u, "float"], [/릴/u, "reel"], [/받침대/u, "prop"],
];
/** The chosen category is looked at first. The server falls back to every equipment board, so an unknown one is fine. */
export function listingCategoryFor(categoryName: string): ListingCategory | "" {
  return boards.find(([pattern]) => pattern.test(categoryName))?.[1] ?? "";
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
