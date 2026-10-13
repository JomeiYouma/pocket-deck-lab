import { describe, expect, it } from 'vitest';
import type { Attack } from '../../model/card';
import { compileAttack, zeroContext } from './damage';

const atk = (over: Partial<Attack>): Attack => ({ name: 'A', cost: [], damage: 0, ...over });

describe('attack damage model', () => {
  it('scales with your own bench (Altaria-style)', () => {
    const a = atk({ damage: 40, text: "This attack does 20 more damage for each of your Benched Pokémon." });
    const c = compileAttack(a);
    expect(c.estimate({ ...zeroContext(), benchCount: 0 }).toActive).toBe(40);
    expect(c.estimate({ ...zeroContext(), benchCount: 3 }).toActive).toBe(40 + 60);
  });

  it('takes the expected value of coin flips', () => {
    const a = atk({ damage: 0, text: 'Flip 4 coins. This attack does 40 damage for each heads.' });
    // EV = 4 * 0.5 * 40 = 80
    expect(compileAttack(a).estimate(zeroContext()).toActive).toBe(80);

    const b = atk({ damage: 60, text: 'Flip a coin. If heads, this attack does 60 more damage.' });
    expect(compileAttack(b).estimate(zeroContext()).toActive).toBe(60 + 30);

    const t = atk({ damage: 80, text: 'Flip a coin. If tails, this attack does nothing.' });
    expect(compileAttack(t).estimate(zeroContext()).toActive).toBe(40);
  });

  it('scales with energy attached to the attacker', () => {
    const a = atk({ damage: 20, text: 'This attack does 30 more damage for each Energy attached to this Pokémon.' });
    expect(compileAttack(a).estimate({ ...zeroContext(), energyOnAttacker: 3 }).toActive).toBe(20 + 90);
  });

  it('spreads to the opponent bench and flags the estimate as conditional', () => {
    const a = atk({ damage: 100, text: "This attack also does 20 damage to each of your opponent's Benched Pokémon." });
    const e = compileAttack(a).estimate(zeroContext());
    expect(e.toActive).toBe(100);
    expect(e.toBench).toBe(60); // 20 * 3 assumed benched
    expect(e.total).toBe(160);
    expect(e.conditional).toBe(true);
  });

  it('accounts for recoil and energy-discard cadence', () => {
    const a = atk({ damage: 120, text: 'This Pokémon also does 20 damage to itself. Discard 2 Fire Energy from this Pokémon.' });
    const c = compileAttack(a);
    expect(c.estimate(zeroContext()).selfDamage).toBe(20);
    expect(c.energyDiscarded).toBe(2);
  });

  it('treats a plain printed attack as dealing damage', () => {
    expect(compileAttack(atk({ damage: 30 })).dealsDamage).toBe(true);
    expect(compileAttack(atk({ damage: 0, text: 'Draw 2 cards.' })).dealsDamage).toBe(false);
  });

  it('Mega Altaria ex — Mega Harmony scales with the bench (the reported bug)', () => {
    const a = atk({
      damage: 40,
      cost: [],
      text: 'This attack does 30 more damage for each of your Benched Pokémon.',
    });
    expect(compileAttack(a).estimate({ ...zeroContext(), benchCount: 0 }).toActive).toBe(40);
    expect(compileAttack(a).estimate({ ...zeroContext(), benchCount: 3 }).toActive).toBe(40 + 90);
  });

  it('own-bench scaling without "more" replaces, not adds to, the base (Audino-style)', () => {
    const a = atk({ damage: 20, text: 'This attack does 20 damage for each of your Benched Pokémon.' });
    expect(compileAttack(a).estimate({ ...zeroContext(), benchCount: 0 }).toActive).toBe(0);
    expect(compileAttack(a).estimate({ ...zeroContext(), benchCount: 3 }).toActive).toBe(60);
  });

  it('scales with Energy on the opponent board (Active-only and board-wide, with/without "more")', () => {
    const noMore = atk({
      damage: 0,
      text: "This attack does 20 damage for each Energy attached to your opponent's Active Pokémon.",
    });
    const e1 = compileAttack(noMore).estimate(zeroContext());
    expect(e1.toActive).toBeGreaterThan(0);
    expect(e1.conditional).toBe(true);

    const withMore = atk({
      damage: 50,
      text: "This attack does 20 more damage for each Energy attached to all of your opponent's Pokémon.",
    });
    const e2 = compileAttack(withMore).estimate(zeroContext());
    expect(e2.toActive).toBeGreaterThan(50);
    expect(e2.conditional).toBe(true);
  });

  it('scales with cards in the discard pile (Supporter / Item / typed Pokémon)', () => {
    const sup = atk({ damage: 60, text: 'This attack does 20 more damage for each Supporter card in your discard pile.' });
    expect(compileAttack(sup).estimate({ ...zeroContext(), discardSupporterCount: 3 }).toActive).toBe(60 + 60);

    const typed = atk({ damage: 50, text: 'This attack does 20 more damage for each [P] Pokémon in your discard pile.' });
    expect(
      compileAttack(typed).estimate({ ...zeroContext(), discardPokemonByType: { Psychic: 2 } }).toActive,
    ).toBe(50 + 40);
  });

  it('snipes a Benched Pokémon and scales with hand size', () => {
    const snipe = atk({ damage: 0, text: "This attack does 30 damage to 1 of your opponent's Benched Pokémon." });
    const es = compileAttack(snipe).estimate(zeroContext());
    expect(es.toBench).toBe(30);
    expect(es.toActive).toBe(0);

    const hand = atk({ damage: 0, text: 'This attack does 20 damage for each card in your hand.' });
    expect(compileAttack(hand).estimate({ ...zeroContext(), handSize: 4 }).toActive).toBe(80);
  });

  it('takes the expected value of "flip a coin for each Energy/Pokémon" attacks', () => {
    const perEnergy = atk({
      damage: 0,
      text: 'Flip a coin for each Energy attached to this Pokémon. This attack does 30 damage for each heads.',
    });
    // EV = energyOnAttacker * 0.5 * 30
    expect(compileAttack(perEnergy).estimate({ ...zeroContext(), energyOnAttacker: 4 }).toActive).toBe(60);

    const groupBeatdown = atk({
      damage: 0,
      text: 'Flip a coin for each Pokémon you have in play. This attack does 20 damage for each heads.',
    });
    expect(compileAttack(groupBeatdown).estimate({ ...zeroContext(), ownPokemonInPlay: 3 }).toActive).toBe(30);
  });
});
