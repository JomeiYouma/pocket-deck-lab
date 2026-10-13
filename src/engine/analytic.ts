import { countBasics, DECK_SIZE, OPENING_HAND, type Deck } from '../model/deck';
import { isBasic } from '../model/card';
import { hyperAtLeast, multiHyper } from './hypergeometric';
import type { GamePlan, PlanStep } from './plan';
import { copiesById } from './plan';

// Realistic early-game window. Pocket's hard cap is 30 turns (versus) / 50 (solo);
// almost every deck is set up or dead long before turn 10.
export const MAX_TURN = 10;

/**
 * Cards a player has seen by the moment they take their actions on `turn`.
 * PTCG Pocket: the player going first does NOT draw on turn 1 (and gets no Energy).
 */
export function cardsSeen(turn: number, onThePlay: boolean): number {
  const drawn = onThePlay ? turn - 1 : turn;
  return Math.min(DECK_SIZE, OPENING_HAND + Math.max(0, drawn));
}

/** Copies in the deck that satisfy a step (sum over its interchangeable outs). */
export function stepOuts(deck: Deck, step: PlanStep): number {
  const copies = copiesById(deck);
  return step.anyOf.reduce((n, id) => n + (copies.get(id) ?? 0), 0);
}

/** Of a step's out-copies, how many are Basic Pokémon. */
function stepBasicOuts(deck: Deck, step: PlanStep): number {
  return deck.entries.reduce(
    (n, e) => n + (step.anyOf.includes(e.card.id) && isBasic(e.card) ? e.count : 0),
    0,
  );
}

/**
 * P(step satisfied within `seen` cards), conditioned on Pocket's guarantee that
 * the opening hand contains at least one Basic Pokémon. (Approximated as
 * "≥1 Basic among the seen cards", which the true guarantee implies; the gap is
 * negligible past turn 1.)
 */
function condProb(N: number, seen: number, K: number, need: number, basicOuts: number, totalBasics: number): number {
  if (K === 0) return 0;
  if (totalBasics <= 0) return hyperAtLeast(N, K, seen, need);
  const Ksb = Math.min(basicOuts, K);
  const Ksn = K - Ksb;
  const Bx = Math.max(0, totalBasics - Ksb);
  const rest = N - Ksb - Ksn - Bx;
  const pGuar = multiHyper([totalBasics, N - totalBasics], seen, (c) => c[0] >= 1);
  if (pGuar <= 0) return hyperAtLeast(N, K, seen, need);
  const pBoth = multiHyper(
    [Ksb, Ksn, Bx, rest],
    seen,
    (c) => c[0] + c[1] >= need && c[0] + c[2] >= 1,
  );
  return Math.min(1, pBoth / pGuar);
}

/** P(step satisfied by `turn`), averaged 50/50 over going first / second. */
export function stepProbabilityByTurn(deck: Deck, step: PlanStep, turn: number): number {
  const K = stepOuts(deck, step);
  if (K === 0) return 0;
  const totalBasics = countBasics(deck);
  const basicOuts = stepBasicOuts(deck, step);
  const pPlay = condProb(DECK_SIZE, cardsSeen(turn, true), K, step.need, basicOuts, totalBasics);
  const pDraw = condProb(DECK_SIZE, cardsSeen(turn, false), K, step.need, basicOuts, totalBasics);
  return (pPlay + pDraw) / 2;
}

export interface StepAnalysis {
  step: PlanStep;
  outs: number;
  /** P(satisfied by step.byTurn). */
  probByTarget: number;
  /** P(satisfied) for turns 1..MAX_TURN. */
  curve: number[];
}

export interface AnalyticResult {
  steps: StepAnalysis[];
  /** Weighted mean of probByTarget, 0..100. */
  consistencyScore: number;
  /** P(every step satisfied by its own target turn), assuming independence (rough lower-ish bound). */
  allStepsProb: number;
}

export function analyzePlan(deck: Deck, plan: GamePlan): AnalyticResult {
  const steps: StepAnalysis[] = plan.steps.map((step) => {
    const curve: number[] = [];
    for (let t = 1; t <= MAX_TURN; t++) curve.push(stepProbabilityByTurn(deck, step, t));
    return {
      step,
      outs: stepOuts(deck, step),
      probByTarget: stepProbabilityByTurn(deck, step, step.byTurn),
      curve,
    };
  });

  const wSum = steps.reduce((s, a) => s + a.step.weight, 0) || 1;
  const consistencyScore = (steps.reduce((s, a) => s + a.step.weight * a.probByTarget, 0) / wSum) * 100;
  const allStepsProb = steps.reduce((p, a) => p * a.probByTarget, 1);

  return { steps, consistencyScore, allStepsProb };
}
