import type { Card, EnergyType } from './card';
import { isBasic } from './card';

export const DECK_SIZE = 20;
export const MAX_COPIES = 2;
export const MAX_ENERGY_TYPES = 3;
export const OPENING_HAND = 5;
export const MAX_HAND = 10;
export const BENCH_SIZE = 3;
export const POINTS_TO_WIN = 3;

export interface DeckEntry {
  card: Card;
  count: number;
}

export interface Deck {
  name: string;
  entries: DeckEntry[];
  /** Energy types registered in the Energy Zone (1..3). */
  energyTypes: EnergyType[];
}

export interface DeckIssue {
  level: 'error' | 'warning';
  message: string;
}

export function totalCards(deck: Deck): number {
  return deck.entries.reduce((n, e) => n + e.count, 0);
}

/** Flat list of every card copy in the deck (length === totalCards). */
export function expandDeck(deck: Deck): Card[] {
  const out: Card[] = [];
  for (const e of deck.entries) for (let i = 0; i < e.count; i++) out.push(e.card);
  return out;
}

export function countBasics(deck: Deck): number {
  return deck.entries.reduce((n, e) => n + (isBasic(e.card) ? e.count : 0), 0);
}

export function validateDeck(deck: Deck): DeckIssue[] {
  const issues: DeckIssue[] = [];
  const total = totalCards(deck);

  if (total !== DECK_SIZE) {
    issues.push({
      level: 'error',
      message: `Le deck contient ${total} carte(s), il en faut exactement ${DECK_SIZE}.`,
    });
  }

  // "max 2 per name" is by the exact card name: reprints across sets collapse,
  // but "Pikachu" and "Pikachu ex" are distinct and each may appear twice.
  const byName = new Map<string, number>();
  for (const e of deck.entries) {
    byName.set(e.card.name, (byName.get(e.card.name) ?? 0) + e.count);
  }
  for (const [name, n] of byName) {
    if (n > MAX_COPIES) {
      issues.push({ level: 'error', message: `${n} exemplaires de « ${name} » (max ${MAX_COPIES}).` });
    }
  }

  for (const e of deck.entries) {
    if (e.count < 1) issues.push({ level: 'error', message: `« ${e.card.name} » a un compte invalide.` });
  }

  if (countBasics(deck) === 0) {
    issues.push({ level: 'error', message: 'Aucun Pokémon de base — le deck ne peut pas démarrer.' });
  }

  if (deck.energyTypes.length === 0) {
    issues.push({ level: 'error', message: 'Aucun type d’énergie enregistré dans la Zone Énergie.' });
  }
  if (deck.energyTypes.length > MAX_ENERGY_TYPES) {
    issues.push({
      level: 'error',
      message: `${deck.energyTypes.length} types d’énergie enregistrés (max ${MAX_ENERGY_TYPES}).`,
    });
  }

  // Warning: an attack needs a colored energy the Zone can't produce.
  const needed = new Set<EnergyType>();
  for (const e of deck.entries) {
    for (const atk of e.card.attacks ?? []) {
      for (const c of atk.cost) if (c !== 'Colorless') needed.add(c);
    }
  }
  for (const t of needed) {
    if (!deck.energyTypes.includes(t)) {
      issues.push({
        level: 'warning',
        message: `Des attaques demandent de l’énergie ${t}, absente de la Zone Énergie.`,
      });
    }
  }

  const basicCount = countBasics(deck);
  if (total === DECK_SIZE && basicCount > 0 && basicCount < 5) {
    issues.push({
      level: 'warning',
      message: `Seulement ${basicCount} Pokémon de base — risque de mains lentes malgré la pioche garantie.`,
    });
  }

  return issues;
}

export function deckHasErrors(deck: Deck): boolean {
  return validateDeck(deck).some((i) => i.level === 'error');
}
