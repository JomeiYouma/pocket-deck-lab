import { describe, expect, it } from 'vitest';
import type { Card } from '../../model/card';
import type { Deck } from '../../model/deck';
import { autoGamePlan } from '../plan';
import { runMonteCarlo } from './montecarlo';
import { isRareCandy } from './goldfish';

function poke(over: Partial<Card> & { id: string; name: string }): Card {
  return {
    baseName: over.name,
    category: 'Pokemon',
    setId: 'TST',
    stage: 'Basic',
    hp: 100,
    types: ['Darkness'],
    attacks: [],
    ...over,
  };
}
function trainer(over: Partial<Card> & { id: string; name: string }): Card {
  return { baseName: over.name, category: 'Trainer', setId: 'TST', trainerType: 'Item', ...over };
}

const larvitar = poke({ id: 'TST-1', name: 'Larvitar', stage: 'Basic', hp: 60 });
const pupitar = poke({ id: 'TST-2', name: 'Pupitar', stage: 'Stage1', evolveFrom: 'Larvitar', hp: 90 });
const tyranitar = poke({
  id: 'TST-3',
  name: 'Tyranitar',
  stage: 'Stage2',
  evolveFrom: 'Pupitar',
  hp: 150,
  isEX: true,
  attacks: [{ name: 'Crunch', cost: ['Darkness', 'Darkness', 'Colorless'], damage: 120 }],
});
const rareCandy = trainer({
  id: 'TST-RC',
  name: 'Rare Candy',
  text: 'Choose 1 of your Basic Pokémon in play. If you have a Stage 2 card in your hand that evolves from that Pokémon, put that card onto the Basic Pokémon to evolve it, skipping the Stage 1.',
});
const giovanni = trainer({
  id: 'TST-GIO',
  name: 'Giovanni',
  trainerType: 'Supporter',
  text: "During this turn, attacks used by your Pokémon do +10 damage to your opponent's Active Pokémon.",
});
const research = trainer({
  id: 'TST-PR',
  name: "Professor's Research",
  trainerType: 'Supporter',
  text: 'Draw 2 cards.',
});
const filler = poke({ id: 'TST-F', name: 'Filler Bug', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] });

function deckOf(entries: [Card, number][]): Deck {
  return { name: 'test', entries: entries.map(([card, count]) => ({ card, count })), energyTypes: ['Darkness'] };
}

describe('goldfish simulator', () => {
  it('detects Rare Candy by name and by text', () => {
    expect(isRareCandy(rareCandy)).toBe(true);
    expect(isRareCandy(giovanni)).toBe(false);
  });

  it('Rare Candy speeds up a Stage 2 line coming online', () => {
    const x = trainer({
      id: 'TST-X',
      name: 'X Speed',
      text: 'During this turn, the Retreat Cost of your Active Pokémon is 1 less.',
    });
    const base: [Card, number][] = [
      [larvitar, 2],
      [pupitar, 2],
      [tyranitar, 2],
      [research, 2],
      [filler, 2],
      [poke({ id: 'TST-F2', name: 'Filler Two', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] }), 2],
      [poke({ id: 'TST-F3', name: 'Filler Three', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] }), 2],
      [poke({ id: 'TST-F4', name: 'Filler Four', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] }), 2],
    ];
    const withCandy = deckOf([...base, [rareCandy, 2], [x, 2]]);
    const withoutCandy = deckOf([...base, [x, 2], [giovanni, 2]]);

    const plan = autoGamePlan(withCandy);
    expect(plan.mainAttackerId).toBe(tyranitar.id);

    const a = runMonteCarlo(withCandy, plan, { iterations: 4000, seed: 1 });
    const b = runMonteCarlo(withoutCandy, autoGamePlan(withoutCandy), { iterations: 4000, seed: 1 });
    expect(a.meanOnlineTurn).toBeLessThan(b.meanOnlineTurn);
  });

  it('reports both speed modes, a damage-output window, and separates slow from brick', () => {
    const deck = deckOf([
      [larvitar, 2],
      [pupitar, 2],
      [tyranitar, 2],
      [rareCandy, 2],
      [research, 2],
      [filler, 2],
      [poke({ id: 'TST-F2', name: 'Filler Two', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] }), 2],
      [poke({ id: 'TST-F3', name: 'Filler Three', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] }), 2],
      [poke({ id: 'TST-F4', name: 'Filler Four', hp: 70, attacks: [{ name: 'Poke', cost: ['Colorless'], damage: 10 }] }), 2],
    ]);
    const plan = autoGamePlan(deck);
    const mc = runMonteCarlo(deck, plan, { iterations: 3000, seed: 7 });

    expect(mc.speed['stronger-attacker'].meanTurn).toBeGreaterThan(0);
    expect(mc.speed['full-bench'].meanTurn).toBeGreaterThanOrEqual(mc.speed['stronger-attacker'].meanTurn);
    expect(mc.speed['full-bench'].smoothedProgress).toBeGreaterThan(0);
    expect(mc.speed['full-bench'].smoothedProgress).toBeLessThanOrEqual(1);

    // Tyranitar hits for 120 → the window mean should be a real, positive number.
    expect(mc.meanDamageOutput).toBeGreaterThan(30);
    expect(mc.damageOutputSampleRate).toBeGreaterThan(0.5);

    // This deck develops every turn (spare basics to bench) → brick stays rare.
    expect(mc.brick['stronger-attacker'].rate).toBeLessThan(0.15);
  });

  it('does not count opponent-only trainers as modelling gaps', () => {
    const deck = deckOf([
      [larvitar, 2],
      [tyranitar, 2],
      [rareCandy, 2],
      [giovanni, 2],
      [research, 2],
      [filler, 2],
      [poke({ id: 'TST-F2', name: 'Filler Two', hp: 70 }), 2],
      [poke({ id: 'TST-F3', name: 'Filler Three', hp: 70 }), 2],
      [poke({ id: 'TST-F4', name: 'Filler Four', hp: 70 }), 2],
      [poke({ id: 'TST-F5', name: 'Filler Five', hp: 70 }), 2],
    ]);
    const mc = runMonteCarlo(deck, autoGamePlan(deck), { iterations: 500 });
    expect(mc.meanUnmodeled).toBe(0);
  });
});
