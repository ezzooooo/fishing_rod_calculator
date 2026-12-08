import { validateReviewedRods, type ReviewedRod } from './rod-import';
import { validateReviewedRodPriceHistory, type ReviewedRodPriceHistory } from './rod-price-correction';

export interface ReviewedRodCorrectionSources { entries: ReviewedRod[]; history: ReviewedRodPriceHistory[] }

/**
 * Reviewed list and its 신품가 history for the 가격 정정 step, loaded on demand so they stay out of the
 * main bundle. The development preview adds a few demo entries for its demo rods.
 */
export async function loadReviewedRodCorrectionSources(demo: boolean): Promise<ReviewedRodCorrectionSources> {
  const [list, history] = await Promise.all([import('./data/reviewed-rods.json'), import('./data/reviewed-rod-price-history.json')]);
  const extra = demo ? await import('./demo-reviewed-rods') : null;
  return {
    entries: validateReviewedRods([...list.default, ...(extra?.demoReviewedRods ?? [])]),
    history: validateReviewedRodPriceHistory([...history.default, ...(extra?.demoReviewedRodHistory ?? [])]),
  };
}
