import { firebaseServices } from "./firebase";
import { findBrandByName } from "./brands";
import { defaultQuoteRate, listingGroup, type Brand, type CalculationMode } from "./domain";
import type { EquipmentCategory } from "./equipment";
import { formatMoney } from "./format";

/** Past listings on fishjoongo.com. Only one that staff select fills the item fields; the rest are for reference. */
export type ListingCategory = "tent" | "stand" | "frame" | "parasol" | "chair" | "bag" | "float" | "reel" | "prop";
export type ListingPrice = { min: number; max: number; mixed: boolean };
/** Read from the listing title and body by the server, so staff can correct every field. */
export type ListingItem = { category: ListingCategory | "etc"; brand: string; name: string; specification: string; components?: { name: string; quantity: number }[] };
export type PastListing = { id: string; url: string; title: string; kind: "same" | "similar"; price: ListingPrice | null; salesStatus: string; createdAt: string; thumbnailUrl: string | null; partsOnly?: boolean; item?: ListingItem; lines: string[] };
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

const boardNames: Record<ListingItem["category"], string> = { tent: "텐트", stand: "좌대", frame: "받침틀", parasol: "파라솔", chair: "의자", bag: "가방", float: "찌", reel: "릴", prop: "받침대", etc: "기타 용품" };

/** The fields a selected listing fills in. Its price becomes the base price; several prices or none are left to staff. */
export function listingFields(listing: PastListing, mode: CalculationMode, brands: readonly Brand[], categories: readonly EquipmentCategory[]) {
  const item: ListingItem = listing.item ?? { category: "etc", brand: "", name: listing.title, specification: "" };
  const category = categories.find(value => item.category !== "etc" && listingCategoryFor(value.name) === item.category);
  const stem = item.brand.replace(/레[져저]$/u, "");
  // "동일레저", "동일레져" and "동일" may be registered under any of these spellings.
  const brand = [item.brand, `${stem}레저`, `${stem}레져`, stem].map(name => item.brand ? findBrandByName(brands, name) : undefined).find(Boolean);
  const price = listing.price && !listing.price.mixed && listing.price.min === listing.price.max ? String(listing.price.min) : "";
  return {
    categoryId: category?.id ?? "manual", categoryName: category?.name ?? boardNames[item.category] ?? "기타 용품", unit: category?.unit || "개",
    productName: item.name.slice(0, 120), brandName: (brand?.name ?? item.brand).slice(0, 120), specification: item.specification.slice(0, 500),
    // Keep the listed sale amount intact while allowing staff to change the percentage.
    basePrice: price, directPrice: mode === "purchase" ? "" : price, rate: mode === "sale" ? 1 : defaultQuoteRate,
    // The listed price already covers the whole set, so parts add nothing to it.
    components: (item.components ?? []).map((part, index) => ({ groupId: listingGroup, groupName: "구성", choiceId: String(index + 1), choiceName: part.name.slice(0, 120), quantity: String(part.quantity), unitPrice: "0" })),
  };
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
