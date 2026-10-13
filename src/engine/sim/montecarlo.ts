import type { Deck } from '../../model/deck';
import type { GamePlan } from '../plan';
import { MAX_TURN } from '../analytic';
import { runGoldfish, type GoldfishRun } from './goldfish';

export type SpeedMode = 'stronger-attacker' | 'full-bench';

export interface StepSimResult {
  stepId: string;
  /** P(access satisfied by the step's target turn). */
  metByTarget: number;
  /** Mean turn the step is first satisfied (games where it never happens excluded). */
  meanMetTurn: number;
  neverRate: number;
}

/** One speed mode's aggregate (stronger-attacker or full-bench). */
export interface SpeedProfile {
  mode: SpeedMode;
  /** Goal-turn histogram: index 0 => turn 1 … (length maxTurn). */
  histogram: number[];
  /** Fraction of games the goal state was never reached. */
  neverRate: number;
  /** Mean goal turn over games that reached it. */
  meanTurn: number;
  medianTurn: number;
  /**
   * Bench-completion-smoothed score 0..1: the mean, over games and turns, of how
   * far along the goal the board was each turn. Rewards partial progress reached
   * early over everything landing at once at the end.
   */
  smoothedProgress: number;
  /** Mean progress curve (index 0 => turn 1), for plotting. */
  progressCurve: number[];
}

export interface BrickResult {
  /** Fraction of games that bricked (a dead turn before the goal was reachable). */
  rate: number;
  /** Mean turn the brick happened, over games that bricked. */
  meanTurn: number;
}

export interface MonteCarloResult {
  iterations: number;
  maxTurn: number;

  /** Both speed modes, always computed; the score picks one via `speedMode`. */
  speed: Record<SpeedMode, SpeedProfile>;
  speedMode: SpeedMode;
  /** Brick, evaluated against each speed mode's goal. */
  brick: Record<SpeedMode, BrickResult>;

  /**
   * Mean, over games with a fully-evolved attacker, of the average per-turn
   * damage output (Active + Bench spread, all sources combined) between the
   * first fully-evolved Pokémon and the fully-evolved full bench.
   */
  meanDamageOutput: number;
  /** Fraction of games that contributed to `meanDamageOutput`. */
  damageOutputSampleRate: number;
  /** Mean damage-output window length in turns. */
  meanDamageWindow: number;
  /** Mean estimated damage output per turn, across all games (index 0 => turn 1). */
  meanDamageByTurn: number[];
  /** True if any counted attack leaned on an opponent-board assumption. */
  damageUsesOpponentAssumptions: boolean;

  // --- back-compat: "attacker online" (in play + evolved + attack payable) ---
  onlineHistogram: number[];
  onlineNever: number;
  meanOnlineTurn: number;
  medianOnlineTurn: number;
  /** P(attacker not online by turn 4, or never) — kept for older callers. */
  brickRate: number;

  steps: StepSimResult[];
  meanMulligans: number;
  meanWastedEnergy: number;
  meanUnmodeled: number;
}

export interface MonteCarloOptions {
  iterations?: number;
  maxTurn?: number;
  seed?: number;
  speedMode?: SpeedMode;
  onProgress?: (done: number, total: number) => void;
}

const MODES: SpeedMode[] = ['stronger-attacker', 'full-bench'];

function goalTurn(run: GoldfishRun, mode: SpeedMode): number | undefined {
  return mode === 'full-bench' ? run.benchFullEvolvedTurn : run.attackerActiveOnlineTurn;
}
function progressCurveOf(run: GoldfishRun, mode: SpeedMode): number[] {
  return mode === 'full-bench' ? run.benchProgressByTurn : run.attackerProgressByTurn;
}

interface SpeedAgg {
  histogram: number[];
  never: number;
  sum: number;
  count: number;
  turns: number[];
  smoothedSum: number;
  curveSum: number[];
}
interface BrickAgg {
  bricked: number;
  turnSum: number;
}

export function runMonteCarlo(deck: Deck, plan: GamePlan, opts: MonteCarloOptions = {}): MonteCarloResult {
  const iterations = opts.iterations ?? 20000;
  const maxTurn = opts.maxTurn ?? MAX_TURN;
  const baseSeed = opts.seed ?? 0x9e3779b9;
  const speedMode: SpeedMode = opts.speedMode ?? 'stronger-attacker';

  const speedAgg: Record<SpeedMode, SpeedAgg> = {
    'stronger-attacker': freshSpeedAgg(maxTurn),
    'full-bench': freshSpeedAgg(maxTurn),
  };
  const brickAgg: Record<SpeedMode, BrickAgg> = {
    'stronger-attacker': { bricked: 0, turnSum: 0 },
    'full-bench': { bricked: 0, turnSum: 0 },
  };

  const onlineHistogram = new Array(maxTurn).fill(0);
  let onlineNever = 0;
  let onlineSum = 0;
  let onlineCount = 0;
  const onlineTurns: number[] = [];
  let legacyBrick = 0;

  let dmgOutputSum = 0;
  let dmgOutputCount = 0;
  let dmgWindowSum = 0;
  let dmgUsesOppAssumptions = false;
  const dmgByTurnSum = new Array(maxTurn).fill(0);

  const stepAgg = new Map<string, { met: number; sum: number; count: number; never: number }>();
  for (const s of plan.steps) stepAgg.set(s.id, { met: 0, sum: 0, count: 0, never: 0 });

  let mulliganSum = 0;
  let wastedSum = 0;
  let unmodeledSum = 0;

  const progressEvery = Math.max(1, Math.floor(iterations / 50));

  for (let i = 0; i < iterations; i++) {
    const onThePlay = i % 2 === 0;
    const run = runGoldfish(deck, plan, { onThePlay, maxTurn, seed: baseSeed + i * 2654435761 });

    mulliganSum += run.mulligans;
    wastedSum += run.wastedEnergy;
    unmodeledSum += run.unmodeled;

    // --- speed modes + brick ---
    for (const mode of MODES) {
      const agg = speedAgg[mode];
      const g = goalTurn(run, mode);
      const curve = progressCurveOf(run, mode);
      let area = 0;
      for (let t = 0; t < maxTurn; t++) {
        const v = curve[t] ?? (t > 0 ? curve[t - 1] ?? 0 : 0);
        area += v;
        agg.curveSum[t] += v;
      }
      agg.smoothedSum += area / maxTurn;

      if (g === undefined) {
        agg.never++;
      } else {
        agg.histogram[g - 1]++;
        agg.sum += g;
        agg.count++;
        agg.turns.push(g);
      }

      // Brick: not bricked at all if the goal was reached this game. Otherwise it
      // only counts as a brick if there was a genuinely dead turn — one where the
      // player could neither add to the bench, nor evolve, nor slow the opponent,
      // nor attack. A game that keeps developing but never quite assembles the
      // win condition is "slow", not "bricked" (that shows up in Vitesse).
      const ba = brickAgg[mode];
      if (g === undefined) {
        for (let t = 1; t < maxTurn; t++) {
          if (!(run.progressByTurn[t] ?? false)) {
            ba.bricked++;
            ba.turnSum += t + 1;
            break;
          }
        }
      }
    }

    // --- back-compat "attacker online" ---
    if (run.attackerOnlineTurn === undefined) {
      onlineNever++;
      legacyBrick++;
    } else {
      onlineHistogram[run.attackerOnlineTurn - 1]++;
      onlineSum += run.attackerOnlineTurn;
      onlineCount++;
      onlineTurns.push(run.attackerOnlineTurn);
      if (run.attackerOnlineTurn > 4) legacyBrick++;
    }

    // --- damage output window ---
    for (let t = 0; t < maxTurn; t++) dmgByTurnSum[t] += run.damageByTurn[t] ?? 0;
    const start = run.firstFullEvoTurn ?? run.attackerOnlineTurn;
    if (start !== undefined) {
      const s = Math.min(Math.max(start, 1), maxTurn);
      const end = Math.min(Math.max(run.benchFullEvolvedTurn ?? maxTurn, s), maxTurn);
      let sum = 0;
      for (let t = s; t <= end; t++) sum += run.damageByTurn[t - 1] ?? 0;
      const window = end - s + 1;
      dmgOutputSum += sum / window;
      dmgWindowSum += window;
      dmgOutputCount++;
    }

    for (const s of plan.steps) {
      const agg = stepAgg.get(s.id)!;
      const t = run.stepMetTurn[s.id];
      if (t === undefined) agg.never++;
      else {
        agg.sum += t;
        agg.count++;
        if (t <= s.byTurn) agg.met++;
      }
    }

    if (opts.onProgress && i % progressEvery === 0) opts.onProgress(i, iterations);
  }

  // Detect opponent-assumption reliance from the deck's attack texts (cheap, once).
  dmgUsesOppAssumptions = deck.entries.some((e) =>
    (e.card.attacks ?? []).some((a) =>
      /your opponent's|pok[eé]mon ex, this attack|has damage on it, this attack/i.test(a.text ?? ''),
    ),
  );

  const speed = buildSpeedProfiles(speedAgg, iterations, maxTurn);
  const brick: Record<SpeedMode, BrickResult> = {
    'stronger-attacker': finishBrick(brickAgg['stronger-attacker'], iterations),
    'full-bench': finishBrick(brickAgg['full-bench'], iterations),
  };

  onlineTurns.sort((a, b) => a - b);
  const median = onlineTurns.length ? onlineTurns[Math.floor(onlineTurns.length / 2)] : maxTurn;

  const steps: StepSimResult[] = plan.steps.map((s) => {
    const agg = stepAgg.get(s.id)!;
    return {
      stepId: s.id,
      metByTarget: agg.met / iterations,
      meanMetTurn: agg.count ? agg.sum / agg.count : maxTurn,
      neverRate: agg.never / iterations,
    };
  });

  if (opts.onProgress) opts.onProgress(iterations, iterations);

  return {
    iterations,
    maxTurn,
    speed,
    speedMode,
    brick,
    meanDamageOutput: dmgOutputCount ? dmgOutputSum / dmgOutputCount : 0,
    damageOutputSampleRate: dmgOutputCount / iterations,
    meanDamageWindow: dmgOutputCount ? dmgWindowSum / dmgOutputCount : 0,
    meanDamageByTurn: dmgByTurnSum.map((x) => x / iterations),
    damageUsesOpponentAssumptions: dmgUsesOppAssumptions,
    onlineHistogram,
    onlineNever,
    meanOnlineTurn: onlineCount ? onlineSum / onlineCount : maxTurn,
    medianOnlineTurn: median,
    brickRate: legacyBrick / iterations,
    steps,
    meanMulligans: mulliganSum / iterations,
    meanWastedEnergy: wastedSum / iterations,
    meanUnmodeled: unmodeledSum / iterations,
  };
}

function freshSpeedAgg(maxTurn: number): SpeedAgg {
  return {
    histogram: new Array(maxTurn).fill(0),
    never: 0,
    sum: 0,
    count: 0,
    turns: [],
    smoothedSum: 0,
    curveSum: new Array(maxTurn).fill(0),
  };
}

function buildSpeedProfiles(
  agg: Record<SpeedMode, SpeedAgg>,
  iterations: number,
  maxTurn: number,
): Record<SpeedMode, SpeedProfile> {
  const one = (mode: SpeedMode): SpeedProfile => {
    const a = agg[mode];
    a.turns.sort((x, y) => x - y);
    return {
      mode,
      histogram: a.histogram,
      neverRate: a.never / iterations,
      meanTurn: a.count ? a.sum / a.count : maxTurn,
      medianTurn: a.turns.length ? a.turns[Math.floor(a.turns.length / 2)] : maxTurn,
      smoothedProgress: a.smoothedSum / iterations,
      progressCurve: a.curveSum.map((x) => x / iterations),
    };
  };
  return { 'stronger-attacker': one('stronger-attacker'), 'full-bench': one('full-bench') };
}

function finishBrick(a: BrickAgg, iterations: number): BrickResult {
  return {
    rate: a.bricked / iterations,
    meanTurn: a.bricked ? a.turnSum / a.bricked : 0,
  };
}
