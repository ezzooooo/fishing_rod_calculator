const rates = [.4, .45, .5, .55, .6, .65, .7, .75, .8, .85, .9, .95, 1];

export const rateLabel = (rate: number | null) => rate === null ? "직접 입력" : `${Number((rate * 100).toFixed(4))}%`;

/** Keep a previously entered percentage selectable without rounding the saved price. */
export function QuoteRateOptions({ current }: { current?: number | null }) {
  const options = current == null || rates.includes(current) ? rates : [...rates, current].sort((a, b) => a - b);
  return options.map(rate => <option key={rate} value={rate}>{rateLabel(rate)}</option>);
}
