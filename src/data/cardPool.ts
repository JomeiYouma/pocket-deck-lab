import RAW from './pocket-cards.json';
import type { Card } from '../model/card';
import type { Deck } from '../model/deck';
import { inferEnergyTypes, parseDecklistText } from './decklist';

const ALL = RAW as unknown as Card[];

// Chronological set order (used to order the filter and pick a card's representative print).
const SET_ORDER = [
  'A1', 'A1a', 'A2', 'A2a', 'A2b', 'A3', 'A3a', 'A3b', 'A4', 'A4a', 'A4b',
  'B1', 'B1a', 'B2', 'B2a', 'B2b', 'B3', 'B3a', 'B3b', 'B4', 'B4a', 'P-A', 'P-B',
];
const setRank = (s: string) => {
  const i = SET_ORDER.indexOf(s);
  return i < 0 ? 999 : i;
};

let pool: Card[] | null = null;
let printsByCard: Map<string | number, Card[]> | null = null;

/** Key that identifies one gameplay card (falls back to name for old data). */
const cardKey = (c: Card): string | number => c.dataId ?? `name:${c.name}`;

function buildPrints(): Map<string | number, Card[]> {
  if (printsByCard) return printsByCard;
  const m = new Map<string | number, Card[]>();
  for (const c of ALL) {
    const k = cardKey(c);
    const list = m.get(k);
    if (list) list.push(c);
    else m.set(k, [c]);
  }
  for (const list of m.values()) list.sort((a, b) => setRank(a.setId) - setRank(b.setId));
  printsByCard = m;
  return m;
}

/** Every print (all sets) of the same gameplay card as `card`, oldest set first. */
export function printsFor(card: Card): Card[] {
  return buildPrints().get(cardKey(card)) ?? [];
}

function usefulness(c: Card): number {
  let s = 0;
  if (c.category === 'Pokemon') {
    if (c.attacks?.length) s += 2;
    if (c.abilities?.length) s += 1;
    if (c.hp) s += 1;
  } else if (c.text) {
    s += 2;
  }
  return s;
}

/** One entry per card name (reprints collapse). The representative is the most
 *  complete print, tie-broken to the most recent set. */
export function cardPool(): Card[] {
  if (pool) return pool;
  const reps: Card[] = [];
  for (const [, prints] of buildPrints()) {
    const rep = [...prints].sort(
      (a, b) => usefulness(b) - usefulness(a) || setRank(b.setId) - setRank(a.setId),
    )[0];
    reps.push(rep);
  }
  pool = reps.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return pool;
}

let byIdLower: Map<string, Card> | null = null;

export function cardById(id: string): Card | undefined {
  if (!byIdLower) byIdLower = new Map(ALL.map((c) => [c.id.toLowerCase(), c]));
  return byIdLower.get(id.toLowerCase());
}

export interface PoolStats {
  prints: number;
  unique: number;
  pokemon: number;
  trainers: number;
}

export function poolStats(): PoolStats {
  const p = cardPool();
  return {
    prints: ALL.length,
    unique: p.length,
    pokemon: p.filter((c) => c.category === 'Pokemon').length,
    trainers: p.filter((c) => c.category === 'Trainer').length,
  };
}

export const SET_IDS: string[] = [...new Set(ALL.map((c) => c.setId))].sort(
  (a, b) => setRank(a) - setRank(b),
);

const norm = (s: string) => s.toLowerCase().replace(/\s+ex$/, '').trim();

export function findInPool(name: string): Card | undefined {
  const pool = cardPool();
  const n = name.toLowerCase();
  return (
    pool.find((c) => c.name.toLowerCase() === n) ??
    pool.find((c) => norm(c.name) === norm(name)) ??
    pool.find((c) => c.name.toLowerCase().startsWith(n)) ??
    pool.find((c) => c.name.toLowerCase().includes(n))
  );
}

/** Resolve a decklist string to an engine Deck using the bundled card pool (no network). */
export function resolveListLocally(list: string): { deck: Deck; problems: string[] } {
  const { lines, energyTypes, deckName } = parseDecklistText(list);
  const problems: string[] = [];
  // Key by gameplay identity: reprints of one card collapse, but two different
  // cards that share a name (e.g. two "Pikachu") stay separate.
  const merged = new Map<string | number, { card: Card; count: number }>();
  for (const ln of lines) {
    let card = ln.idToken ? cardById(ln.idToken) : undefined;
    if (!card && ln.name) card = findInPool(ln.name);
    if (!card && ln.idToken && !ln.name) card = findInPool(ln.idToken);
    if (!card) {
      problems.push(
        `Carte introuvable : « ${ln.name || ln.idToken || ln.raw} » — vérifie l'orthographe ou relance « npm run fetch-cards ».`,
      );
      continue;
    }
    const key = card.dataId ?? card.name;
    const e = merged.get(key);
    if (e) e.count += ln.count;
    else merged.set(key, { card, count: ln.count });
  }
  const entries = [...merged.values()];
  const energy = energyTypes.length ? energyTypes : inferEnergyTypes(entries.map((e) => e.card));
  return { deck: { name: deckName, entries, energyTypes: energy }, problems };
}

export function entriesToList(name: string, entries: { card: Card; count: number }[], energy: string[]): string {
  const poke = entries.filter((e) => e.card.category === 'Pokemon');
  const trn = entries.filter((e) => e.card.category === 'Trainer');
  const fmt = (e: { card: Card; count: number }) => `${e.count} ${e.card.name} ${e.card.id}`;
  return [
    `Name: ${name}`,
    `Energy: ${energy.join(', ')}`,
    '',
    '# Pokémon',
    ...poke.map(fmt),
    '',
    '# Trainer',
    ...trn.map(fmt),
    '',
  ].join('\n');
}
