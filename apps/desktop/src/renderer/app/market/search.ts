import type { MarketCard } from '@hi-harness/contracts';

/** Only the local, already verified cards are searched. Preserve the publisher's order. */
export function searchCards(items: readonly MarketCard[], query: string, locale: 'en' | 'zh-CN') {
  const terms = query.trim().toLocaleLowerCase(locale).split(/\s+/).filter(Boolean);
  if (!terms.length) return items;
  return items.filter((card) => {
    const { title, summary } = card.copy[locale];
    const text = [title, summary, ...card.tags].join(' ').toLocaleLowerCase(locale);
    return terms.every((term) => text.includes(term));
  });
}
