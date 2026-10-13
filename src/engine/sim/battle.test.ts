import { describe, expect, it } from 'vitest';
import type { Card } from '../../model/card';
import type { Deck } from '../../model/deck';
import { runBattle, runBattleSet } from './battle';

function poke(over: Partial<Card> & { id: string; name: string }): Card {
  return {
    baseName: over.name,
    category: 'Pokemon',
    setId: 'TST',
    stage: 'Basic',
    hp: 100,
    types: ['Fire'],
    attacks: [],
    ...over,
  };
}
function filler(id: string): Card {
  return { id, name: `Filler ${id}`, baseName: `Filler ${id}`, category: 'Trainer', setId: 'TST', trainerType: 'Item' };
}

function deckOf(mon: Card, count: number): Deck {
  const entries = [
    { card: mon, count },
    ...Array.from({ length: 20 - count }, (_, i) => ({ card: filler(`F${i}`), count: 1 })),
  ];
  return { name: 'test', entries, energyTypes: ['Fire'] };
}

const bigBasic = poke({
  id: 'TST-BIG',
  name: 'Titan',
  hp: 220,
  attacks: [{ name: 'Smash', cost: [], damage: 100 }],
});
const smallBasic = poke({
  id: 'TST-SMALL',
  name: 'Pebble',
  hp: 50,
  attacks: [{ name: 'Tap', cost: [], damage: 10 }],
});

describe('battle sim', () => {
  it('runBattle returns a well-formed result', () => {
    const strong = deckOf(bigBasic, 2);
    const weak = deckOf(smallBasic, 2);
    const r = runBattle(strong, weak, { seedA: 1, seedB: 2, keepLog: true });
    expect(['A', 'B', null]).toContain(r.winner);
    expect(r.pointsA).toBeGreaterThanOrEqual(0);
    expect(r.pointsA).toBeLessThanOrEqual(3);
    expect(r.pointsB).toBeGreaterThanOrEqual(0);
    expect(r.pointsB).toBeLessThanOrEqual(3);
    expect(r.turns).toBeGreaterThan(0);
    expect(r.log.length).toBeGreaterThan(0);
  });

  it('a much stronger attacker wins the vast majority of games', () => {
    const strong = deckOf(bigBasic, 2);
    const weak = deckOf(smallBasic, 2);
    const agg = runBattleSet(strong, weak, { iterations: 200, seed: 42 });
    expect(agg.winRateA).toBeGreaterThan(0.8);
    expect(agg.winsA).toBeGreaterThan(agg.winsB);
  });

  it('mirror matches are close to 50/50 over many games', () => {
    const deck = deckOf(bigBasic, 2);
    const agg = runBattleSet(deck, deck, { iterations: 300, seed: 7 });
    expect(agg.winRateA).toBeGreaterThan(0.35);
    expect(agg.winRateA).toBeLessThan(0.65);
  });

  it('awards 2 points for knocking out an ex, not 1', () => {
    const exMon = poke({
      id: 'TST-EX',
      name: 'Titan ex',
      hp: 60,
      isEX: true,
      attacks: [{ name: 'Tap', cost: [], damage: 10 }],
    });
    const strong = deckOf(bigBasic, 2);
    const exDeck = deckOf(exMon, 2);
    const r = runBattle(strong, exDeck, { seedA: 3, seedB: 9, keepLog: true });
    // Titan (100 dmg) one-shots the 60 HP ex — first KO should award exactly 2 points to A.
    const firstKO = r.log.find((l) => l.text.startsWith('KO'));
    expect(firstKO?.text).toContain('+2 pts');
  });
});
