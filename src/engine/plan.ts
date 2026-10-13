import type { Card } from '../model/card';
import { cheapestAttack, isBasic, maxDamage } from '../model/card';
import type { Deck } from '../model/deck';
import EVOLUTIONS from '../data/evolutions.json';

const EVO = EVOLUTIONS as Record<string, { evolveFrom: string | null; stage: string }>;

/**
 * Evolution chain of `card` from its Basic up to `card`, using a static map built
 * from the full card database — so a line is still recognised when its Stage 1 is
 * absent from the deck (e.g. Rare Candy lists).
 */
export function evolutionChain(card: Card): string[] {
  const chain = [card.baseName];
  let cur = card.baseName;
  for (let i = 0; i < 3; i++) {
    const from = EVO[cur]?.evolveFrom ?? (cur === card.baseName ? card.evolveFrom : undefined);
    if (!from) break;
    chain.unshift(from);
    cur = from;
  }
  return chain;
}

/**
 * A game plan is the sequence of things a deck needs to have assembled to be
 * "doing its thing". Each step is satisfied when the player holds/plays at least
 * `need` copies among `anyOf` (interchangeable outs) by turn `byTurn`.
 */
export interface PlanStep {
  id: string;
  label: string;
  /** Card ids that each satisfy this step (treated as interchangeable). */
  anyOf: string[];
  need: number;
  byTurn: number;
  weight: number;
  kind: 'starter' | 'line' | 'engine' | 'attacker';
}

export interface GamePlan {
  steps: PlanStep[];
  /** Card id of the Pokémon the plan is built around. */
  mainAttackerId?: string;
}

export interface EvoLine {
  basic: Card;
  stage1?: Card;
  stage2?: Card;
}

const DRAW_RX =
  /draw \d|draw a card|look at the top|put .*(?:into|in) your hand|search your deck|reveal .* put it into your hand/i;
const ACCEL_RX =
  /take (?:a|an|\d) .*energy .*from your energy zone|attach .* energy .* from your energy zone .* to/i;
const RECOVERY_RX = /from your discard pile .* (?:hand|deck)|shuffle .* (?:from your discard pile) .* into your deck/i;

/** Distinct cards in the deck (one representative per id). */
export function deckCards(deck: Deck): Card[] {
  return deck.entries.map((e) => e.card);
}

export function copiesById(deck: Deck): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of deck.entries) m.set(e.card.id, e.count);
  return m;
}

/** Build evolution lines by matching evolveFrom against baseName. */
export function evolutionLines(deck: Deck): EvoLine[] {
  const cards = deckCards(deck);
  const basics = cards.filter(isBasic);
  const byEvolveFrom = new Map<string, Card[]>();
  for (const c of cards) {
    if (c.evolveFrom) {
      const list = byEvolveFrom.get(c.evolveFrom) ?? [];
      list.push(c);
      byEvolveFrom.set(c.evolveFrom, list);
    }
  }
  return basics.map((basic) => {
    const stage1 = (byEvolveFrom.get(basic.baseName) ?? []).find((c) => c.stage === 'Stage1');
    const stage2 = stage1
      ? (byEvolveFrom.get(stage1.baseName) ?? []).find((c) => c.stage === 'Stage2')
      : undefined;
    return { basic, stage1, stage2 };
  });
}

/**
 * Score a Pokémon as a potential main attacker: raw damage first, then a big
 * bonus for being the top of an evolution line actually built in the deck
 * (a Stage 2 you assembled a line for is almost always the wincon), HP as
 * tie-break, minus a small cost penalty.
 */
function attackerScore(c: Card, topOfLineIds: Set<string>): number {
  const dmg = maxDamage(c);
  const cheapCost = cheapestAttack(c)?.cost.length ?? 5;
  return dmg * 1000 + (topOfLineIds.has(c.id) ? 60000 : 0) + (c.hp ?? 0) - cheapCost * 20;
}

function topOfLineIds(deck: Deck): Set<string> {
  const ids = new Set<string>();
  for (const l of evolutionLines(deck)) {
    if (l.stage2) ids.add(l.stage2.id);
    else if (l.stage1) ids.add(l.stage1.id);
  }
  return ids;
}

export function pickMainAttacker(deck: Deck): Card | undefined {
  const pokemon = deckCards(deck).filter(
    (c) => c.category === 'Pokemon' && (c.attacks ?? []).some((a) => a.damage > 0),
  );
  if (pokemon.length === 0) return undefined;
  const tops = topOfLineIds(deck);
  return [...pokemon].sort((a, b) => attackerScore(b, tops) - attackerScore(a, tops))[0];
}

export function lineFor(deck: Deck, attacker: Card): EvoLine | undefined {
  const lines = evolutionLines(deck);
  return lines.find(
    (l) => l.basic.id === attacker.id || l.stage1?.id === attacker.id || l.stage2?.id === attacker.id,
  );
}

export function engineTrainers(deck: Deck): Card[] {
  return deckCards(deck).filter(
    (c) => c.category === 'Trainer' && c.trainerType !== 'Tool' && DRAW_RX.test(c.text ?? ''),
  );
}

export function accelSources(deck: Deck): Card[] {
  return deckCards(deck).filter(
    (c) => ACCEL_RX.test(c.text ?? '') || (c.abilities ?? []).some((a) => ACCEL_RX.test(a.text)),
  );
}

export function recoverySources(deck: Deck): Card[] {
  return deckCards(deck).filter((c) => RECOVERY_RX.test(c.text ?? ''));
}

/** Cards that let you fetch Basics / Pokémon from the deck (Poké Ball, Communication…). */
export function tutors(deck: Deck): Card[] {
  return deckCards(deck).filter(
    (c) =>
      c.category === 'Trainer' &&
      /basic pokémon|pokémon .* from your deck|from your deck .* into your hand/i.test(c.text ?? ''),
  );
}

export function autoGamePlan(deck: Deck): GamePlan {
  const copies = copiesById(deck);
  const attacker = pickMainAttacker(deck);
  const steps: PlanStep[] = [];

  if (!attacker) {
    return { steps };
  }

  const line = lineFor(deck, attacker);
  const engine = engineTrainers(deck);
  const chain = evolutionChain(attacker);

  // Starter: the Basic that leads to (or is) the attacker — from the deck-derived
  // line, else matched by name via the static evolution chain (Rare Candy lists).
  const starter =
    line?.basic ??
    (isBasic(attacker) ? attacker : undefined) ??
    deckCards(deck).find((c) => isBasic(c) && c.baseName === chain[0]);
  if (starter) {
    steps.push({
      id: 'starter',
      label: `Poser ${starter.name} au tour 1`,
      anyOf: [starter.id],
      need: 1,
      byTurn: 1,
      weight: 3,
      kind: 'starter',
    });
  }

  if (line?.stage1 && line.stage1.id !== starter?.id) {
    steps.push({
      id: 'stage1',
      label: `${line.stage1.name} en jeu au tour 2`,
      anyOf: [line.stage1.id],
      need: 1,
      byTurn: 2,
      weight: 2,
      kind: 'line',
    });
  }
  if (line?.stage2) {
    steps.push({
      id: 'stage2',
      label: `${line.stage2.name} en jeu au tour 3`,
      anyOf: [line.stage2.id],
      need: 1,
      byTurn: 3,
      weight: 2.5,
      kind: 'line',
    });
  }

  // A Stage 2 attacker whose Stage 1 isn't run (Rare Candy line): step on the attacker card.
  if (!line?.stage2 && attacker.stage === 'Stage2') {
    steps.push({
      id: 'stage2',
      label: `${attacker.name} en jeu au tour 3`,
      anyOf: [attacker.id],
      need: 1,
      byTurn: 3,
      weight: 2.5,
      kind: 'line',
    });
  }

  // The attacker card itself (covers Basic / Stage 1 attackers with no line step above).
  if (!line?.stage1 && !line?.stage2 && attacker.stage !== 'Stage2') {
    const cheap = cheapestAttack(attacker);
    const byTurn = Math.max(1, (cheap?.cost.length ?? 2)) + 1;
    steps.push({
      id: 'attacker',
      label: `${attacker.name} chargé et prêt à attaquer (tour ${byTurn})`,
      anyOf: [attacker.id],
      need: 1,
      byTurn,
      weight: 2,
      kind: 'attacker',
    });
  }

  if (engine.length > 0) {
    steps.push({
      id: 'engine',
      label: `Accès à une carte pioche/recherche au tour 2`,
      anyOf: engine.map((c) => c.id),
      need: 1,
      byTurn: 2,
      weight: 2,
      kind: 'engine',
    });
  }

  // Keep only steps whose outs actually exist in the deck.
  const filtered = steps.filter((s) => s.anyOf.some((id) => (copies.get(id) ?? 0) > 0));
  return { steps: filtered, mainAttackerId: attacker.id };
}
