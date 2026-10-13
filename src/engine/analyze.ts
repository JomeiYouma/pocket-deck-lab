import type { Deck } from '../model/deck';
import { analyzePlan, type AnalyticResult } from './analytic';
import { autoGamePlan, type GamePlan } from './plan';
import { runMonteCarlo, type MonteCarloOptions, type MonteCarloResult, type SpeedMode } from './sim/montecarlo';
import { scoreDeck, type DeckScore, type SubScoreKey } from './metrics/score';

export interface FullAnalysis {
  plan: GamePlan;
  analytic: AnalyticResult;
  monteCarlo: MonteCarloResult;
  score: DeckScore;
}

export interface AnalyzeOptions extends MonteCarloOptions {
  weights?: Record<SubScoreKey, number>;
  speedMode?: SpeedMode;
}

export function analyzeDeck(deck: Deck, plan?: GamePlan, opts: AnalyzeOptions = {}): FullAnalysis {
  const gamePlan = plan ?? autoGamePlan(deck);
  const analytic = analyzePlan(deck, gamePlan);
  const monteCarlo = runMonteCarlo(deck, gamePlan, { ...opts, speedMode: opts.speedMode });
  const score = scoreDeck(deck, gamePlan, analytic, monteCarlo, opts.weights);
  return { plan: gamePlan, analytic, monteCarlo, score };
}
