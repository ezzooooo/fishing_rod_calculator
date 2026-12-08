import type { ReviewedRod } from './rod-import';
import type { ReviewedRodPriceHistory } from './rod-price-correction';

/**
 * Development-preview only: reviewed entries and earlier 신품가 for the demo rods, so the 가격 정정 step
 * has something to show without touching the shipped reviewed list. Names are not in the real list.
 */
export const demoReviewedRods: ReviewedRod[] = [
  { brand: '송원', name: '독야1', lengths: [28, 30, 32, 34, 36], newPrices: { '28': 198000, '32': 250000 }, note: '미리보기용 예시' },
  { brand: '송원', name: '정정 예시대 II', matchNames: ['정정 예시대'], lengths: [30, 32], newPrices: { '30': 128000, '32': 136000 }, note: '미리보기용 예시' },
];
export const demoReviewedRodHistory: ReviewedRodPriceHistory[] = [
  { brand: '송원', name: '독야1', newPrices: { '28': [210000], '36': [290000] } },
  { brand: '송원', name: '정정 예시대 II', newPrices: { '30': [150000], '32': [160000] } },
];
