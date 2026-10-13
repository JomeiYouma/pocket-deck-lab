import { cheapestDamagingAttack, koPoints, maxDamage } from '../../model/card';
import type { Deck } from '../../model/deck';
import type { AnalyticResult } from '../analytic';
import { accelSources, pickMainAttacker, recoverySources } from '../plan';
import type { GamePlan } from '../plan';
import { compileAttack, zeroContext } from '../sim/damage';
import { deckLeansOnUnmodeledAccel } from '../sim/goldfish';
import type { MonteCarloResult, SpeedMode } from '../sim/montecarlo';

/**
 * Best-case estimated damage of `card`'s strongest attack once the board is
 * fully developed (full Bench, healthy Energy, a Supporter/Item already played
 * this turn) — the printed number plus every board-scaling clause the damage
 * model recognises. Shown next to the raw printed number so a scaling attacker
 * (Mega Altaria ex's "+30 per Benched Pokémon", etc.) isn't misread as capped
 * at its base damage.
 */
function peakAttackDamage(card: ReturnType<typeof pickMainAttacker>): number {
  if (!card?.attacks?.length) return 0;
  const ctx = {
    ...zeroContext(),
    benchCount: 3,
    benchEvolvedCount: 2,
    energyOnAttacker: 6,
    extraEnergy: 4,
    attackerType: card.types?.[0],
    ownPokemonInPlay: 4,
    handSize: 5,
    supporterPlayedThisTurn: true,
    itemPlayedThisTurn: true,
    movedFromBenchThisTurn: true,
    toolAttached: true,
    stadiumInPlay: true,
  };
  return card.attacks.reduce((m, atk) => Math.max(m, compileAttack(atk).estimate(ctx).total), 0);
}

export type SubScoreKey = 'consistency' | 'speed' | 'energy' | 'resilience' | 'output';

export interface SubScore {
  key: SubScoreKey;
  label: string;
  value: number; // 0..100
  detail: string;
}

export interface DeckScore {
  composite: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  /** 0..1 — how much the model trusts its own inputs for this deck. */
  confidence: number;
  subs: SubScore[];
  notes: string[];
}

export const DEFAULT_WEIGHTS: Record<SubScoreKey, number> = {
  consistency: 0.32,
  speed: 0.22,
  energy: 0.14,
  resilience: 0.16,
  output: 0.16,
};

const clamp = (x: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, x));
const pct = (x: number) => `${Math.round(x * 100)} %`;

const SPEED_LABEL: Record<SpeedMode, string> = {
  'stronger-attacker': 'attaquant fort au poste actif',
  'full-bench': 'attaquant évolué + banc complet évolué',
};

function outsToScore(outs: number): number {
  const table: Record<number, number> = { 0: 0, 1: 22, 2: 48, 3: 68, 4: 82, 5: 92 };
  return outs >= 6 ? 100 : table[outs] ?? 0;
}

function gradeFor(c: number): DeckScore['grade'] {
  if (c >= 85) return 'S';
  if (c >= 72) return 'A';
  if (c >= 58) return 'B';
  if (c >= 44) return 'C';
  return 'D';
}

export function scoreDeck(
  deck: Deck,
  plan: GamePlan,
  analytic: AnalyticResult,
  mc: MonteCarloResult,
  weights: Record<SubScoreKey, number> = DEFAULT_WEIGHTS,
): DeckScore {
  const notes: string[] = [];
  const attacker = pickMainAttacker(deck);
  const mode = mc.speedMode;
  const speedProfile = mc.speed[mode];
  const brick = mc.brick[mode];
  const neverRate = speedProfile.neverRate;

  // --- consistency -----------------------------------------------------
  const simStepMean =
    mc.steps.length > 0 ? mc.steps.reduce((s, x) => s + x.metByTarget, 0) / mc.steps.length : undefined;
  const consistency = clamp(
    simStepMean === undefined
      ? analytic.consistencyScore
      : 0.5 * analytic.consistencyScore + 0.5 * simStepMean * 100,
  );

  // --- speed ---------------------------------------------------------
  // Blend the bench-completion-smoothed progress (rewards early partial setup)
  // with the classic "mean goal turn" decay. `smoothedProgress` already folds in
  // the never-reached games (their curve sits low), so no extra (1 - never) here.
  const m = speedProfile.meanTurn;
  const turnScore = Math.exp(-0.45 * Math.max(0, m - 2)) * (1 - neverRate);
  const speed = clamp(100 * (0.6 * speedProfile.smoothedProgress + 0.4 * turnScore));

  // --- energy ------------------------------------------------------
  const cheap = attacker ? cheapestDamagingAttack(attacker)?.cost.length ?? 3 : 3;
  const hasAccel = accelSources(deck).length > 0;
  const energy = clamp(
    100 - 16 * Math.max(0, cheap - 2) + (hasAccel ? 10 : 0) - 6 * mc.meanWastedEnergy,
  );

  // --- resilience --------------------------------------------------
  const singlePointSteps = plan.steps.filter((s) => s.need === 1);
  const redundancyScores = singlePointSteps.map((s) =>
    outsToScore(s.anyOf.reduce((n, id) => n + (deck.entries.find((e) => e.card.id === id)?.count ?? 0), 0)),
  );
  const redundancy =
    redundancyScores.length > 0
      ? redundancyScores.reduce((a, b) => a + b, 0) / redundancyScores.length
      : 55;
  const hasRecovery = recoverySources(deck).length > 0;
  const attackerKO = attacker ? koPoints(attacker) : 1;
  const giveaway = deck.entries.reduce((n, e) => n + (koPoints(e.card) - 1) * e.count, 0);
  const resilience = clamp(
    redundancy +
      (hasRecovery ? 8 : 0) -
      14 * brick.rate -
      7 * (attackerKO - 1) -
      1.5 * Math.max(0, giveaway - 3),
  );

  // --- output (sustained damage) ----------------------------------
  // Mean per-turn damage the deck actually projects (Active + Bench spread, coin
  // EV, board scaling) across the window [first full evo … full evolved bench].
  const dpt = mc.meanDamageOutput;
  const output = clamp(100 * Math.min(1, dpt / 150));
  // Clock to 3 points, using the realistic DPT instead of a single big number.
  const typicalHP = 120;
  const hitsPerKO = Math.max(1, Math.ceil(typicalHP / Math.max(dpt, 1)));
  const clock = speedProfile.meanTurn + 3 * hitsPerKO;
  const peak = peakAttackDamage(attacker);

  // --- confidence & notes -------------------------------------------
  let confidence = 1;
  if (!attacker) {
    confidence -= 0.3;
    notes.push('Aucun attaquant clair identifié — plan de jeu et scores très approximatifs.');
  }
  const unmodeledPenalty = Math.min(0.5, mc.meanUnmodeled / 6);
  if (unmodeledPenalty > 0.05) {
    confidence -= unmodeledPenalty;
    notes.push(
      `~${mc.meanUnmodeled.toFixed(1)} carte(s) Trainer par partie non modélisées par le moteur — impact réel non capturé.`,
    );
  }
  if (mc.iterations < 5000) confidence -= 0.1;
  if (deckLeansOnUnmodeledAccel(deck, plan.mainAttackerId)) {
    confidence -= 0.25;
    notes.push(
      'Le deck repose sur de l’accélération d’énergie (attaque/talent) — le moteur ne l’approxime que grossièrement. Vitesse et brick sont à prendre avec prudence.',
    );
  }
  if (mc.damageUsesOpponentAssumptions) {
    confidence -= 0.1;
    notes.push(
      'Des attaques scalent sur le plateau adverse (Pokémon ex, énergie, banc, dégâts) — la sortie de dégâts est estimée avec des hypothèses fixes sur l’adversaire.',
    );
  }
  confidence = Math.max(0.1, Math.min(1, confidence));

  if (attackerKO === 3) {
    notes.push(
      'L’attaquant principal est un Pokémon-ex Méga : un seul KO encaissé donne 3 points = partie perdue d’un coup.',
    );
  } else if (attackerKO === 2) {
    notes.push('L’attaquant principal est un Pokémon-ex : chaque KO encaissé donne 2 points à l’adversaire.');
  }
  if (giveaway >= 5) {
    notes.push(
      `Le deck concède ${giveaway} points « bonus » si tous ses ex/Méga-ex sont mis KO une fois (course aux points défavorable).`,
    );
  }
  if (clock > 18) {
    notes.push(
      `Horloge estimée à ${clock.toFixed(0)} tours pour 3 points (${dpt.toFixed(0)} dégâts/tour) — risque de match nul (limite de 30 tours).`,
    );
  }
  if (neverRate > 0.05) {
    notes.push(
      `${pct(neverRate)} des parties : l’objectif « ${SPEED_LABEL[mode]} » n’est jamais atteint en ${mc.iterations} tirages.`,
    );
  }
  if (brick.rate > 0.05) {
    notes.push(
      `${pct(brick.rate)} des parties brickent (tour mort avant l’objectif), en moyenne au tour ${brick.meanTurn.toFixed(1)}.`,
    );
  }

  const subs: SubScore[] = [
    {
      key: 'consistency',
      label: 'Consistance',
      value: consistency,
      detail:
        `Analytique (hypergéométrique) : ${analytic.consistencyScore.toFixed(0)}/100. ` +
        (simStepMean !== undefined
          ? `Simulation : ${pct(simStepMean)} des étapes du plan atteintes à temps en moyenne.`
          : 'Pas d’étapes de plan simulables.'),
    },
    {
      key: 'speed',
      label: `Vitesse — ${mode === 'full-bench' ? 'banc complet' : 'attaquant fort'}`,
      value: speed,
      detail:
        `Objectif « ${SPEED_LABEL[mode]} » atteint au tour ${m.toFixed(2)} en moyenne ` +
        `(médiane ${speedProfile.medianTurn}), jamais dans ${pct(neverRate)} des parties. ` +
        `Progression lissée par complétion du banc : ${pct(speedProfile.smoothedProgress)}.`,
    },
    {
      key: 'energy',
      label: 'Énergie',
      value: energy,
      detail:
        `Attaque la moins chère : ${cheap} énergie(s). ` +
        `${hasAccel ? 'Accélération d’énergie détectée. ' : 'Pas d’accélération d’énergie. '}` +
        `Énergie gaspillée : ${mc.meanWastedEnergy.toFixed(2)}/partie.`,
    },
    {
      key: 'resilience',
      label: 'Résilience',
      value: resilience,
      detail:
        `Redondance moyenne des pièces à copie unique : ${redundancy.toFixed(0)}/100. ` +
        `${hasRecovery ? 'Récupération depuis la défausse présente. ' : 'Pas de récupération. '}` +
        `Taux de brick : ${pct(brick.rate)}${brick.rate > 0 ? ` (tour ${brick.meanTurn.toFixed(1)})` : ''}.`,
    },
    {
      key: 'output',
      label: 'Sortie de dégâts',
      value: output,
      detail:
        `${dpt.toFixed(0)} dégâts/tour en moyenne (Active + banc, EV des pièces), ` +
        `sur ~${mc.meanDamageWindow.toFixed(1)} tours entre le 1ᵉʳ Pokémon évolué et le banc complet évolué. ` +
        `Attaque la plus forte : ${attacker ? maxDamage(attacker) : 0} dégâts imprimés` +
        (peak > (attacker ? maxDamage(attacker) : 0)
          ? `, jusqu'à ~${peak.toFixed(0)} plateau développé (banc plein, énergie, etc.)`
          : '') +
        `. Horloge 3 points : ${clock.toFixed(1)} tours.`,
    },
  ];

  const wSum = subs.reduce((s, x) => s + weights[x.key], 0) || 1;
  const composite = subs.reduce((s, x) => s + x.value * weights[x.key], 0) / wSum;

  return {
    composite,
    grade: gradeFor(composite),
    confidence,
    subs,
    notes,
  };
}
