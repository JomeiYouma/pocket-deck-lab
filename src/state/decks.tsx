import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { SAMPLE_DECKS } from '../data/sampleDecks';
import META_DECKS from '../data/metaDecks.json';
import { makeSavedDeck, slug, type SavedDeck } from '../data/savedDeck';

const STORE_KEY = 'pdl:v1:decks';

interface MetaDeckSeed {
  name: string;
  share?: number;
  list: string;
}

function seedDecks(): SavedDeck[] {
  const samples: SavedDeck[] = SAMPLE_DECKS.map((d) => ({
    id: `sample-${slug(d.label)}`,
    name: d.label,
    source: 'sample',
    list: d.text,
    updatedAt: 0,
  }));
  const meta: SavedDeck[] = (META_DECKS as MetaDeckSeed[]).map((d) => ({
    id: `limitless-${slug(d.name)}`,
    name: d.name,
    source: 'limitless',
    list: d.list,
    meta: { share: d.share },
    updatedAt: 0,
  }));
  return [...samples, ...meta];
}

function load(): SavedDeck[] {
  let stored: SavedDeck[] = [];
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) stored = JSON.parse(raw) as SavedDeck[];
  } catch {
    /* ignore */
  }
  const byId = new Map<string, SavedDeck>();
  for (const d of seedDecks()) byId.set(d.id, d);
  for (const d of stored) byId.set(d.id, d); // user edits win
  return [...byId.values()];
}

function persist(decks: SavedDeck[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(decks));
  } catch {
    /* ignore */
  }
}

interface DecksContextValue {
  decks: SavedDeck[];
  get(id: string): SavedDeck | undefined;
  upsert(deck: SavedDeck): void;
  remove(id: string): void;
  /** Replace every deck whose source is 'limitless' with a fresh synced set. */
  replaceLimitless(seeds: { name: string; share?: number; list: string }[]): SavedDeck[];
}

const DecksContext = createContext<DecksContextValue | null>(null);

export function DecksProvider({ children }: { children: ReactNode }) {
  const [decks, setDecks] = useState<SavedDeck[]>(load);

  const save = useCallback((next: SavedDeck[]) => {
    setDecks(next);
    persist(next);
  }, []);

  const value = useMemo<DecksContextValue>(
    () => ({
      decks,
      get: (id) => decks.find((d) => d.id === id),
      upsert: (deck) => {
        const idx = decks.findIndex((d) => d.id === deck.id);
        const next = idx >= 0 ? decks.map((d) => (d.id === deck.id ? deck : d)) : [...decks, deck];
        save(next);
      },
      remove: (id) => save(decks.filter((d) => d.id !== id)),
      replaceLimitless: (seeds) => {
        const kept = decks.filter((d) => d.source !== 'limitless');
        const fresh: SavedDeck[] = seeds.map((s) => ({
          id: `limitless-${slug(s.name)}`,
          name: s.name,
          source: 'limitless',
          list: s.list,
          meta: { share: s.share },
          updatedAt: Date.now(),
        }));
        const next = [...kept, ...fresh];
        save(next);
        return fresh;
      },
    }),
    [decks, save],
  );

  return <DecksContext.Provider value={value}>{children}</DecksContext.Provider>;
}

export function useDecks(): DecksContextValue {
  const ctx = useContext(DecksContext);
  if (!ctx) throw new Error('useDecks must be used within DecksProvider');
  return ctx;
}

export { makeSavedDeck };
