import { describe, expect, it } from 'vitest';
import type { Card } from '../model/card';
import { koPoints } from '../model/card';
import type { Deck } from '../model/deck';
import { stepProbabilityByTurn } from './analytic';
import { hyperAtLeast } from './hypergeometric';
import type { PlanStep } from './plan';

function poke(over: Partial<Card> & { id: string; name: string }): Card {
  return { baseName: over.name, category: 'Pokemon', setId: 'T', stage: 'Basic', hp: 60, attacks: [], ...over };
}

const starter = poke({ id: 'S', name: 'Starter' });
const otherBasic = poke({ id: 'B', name: 'OtherBasic' });
const stage1 = poke({ id: 'E', name: 'Evo', stage: 'Stage1', evolveFrom: 'Starter' });

function deckWith(...entries: [Card, number][]): Deck {
  return { name: 't', entries: entries.map(([card, count]) => ({ card, count })), energyTypes: ['Fire'] };
}

const starterStep: PlanStep = {
  id: 'starter',
  label: 's',
  anyOf: ['S'],
  need: 1,
  byTurn: 1,
  weight: 3,
  kind: 'starter',
};

describe('analytic — basic-Pokémon opening guarantee', () => {
  it('raises P(Basic starter in opening) above the unconditioned hypergeometric', () => {
    // 2 starters + 2 other basics + 16 non-basic filler.
    const filler = poke({ id: 'F', name: 'Filler', stage: 'Stage2' });
    const deck = deckWith([starter, 2], [otherBasic, 2], [filler, 16]);
    const p = stepProbabilityByTurn(deck, starterStep, 1);

    // Unconditioned average of on-the-play (5 cards) and on-the-draw (6).
    const raw = (hyperAtLeast(20, 2, 5, 1) + hyperAtLeast(20, 2, 6, 1)) / 2;
    expect(p).toBeGreaterThan(raw);
    expect(p).toBeLessThan(1);
  });

  it('with lots of basics the guarantee barely changes anything', () => {
    const deck = deckWith([starter, 2], [otherBasic, 10], [stage1, 2], [poke({ id: 'X', name: 'X' }), 6]);
    const p = stepProbabilityByTurn(deck, starterStep, 1);
    const raw = (hyperAtLeast(20, 2, 5, 1) + hyperAtLeast(20, 2, 6, 1)) / 2;
    expect(Math.abs(p - raw)).toBeLessThan(0.05);
  });

  it('probability is monotonic increasing over turns', () => {
    const deck = deckWith([starter, 2], [otherBasic, 3], [stage1, 2], [poke({ id: 'X', name: 'X' }), 13]);
    let prev = 0;
    for (let t = 1; t <= 10; t++) {
      const p = stepProbabilityByTurn(deck, starterStep, t);
      expect(p).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = p;
    }
  });
});

describe('koPoints', () => {
  it('regular = 1, ex = 2, Mega ex = 3', () => {
    expect(koPoints(poke({ id: 'a', name: 'A' }))).toBe(1);
    expect(koPoints(poke({ id: 'b', name: 'B ex', isEX: true }))).toBe(2);
    expect(koPoints(poke({ id: 'c', name: 'Mega C ex', isEX: true, isMega: true }))).toBe(3);
  });
});
