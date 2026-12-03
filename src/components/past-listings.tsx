"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import { useApp } from "@/lib/app-context";
import { formatDate } from "@/lib/format";
import { fetchPastListings, formatListingPrice, listingCategoryFor, type ListingResult, type PastListing } from "@/lib/listing-prices";
import { Button } from "@/components/ui";
import styles from "./past-listings.module.css";

type Props = { categoryName: string; name: string; brand: string; specification: string; onSelect: (listing: PastListing) => void };
type Loaded = { key: string; result: ListingResult | null };
const typingPause = 500;

function ListingLink({ listing }: { listing: PastListing }) {
  return <a className={styles.link} href={listing.url} target="_blank" rel="noreferrer" aria-label={`${listing.title} 글 보기`}><ExternalLink size={14} aria-hidden />글 보기</a>;
}

/** The listing whose details were copied into the item fields. */
export function SelectedListing({ listing, onChange }: { listing: PastListing; onChange: () => void }) {
  const card = useRef<HTMLElement>(null);
  // On a phone the list is taller than the screen, so bring the filled fields back into view.
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest" }); }, [listing]);
  const parts = listing.item?.components?.length ?? 0;
  const single = listing.price && !listing.price.mixed && listing.price.min === listing.price.max;
  return <section ref={card} className={styles.selected} aria-label="선택한 판매글">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {listing.thumbnailUrl ? <img src={listing.thumbnailUrl} alt="" width={46} height={46} /> : <span className={styles.noImage} />}
    <div className={styles.text}><em>선택한 판매글</em><b>{listing.title}</b><small>{formatListingPrice(listing.price)}{listing.partsOnly ? " · 부품용" : ""}</small></div>
    <div className={styles.actions}><ListingLink listing={listing} /><Button variant="secondary" onClick={onChange}>다른 글 고르기</Button></div>
    <p role="status">{single ? "글 제목과 가격으로 채웠습니다. 틀린 곳은 아래에서 고쳐주세요." : `${listing.price ? "글에 가격이 여러 개라" : "글에서 가격을 찾지 못해"} 금액은 비워두었습니다. 아래에 직접 입력해주세요.`}{parts > 0 && ` 구성품 ${parts}개는 글 가격에 들어 있어 추가 단가가 0원입니다. 없는 것은 지우고 금액을 낮춰주세요.`}</p>
  </section>;
}

/** What we asked for similar used items on fishjoongo.com. Selecting one fills the item fields. */
export function PastListings({ categoryName, name, brand, specification, onSelect }: Props) {
  const { isDemo } = useApp();
  const category = listingCategoryFor(categoryName);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const enabled = !isDemo && (name.trim().length >= 2 || /^[릴찌]$/u.test(name.trim()));
  const key = JSON.stringify([category, name.trim(), brand.trim(), specification.trim(), attempt]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    // Debounce: one request after typing pauses, and an older one still running is cancelled.
    const timer = setTimeout(() => {
      fetchPastListings({ category, name: name.trim(), brand: brand.trim(), specification: specification.trim() }, controller.signal)
        .then(result => { if (!controller.signal.aborted) setLoaded({ key, result }); })
        .catch(() => { if (!controller.signal.aborted) setLoaded({ key, result: null }); });
    }, typingPause);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, category, name, brand, specification, key]);
  if (!enabled) return null;
  const current = loaded?.key === key ? loaded : null;
  if (!current) return <section className={styles.panel} aria-label="우리 판매글 가격"><p className={styles.message} role="status">우리 판매글을 찾는 중입니다.</p></section>;
  if (!current.result) return <section className={styles.panel} aria-label="우리 판매글 가격"><div className={styles.message} role="status"><span>판매글을 불러오지 못했습니다. 견적 입력은 계속할 수 있습니다.</span><Button variant="secondary" onClick={() => setAttempt(value => value + 1)}>다시 시도</Button></div></section>;
  const { range, total, listings, otherSpecification, approximate, severalCategories, broad } = current.result;
  if (!listings.length) return <section className={styles.panel} aria-label="우리 판매글 가격"><p className={styles.message} role="status">용품 판매글 중에는 비슷한 글이 없습니다.</p></section>;
  const note = broad ? "최근 글부터 보여드립니다. 브랜드나 제품명을 함께 입력하면 가격대도 나옵니다."
    : severalCategories ? "여러 종류가 섞여 있습니다. ‘나이스 좌대’처럼 종류를 함께 입력하면 가격대도 나옵니다."
    : range && range.max >= range.min * 3 ? "구성과 상태에 따라 가격 차이가 큽니다. 아래 글을 함께 확인해주세요."
    : otherSpecification ? "같은 규격은 없어 다른 규격을 보여드립니다." : approximate ? "이름이 비슷한 판매글입니다." : !range ? "가격대를 낼 만큼 같은 제품이 없습니다." : "";
  return <section className={styles.panel} aria-label="우리 판매글 가격">
    <div className={styles.head}><span>우리 판매글 {total}건</span>{range && <strong>{formatListingPrice(range)}</strong>}<em>글을 누르면 견적 칸에 채워집니다</em></div>
    {note && <p className={styles.note}>{note}</p>}
    <ul className={styles.list}>{listings.map(listing => <li key={listing.id}><button type="button" className={styles.pick} onClick={() => onSelect(listing)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {listing.thumbnailUrl ? <img src={listing.thumbnailUrl} alt="" loading="lazy" width={46} height={46} /> : <span className={styles.noImage} />}
      <span className={styles.text}><b>{listing.title}</b><small>{listing.lines.join(" · ")}</small></span>
      <span className={styles.meta}><i data-sold={listing.salesStatus === "판매완료"}>{listing.salesStatus}</i><small>{formatDate(listing.createdAt)}</small></span>
      <span className={styles.price}><strong>{formatListingPrice(listing.price)}</strong>{listing.partsOnly ? <small>부품용 · 가격대 제외</small> : listing.price?.mixed ? <small>구성별 가격</small> : listing.kind === "similar" && range ? <small>비슷한 제품</small> : null}</span>
    </button><ListingLink listing={listing} /></li>)}</ul>
  </section>;
}
