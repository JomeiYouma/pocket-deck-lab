import type { Card, EnergyType } from '../model/card';
import { ZONE_ENERGY_TYPES } from '../model/card';
import type { Deck, DeckEntry } from '../model/deck';

export interface ParsedLine {
  count: number;
  raw: string;
  idToken?: string;
  name: string;
}

const ID_RX = /([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\s*$/;

export function parseDecklistText(text: string): {
  lines: ParsedLine[];
  energyTypes: EnergyType[];
  deckName: string;
} {
  const lines: ParsedLine[] = [];
  let energyTypes: EnergyType[] = [];
  let deckName = 'Deck importé';

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const nameMatch = line.match(/^(?:name|nom|deck)\s*[:=]\s*(.+)$/i);
    if (nameMatch) {
      deckName = nameMatch[1].trim();
      continue;
    }
    const energyMatch = line.match(/^(?:energy|énergie|energie|zone)\s*[:=]\s*(.+)$/i);
    if (energyMatch) {
      energyTypes = energyMatch[1]
        .split(/[,;/\s]+/)
        .map((t) => ZONE_ENERGY_TYPES.find((z) => z.toLowerCase() === t.toLowerCase()))
        .filter((t): t is EnergyType => Boolean(t));
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('//') ||
      /^(pokémon|pokemon|trainer|trainers|item|supporter|tool)s?\b/i.test(line)
    ) {
      continue;
    }

    const m = line.match(/^(\d+)\s*x?\s+(.*)$/i);
    if (!m) continue;
    const count = Number(m[1]);
    let rest = m[2].trim();
    let idToken: string | undefined;
    const idm = rest.match(ID_RX);
    if (idm) {
      idToken = idm[1];
      rest = rest.slice(0, idm.index).trim();
    }
    lines.push({ count, raw: line, idToken, name: rest });
  }

  return { lines, energyTypes, deckName };
}

/** Infer up to 3 Energy Zone types from the deck's colored attack costs. */
export function inferEnergyTypes(cards: Card[]): EnergyType[] {
  const freq = new Map<EnergyType, number>();
  for (const c of cards) {
    for (const atk of c.attacks ?? []) {
      for (const sym of atk.cost) {
        if (sym === 'Colorless') continue;
        freq.set(sym, (freq.get(sym) ?? 0) + 1);
      }
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([t]) => t);
}

export function deckToText(deck: Deck): string {
  const poke = deck.entries.filter((e) => e.card.category === 'Pokemon');
  const trainer = deck.entries.filter((e) => e.card.category === 'Trainer');
  const fmt = (e: DeckEntry) => `${e.count} ${e.card.name} ${e.card.id}`;
  return [
    `Name: ${deck.name}`,
    `Energy: ${deck.energyTypes.join(', ')}`,
    '',
    '# Pokémon',
    ...poke.map(fmt),
    '',
    '# Trainer',
    ...trainer.map(fmt),
  ].join('\n');
}
