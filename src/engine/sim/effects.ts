import type { Card } from '../../model/card';
import { isBasic } from '../../model/card';
import type { Rng } from '../rng';

/**
 * Effect registry shared by every game mode that plays out a solitaire-style
 * turn (the goldfish consistency sim, and the head-to-head battle sim). Only
 * the cards that affect deck/hand/board state are modelled.
 *
 * `resolveTrainer` returns true if the card changed the game state. Cards that
 * genuinely do nothing without a *real* opponent (disruption, healing, damage
 * buffs, retreat help) return false but are NOT counted as gaps. Only cards
 * that *look* like they should help but aren't handled increment
 * `state.unmodeled`, which lowers the score's confidence.
 *
 * Rare Candy is handled directly by each mode's own evolution logic, not here.
 */

/**
 * The slice of game state a trainer-card effect needs. Both `SimState`
 * (goldfish) and `BattlePlayer` (battle) implement this structurally — neither
 * needs to import the other, and this registry stays agnostic to which one is
 * driving it.
 */
export interface TrainerHost {
  hand: Card[];
  deck: Card[];
  discard: Card[];
  rng: Rng;
  mainId?: string;
  unmodeled: number;
  /** Does the host currently "want" this card (a missing main-line piece)? */
  wants(c: Card): boolean;
  mainAttackerInPlay(): boolean;
  pumpMainAttacker(n: number): number;
  consolidateEnergyToMain(max: number): number;
}

export type TrainerResolver = (state: TrainerHost, card: Card) => boolean;

function drawN(state: TrainerHost, n: number): void {
  for (let i = 0; i < n; i++) {
    if (state.hand.length >= 10 || state.deck.length === 0) break;
    state.hand.push(state.deck.shift()!);
  }
}

/** Move the first deck card matching `pred` into hand. Returns true on success. */
function tutorToHand(state: TrainerHost, pred: (c: Card) => boolean): boolean {
  const idx = state.deck.findIndex(pred);
  if (idx < 0) return false;
  const [card] = state.deck.splice(idx, 1);
  state.hand.push(card);
  return true;
}

const byName: Record<string, TrainerResolver> = {
  "Professor's Research": (s) => (drawN(s, 2), true),
  'Professor Oak': (s) => (drawN(s, 2), true),
  'Iono': (s) => (drawN(s, 3), true),

  'Poké Ball': (s) => tutorToHand(s, (c) => isBasic(c)),
  'Great Ball': (s) => tutorToHand(s, (c) => c.category === 'Pokemon'),
  'Nest Ball': (s) => tutorToHand(s, (c) => isBasic(c)),

  'Pokémon Communication': (s) => {
    // Swap a spare Pokémon from hand for a *random* Pokémon in the deck.
    const spareIdx = s.hand.findIndex((c) => c.category === 'Pokemon' && c.id !== s.mainId);
    const deckPokeIdx = s.deck
      .map((c, i) => (c.category === 'Pokemon' ? i : -1))
      .filter((i) => i >= 0);
    if (spareIdx < 0 || deckPokeIdx.length === 0) return false;
    const pick = deckPokeIdx[s.rng.int(deckPokeIdx.length)];
    const [spare] = s.hand.splice(spareIdx, 1);
    const [want] = s.deck.splice(pick, 1);
    s.deck.push(spare);
    s.hand.push(want);
    return true;
  },

  // Coin-until-tails energy accel onto a Water Pokémon (EV = 1 energy).
  'Misty': (s) => {
    if (!s.mainAttackerInPlay()) return false;
    let heads = 0;
    while (s.rng.next() < 0.5) heads++;
    return s.pumpMainAttacker(heads) > 0 || true;
  },

  // Look at the top card; keep it if it's a Psychic Pokémon, else bury it.
  'Mythical Slab': (s) => {
    if (s.deck.length === 0) return false;
    const top = s.deck[0];
    if (top.category === 'Pokemon' && (top.types ?? []).includes('Psychic')) {
      s.hand.push(s.deck.shift()!);
    } else {
      s.deck.push(s.deck.shift()!);
    }
    return true;
  },

  // Energy consolidation toward the Active spot — only useful once the attacker is Active.
  'Dawn': (s) => (s.consolidateEnergyToMain(1) ? true : false),
  'Lt. Surge': (s) => (s.consolidateEnergyToMain(99) ? true : false),
};

const DRAW_N_RX = /draw (\d+) cards?/i;
const DRAW_ONE_RX = /draw a card/i;
const POKEBALL_RX = /random basic pok[eé]mon from your deck into your hand/i;
const SEARCH_POKE_RX = /put (?:a|1|\d+) .*?pok[eé]mon .*?from your deck into your hand/i;

// Verbs that mean "this card helps you find/assemble your plan".
const CONSISTENCY_RX =
  /draw |search your deck|into your hand|top of your deck|from your deck|attach .*?energy|move .*?energy|evolv/i;
// Effects that only matter with an opponent / board damage.
const DISRUPTION_RX = /opponent|retreat cost|heal \d|less damage|\+\d+ damage|switch (?:out|in)/i;

// Effects that specifically *slow the opponent down* — hand disruption, shuffle-back,
// energy denial, extra retreat/attack cost, forced switch of the opponent's board.
const SLOW_OPPONENT_RX =
  /your opponent (?:shuffles|reveals|can't|puts|discards)|discard(?:s)? .*from your opponent|opponent's? (?:hand|deck)|shuffle .*your opponent's|energy from your opponent|during your opponent's next turn, (?:the defending|attacks used by the defending|if the defending)|opponent's active pok[eé]mon .*(?:is now|can't retreat)|switch (?:in |out )?(?:1 of )?your opponent's/i;

/** True when a card legitimately does nothing in a solitaire game. */
export function isGoldfishNoop(card: Card): boolean {
  if (card.trainerType === 'Tool') return true;
  const t = card.text ?? '';
  return !CONSISTENCY_RX.test(t) && DISRUPTION_RX.test(t);
}

/** True when a Trainer's effect is to slow the opponent down (counts against "brick"). */
export function isDisruption(card: Card): boolean {
  if (card.category !== 'Trainer') return false;
  return SLOW_OPPONENT_RX.test(card.text ?? '');
}

/** True when an Item is worth playing to dig toward the plan. */
export function isConsistencyItem(card: Card): boolean {
  if (byName[card.baseName] !== undefined) return true;
  if (isGoldfishNoop(card)) return false;
  return CONSISTENCY_RX.test(card.text ?? '');
}

export function resolveTrainer(state: TrainerHost, card: Card): boolean {
  const named = byName[card.baseName];
  if (named) return named(state, card);

  const text = card.text ?? '';
  const mN = text.match(DRAW_N_RX);
  if (mN) return drawN(state, Number(mN[1])), true;
  if (DRAW_ONE_RX.test(text)) return drawN(state, 1), true;
  if (POKEBALL_RX.test(text)) return tutorToHand(state, (c) => isBasic(c));
  if (SEARCH_POKE_RX.test(text)) return tutorToHand(state, (c) => c.category === 'Pokemon');

  if (isGoldfishNoop(card)) return false; // irrelevant here, not a modelling gap
  if (CONSISTENCY_RX.test(text)) state.unmodeled += 1; // should help but we don't model it
  return false;
}
