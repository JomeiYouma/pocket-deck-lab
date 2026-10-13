export type DeckSource = 'sample' | 'limitless' | 'custom';

/**
 * A deck as stored in the app. The canonical form is the decklist `list` string
 * (same format the textarea import accepts); everything else is derived.
 */
export interface SavedDeck {
  id: string;
  name: string;
  source: DeckSource;
  /** Decklist text, including the `Name:` and `Energy:` lines. */
  list: string;
  meta?: { share?: number; note?: string };
  updatedAt: number;
}

export function countCardsInList(list: string): number {
  let n = 0;
  for (const line of list.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s*x?\s+\S/i);
    if (m && !/^(name|nom|deck|energy|énergie|energie|zone)\s*[:=]/i.test(line.trim())) n += Number(m[1]);
  }
  return n;
}

export function makeSavedDeck(
  name: string,
  list: string,
  source: DeckSource = 'custom',
  meta?: SavedDeck['meta'],
): SavedDeck {
  return {
    id: `${source}-${slug(name)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    source,
    list,
    meta,
    updatedAt: Date.now(),
  };
}

export function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}
