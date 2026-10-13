import type { Attack, Card, EnergyType } from '../../model/card';

/**
 * Expected-damage model for attacks.
 *
 * The goldfish has no opponent, so "how much does this deck actually hit for"
 * can't be observed — it is *estimated* from the printed number plus every
 * conditional / coin-flip / scaling clause we can recognise in the attack text.
 * Clauses that depend on the opponent's board (ex status, energy, damage, bench
 * size) are resolved against fixed neutral assumptions (`OPP` below) and flip the
 * `conditional` flag so the score can lower its confidence.
 *
 * Everything is an **expected value**: a coin that adds 40 on heads contributes
 * 20; "does nothing on tails" halves the whole attack; "for each heads of 3
 * coins" contributes 1.5 × per-head.
 */

// Neutral opponent board, used to resolve "…your opponent's…" clauses.
const OPP = {
  benchCount: 3,
  activeEnergy: 2,
  activeRetreatCost: 1,
  activeIsExProb: 0.45,
  activeDamagedProb: 0.35,
  benchedDamagedFraction: 0.4,
  /** Assumed ~1 Energy per benched Pokémon on top of the Active's. */
  get allPokemonEnergy() {
    return this.activeEnergy + this.benchCount;
  },
};

const BRACKET_TO_TYPE: Record<string, EnergyType> = {
  G: 'Grass', R: 'Fire', W: 'Water', L: 'Lightning', P: 'Psychic',
  F: 'Fighting', D: 'Darkness', M: 'Metal', N: 'Dragon', C: 'Colorless',
};

export interface DamageContext {
  /** Your benched Pokémon count (0..3). */
  benchCount: number;
  /** Your benched Pokémon that are Stage 1 / Stage 2. */
  benchEvolvedCount: number;
  /** Your benched Pokémon by their primary type. */
  benchByType: Partial<Record<EnergyType, number>>;
  /** Total Energy attached to the attacker. */
  energyOnAttacker: number;
  /** Energy attached beyond the printed cost of the attack being used. */
  extraEnergy: number;
  /** The attacker's primary type (for "[X] Energy attached to this Pokémon"). */
  attackerType?: EnergyType;
  /** baseNames sitting in the discard pile. */
  discardNames: Set<string>;
  /** Supporter cards sitting in the discard pile. */
  discardSupporterCount: number;
  /** Item cards sitting in the discard pile. */
  discardItemCount: number;
  /** Pokémon cards sitting in the discard pile. */
  discardPokemonCount: number;
  /** Pokémon cards in the discard pile, by primary type. */
  discardPokemonByType: Partial<Record<EnergyType, number>>;
  /** Your own Pokémon in play (Active + Bench), including this attacker. */
  ownPokemonInPlay: number;
  /** Cards currently in hand. */
  handSize: number;
  /** A Supporter was played this turn. */
  supporterPlayedThisTurn: boolean;
  /** An Item was played this turn. */
  itemPlayedThisTurn: boolean;
  /** The attacker moved Bench → Active this turn. */
  movedFromBenchThisTurn: boolean;
  /** A Pokémon Tool could be attached to the attacker. */
  toolAttached: boolean;
  /** A Stadium could be in play (deck runs one). */
  stadiumInPlay: boolean;
}

export interface DamageEstimate {
  /** Expected damage to the opponent's Active Pokémon. */
  toActive: number;
  /** Expected total damage spread onto the opponent's Bench. */
  toBench: number;
  /** Expected recoil / self-damage to the attacker. */
  selfDamage: number;
  /** Offensive output = toActive + toBench. */
  total: number;
  /** True when the estimate leaned on an opponent-board assumption. */
  conditional: boolean;
  /** Human-readable list of the clauses that fired. */
  notes: string[];
}

interface Acc {
  activeBonus: number;
  benchTotal: number;
  self: number;
  mult: number;
  conditional: boolean;
  notes: string[];
}

type Clause = {
  rx: RegExp;
  apply: (m: RegExpMatchArray, ctx: DamageContext, base: number, acc: Acc) => void;
};

const num = (s: string | undefined, d = 0) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : d;
};

// Order matters: more specific patterns first.
const CLAUSES: Clause[] = [
  // --- coin flips -------------------------------------------------------
  {
    // "Flip N coins. This attack does D (more) damage for each heads."
    rx: /flip (\d+) coins?\.\s*this attack does (\d+) (more )?damage for each heads/i,
    apply: (m, _c, _b, a) => {
      const add = num(m[1]) * 0.5 * num(m[2]);
      a.activeBonus += add;
      a.notes.push(`${m[1]} pièces → +${add.toFixed(0)} (EV)`);
    },
  },
  {
    // "Flip a coin until you get tails. This attack does D (more) damage for each heads."
    // EV of heads before first tails = 1.
    rx: /flip a coin until you get tails\.\s*this attack does (\d+) (?:more )?damage for each heads/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]);
      a.notes.push(`pile jusqu'à face → +${m[1]} (EV)`);
    },
  },
  {
    // "Flip a coin. If heads, this attack does D more damage."
    rx: /flip a coin\.\s*if heads,? this attack does (\d+) more damage/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * 0.5;
      a.notes.push(`pièce heads → +${(num(m[1]) * 0.5).toFixed(0)} (EV)`);
    },
  },
  {
    // "Flip a coin. If tails, this attack does nothing."
    rx: /flip a coin\.\s*if tails,? this attack does nothing/i,
    apply: (_m, _c, _b, a) => {
      a.mult *= 0.5;
      a.notes.push('rien sur tails → ×0,5');
    },
  },
  {
    // "Flip a coin. If tails, this Pokémon also does D damage to itself."
    rx: /flip a coin\.\s*if tails,? this pok[eé]mon also does (\d+) damage to itself/i,
    apply: (m, _c, _b, a) => {
      a.self += num(m[1]) * 0.5;
    },
  },
  {
    // "Flip 2 coins. If both heads, …" — treat as +bonus × 0.25 when a number follows.
    rx: /flip 2 coins\.\s*if both(?: of them)? are heads,? this attack does (\d+) more damage/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * 0.25;
    },
  },

  // --- your board scaling --------------------------------------------
  {
    // Altaria-style: "…does D more damage for each of your Benched Pokémon."
    rx: /(\d+) more damage for each of your benched pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.benchCount;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/banc (${c.benchCount}) → +${add}`);
    },
  },
  {
    // Audino/Cinccino-style: "…does D damage for each of your Benched Pokémon."
    // (no "more" — the printed number is the per-Pokémon amount, not a base to add to.)
    rx: /^this attack does (\d+) damage for each of your benched pok[eé]mon\.?$/i,
    apply: (m, c, base, a) => {
      const desired = num(m[1]) * c.benchCount;
      a.activeBonus += desired - base;
      a.notes.push(`${m[1]}×banc (${c.benchCount}) → ${desired}`);
    },
  },
  {
    // "…does D more damage for each Benched Pokémon (both yours and your opponent's)."
    rx: /(\d+) more damage for each benched pok[eé]mon \(both yours and your opponent's\)/i,
    apply: (m, c, _b, a) => {
      const total = c.benchCount + OPP.benchCount;
      a.activeBonus += num(m[1]) * total;
      a.conditional = true;
      a.notes.push(`+${m[1]}/banc total (${total})`);
    },
  },
  {
    // Suicune ex-style: "…does D damage for each Benched Pokémon (both yours and your
    // opponent's)." (no "more" — the printed number is the per-Pokémon amount.)
    rx: /^this attack does (\d+) damage for each benched pok[eé]mon \(both yours and your opponent's\)\.?$/i,
    apply: (m, c, base, a) => {
      const total = c.benchCount + OPP.benchCount;
      a.activeBonus += num(m[1]) * total - base;
      a.conditional = true;
      a.notes.push(`${m[1]}×banc total (${total})`);
    },
  },
  {
    // "…does D more damage for each [X] Energy attached to all of your Pokémon."
    // We don't track a full per-Pokémon energy ledger, so approximate the board total as
    // the attacker's own Energy plus ~1 per Benched Pokémon.
    rx: /(\d+) more damage for each \[([A-Z])\] energy attached to all of your pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      const boardEnergy = c.energyOnAttacker + c.benchCount;
      a.activeBonus += num(m[1]) * boardEnergy;
      a.notes.push(`+${m[1]}/énergie ${BRACKET_TO_TYPE[m[2]]} sur le plateau (~${boardEnergy}, approx.)`);
    },
  },
  {
    // "…does D more damage for each card in your hand."
    rx: /(\d+) more damage for each card in your hand/i,
    apply: (m, c, _b, a) => {
      a.activeBonus += num(m[1]) * c.handSize;
      a.notes.push(`+${m[1]}/carte en main (${c.handSize})`);
    },
  },
  {
    // "…does D damage for each card in your hand." (no "more")
    rx: /^this attack does (\d+) damage for each card in your hand\.?$/i,
    apply: (m, c, base, a) => {
      a.activeBonus += num(m[1]) * c.handSize - base;
      a.notes.push(`${m[1]}×main (${c.handSize})`);
    },
  },
  {
    // Dedenne ex / Emolga-style: "…does D damage for each Pokémon Tool attached to all of your
    // Pokémon." We only track the attacker's own Tool, so this undercounts a multi-Tool board.
    rx: /^this attack does (\d+) damage for each pok[eé]mon tool attached to all of your pok[eé]mon\.?$/i,
    apply: (m, c, base, a) => {
      const count = c.toolAttached ? 1 : 0;
      const desired = num(m[1]) * count;
      a.activeBonus += desired - base;
      a.conditional = true;
      a.notes.push(`${m[1]}×outils (≥${count}, sous-estimé)`);
    },
  },
  {
    // "Flip a coin for each Pokémon you have in play. This attack does D (more) damage for each heads."
    rx: /flip a coin for each pok[eé]mon you have in play\.\s*this attack does (\d+) (more )?damage for each heads/i,
    apply: (m, c, base, a) => {
      const count = c.ownPokemonInPlay;
      const perHead = num(m[1]) * count * 0.5;
      a.activeBonus += m[2] ? perHead : perHead - base;
      a.notes.push(`pile/Pokémon en jeu (${count}) → ${perHead.toFixed(0)} (EV)`);
    },
  },
  {
    // "Flip a coin for each [X] Energy attached to this Pokémon. This attack does D (more) damage
    // for each heads."
    rx: /flip a coin for each \[?[A-Z]?\]? ?energy attached to this pok[eé]mon\.\s*this attack does (\d+) (more )?damage for each heads/i,
    apply: (m, c, base, a) => {
      const perHead = num(m[1]) * c.energyOnAttacker * 0.5;
      a.activeBonus += m[2] ? perHead : perHead - base;
      a.notes.push(`pile/énergie attachée (${c.energyOnAttacker}) → ${perHead.toFixed(0)} (EV)`);
    },
  },
  {
    // Camerupt-style: "Flip N coins. For each heads, discard [X] Energy from this Pokémon. This
    // attack does D more damage for each [X] Energy you discarded in this way."
    rx: /flip (\d+) coins?\.\s*for each heads,\s*discard[^.]*energy from this pok[eé]mon\.\s*this attack does (\d+) more damage for each[^.]*energy you discarded/i,
    apply: (m, _c, _b, a) => {
      const add = num(m[1]) * 0.5 * num(m[2]);
      a.activeBonus += add;
      a.notes.push(`${m[1]} pièces → défausse+dégâts (EV) +${add.toFixed(0)}`);
    },
  },
  {
    // "…does D more damage for each Evolution Pokémon on your Bench."
    rx: /(\d+) more damage for each evolution pok[eé]mon on your bench/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.benchEvolvedCount;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/évolution au banc (${c.benchEvolvedCount}) → +${add}`);
    },
  },
  {
    // "…does D damage for each of your Benched [X] Pokémon."
    rx: /(\d+) (?:more )?damage for each of your benched \[([A-Z])\] pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      const t = BRACKET_TO_TYPE[m[2]];
      const add = num(m[1]) * (c.benchByType[t] ?? 0);
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/banc ${t} (${c.benchByType[t] ?? 0}) → +${add}`);
    },
  },
  {
    // "…does D more damage for each [X] Energy attached to this Pokémon."
    rx: /(\d+) more damage for each \[([A-Z])\] energy attached to this pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.energyOnAttacker;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/énergie attachée (${c.energyOnAttacker}) → +${add}`);
    },
  },
  {
    // "…does D more damage for each Energy attached to this Pokémon."
    rx: /(\d+) more damage for each energy attached to this pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.energyOnAttacker;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/énergie attachée (${c.energyOnAttacker}) → +${add}`);
    },
  },
  {
    // "…does D damage for each Energy attached to this Pokémon." (base 0)
    rx: /does (\d+) damage for each energy attached to this pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      a.activeBonus += num(m[1]) * c.energyOnAttacker;
    },
  },
  {
    // "If this Pokémon has at least N extra [X] Energy attached, this attack does D more damage."
    rx: /if this pok[eé]mon has at least (\d+) extra \[([A-Z])\] energy attached, this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      const frac = Math.min(1, c.extraEnergy / Math.max(1, num(m[1])));
      a.activeBonus += num(m[3]) * frac;
      if (frac > 0) a.notes.push(`énergie surchargée → +${(num(m[3]) * frac).toFixed(0)}`);
    },
  },
  {
    // "If you played a Supporter card from your hand during this turn, …does D more damage."
    rx: /if you (?:played a supporter|used a supporter card)[^.]*\bthis attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      const p = c.supporterPlayedThisTurn ? 1 : 0.55;
      a.activeBonus += num(m[1]) * p;
    },
  },
  {
    // "If you played an Item card from your hand during this turn, …does D more damage."
    rx: /if you played (?:an item|a pok[eé]mon tool)[^.]*this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      const p = c.itemPlayedThisTurn ? 1 : 0.6;
      a.activeBonus += num(m[1]) * p;
    },
  },
  {
    // "If this Pokémon moved from your Bench to the Active Spot this turn, …does D more damage."
    rx: /if this pok[eé]mon moved from your bench to the active spot this turn, this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      if (c.movedFromBenchThisTurn) {
        a.activeBonus += num(m[1]);
        a.notes.push(`entrée depuis le banc → +${m[1]}`);
      }
    },
  },
  {
    // "If <Name> is in your discard pile, this attack does D more damage."
    rx: /if ([\w'.\- ]+?) is in your discard pile, this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      const name = m[1].trim();
      if (c.discardNames.has(name)) {
        a.activeBonus += num(m[2]);
        a.notes.push(`${name} à la défausse → +${m[2]}`);
      } else {
        a.activeBonus += num(m[2]) * 0.3;
      }
    },
  },
  {
    // "…does D more damage for each Supporter card in your discard pile."
    rx: /(\d+) more damage for each supporter card in your discard pile/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.discardSupporterCount;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/Supporter défaussé (${c.discardSupporterCount}) → +${add}`);
    },
  },
  {
    // "…does D more damage for each Item card in your discard pile."
    rx: /(\d+) more damage for each item card in your discard pile/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.discardItemCount;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/Item défaussé (${c.discardItemCount}) → +${add}`);
    },
  },
  {
    // "…does D more damage for each [X] Pokémon in your discard pile."
    rx: /(\d+) more damage for each \[([A-Z])\] pok[eé]mon in your discard pile/i,
    apply: (m, c, _b, a) => {
      const t = BRACKET_TO_TYPE[m[2]];
      const add = num(m[1]) * (c.discardPokemonByType[t] ?? 0);
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/${t} défaussé (${c.discardPokemonByType[t] ?? 0}) → +${add}`);
    },
  },
  {
    // "…does D more damage for each Pokémon in your discard pile."
    rx: /(\d+) more damage for each pok[eé]mon in your discard pile/i,
    apply: (m, c, _b, a) => {
      const add = num(m[1]) * c.discardPokemonCount;
      a.activeBonus += add;
      a.notes.push(`+${m[1]}/Pokémon défaussé (${c.discardPokemonCount}) → +${add}`);
    },
  },
  {
    // "…does D damage for each Energy attached to your opponent's Active Pokémon." (no "more" —
    // the printed number is the whole attack, not a base to add to.)
    rx: /^this attack does (\d+) damage for each energy attached to your opponent's active pok[eé]mon\.?$/i,
    apply: (m, _c, base, a) => {
      const desired = num(m[1]) * OPP.activeEnergy;
      a.activeBonus += desired - base;
      a.conditional = true;
      a.notes.push(`~${desired.toFixed(0)} (énergie active adverse ~${OPP.activeEnergy})`);
    },
  },
  {
    // "…does D more damage for each Energy attached to all of your opponent's Pokémon."
    rx: /(\d+) more damage for each energy attached to all of your opponent's pok[eé]mon/i,
    apply: (m, _c, _b, a) => {
      const add = num(m[1]) * OPP.allPokemonEnergy;
      a.activeBonus += add;
      a.conditional = true;
      a.notes.push(`+${m[1]}/énergie adverse totale (~${OPP.allPokemonEnergy})`);
    },
  },
  {
    // "…does D damage for each Energy attached to all of your opponent's Pokémon." (no "more")
    rx: /^this attack does (\d+) damage for each energy attached to all of your opponent's pok[eé]mon\.?$/i,
    apply: (m, _c, base, a) => {
      const desired = num(m[1]) * OPP.allPokemonEnergy;
      a.activeBonus += desired - base;
      a.conditional = true;
      a.notes.push(`~${desired.toFixed(0)} (énergie adverse totale ~${OPP.allPokemonEnergy})`);
    },
  },
  {
    // "If this Pokémon has a Pokémon Tool attached, this attack does D more damage."
    rx: /if this pok[eé]mon has a pok[eé]mon tool attached, this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      if (c.toolAttached) a.activeBonus += num(m[1]);
    },
  },
  {
    // "If a Stadium is in play, this attack does D more damage."
    rx: /if a stadium is in play, this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      if (c.stadiumInPlay) a.activeBonus += num(m[1]);
    },
  },
  {
    // "If this Pokémon has damage on it, this attack does D more damage." (rare early)
    rx: /if this pok[eé]mon has damage on it, this attack does (\d+) more damage/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * 0.25;
    },
  },
  {
    // "Discard all [X] and [Y] Energy from this Pokémon, and this attack does D damage for each Energy you discarded"
    rx: /discard all[^.]*energy from this pok[eé]mon,? and this attack does (\d+) damage for each energy you discarded/i,
    apply: (m, c, _b, a) => {
      a.activeBonus += num(m[1]) * Math.max(c.energyOnAttacker, c.attackerType ? 2 : 2);
    },
  },
  {
    // Vespiquen-style: "You may discard 1 of your Benched … Pokémon. If you do, …does D more damage."
    rx: /you may discard \d+ of your benched[^.]*\.\s*if you do, this attack does (\d+) more damage/i,
    apply: (m, c, _b, a) => {
      if (c.benchCount > 1) a.activeBonus += num(m[1]);
    },
  },

  // --- opponent-board scaling (conditional) ------------------------
  {
    // "…does D more damage for each of your opponent's Benched Pokémon."
    rx: /(\d+) more damage for each of your opponent's benched pok[eé]mon/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * OPP.benchCount;
      a.conditional = true;
      a.notes.push(`+${m[1]}/banc adverse (~${OPP.benchCount})`);
    },
  },
  {
    // "…does D more damage for each Energy attached to your opponent's Active Pokémon."
    rx: /(\d+) more damage for each energy attached to your opponent's active pok[eé]mon/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * OPP.activeEnergy;
      a.conditional = true;
    },
  },
  {
    // "…does D more damage for each Energy in your opponent's Active Pokémon's Retreat Cost."
    rx: /(\d+) more damage for each energy in your opponent's active pok[eé]mon's retreat cost/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * OPP.activeRetreatCost;
      a.conditional = true;
    },
  },
  {
    // "If your opponent's Active Pokémon is a Pokémon ex, this attack does D more damage."
    rx: /if your opponent's active pok[eé]mon is a pok[eé]mon ex, this attack does (\d+) more damage/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * OPP.activeIsExProb;
      a.conditional = true;
    },
  },
  {
    // "If your opponent's Active Pokémon has damage on it, this attack does D more damage."
    rx: /if your opponent's active pok[eé]mon (?:has damage on it|is [\w ]*damaged), this attack does (\d+) more damage/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * OPP.activeDamagedProb;
      a.conditional = true;
    },
  },
  {
    // "If your opponent's Active Pokémon is Poisoned/Burned/Asleep…, this attack does D more damage."
    rx: /if your opponent's active pok[eé]mon is (?:poisoned|burned|asleep|paralyzed|confused)[^.]*this attack does (\d+) more damage/i,
    apply: (m, _c, _b, a) => {
      a.activeBonus += num(m[1]) * 0.3;
      a.conditional = true;
    },
  },

  // --- bench spread ------------------------------------------------
  {
    // "This attack also does D damage to each of your opponent's Benched Pokémon."
    rx: /also does (\d+) damage to each of your opponent's benched pok[eé]mon(?! that has damage)/i,
    apply: (m, _c, _b, a) => {
      a.benchTotal += num(m[1]) * OPP.benchCount;
      a.conditional = true;
      a.notes.push(`${m[1]} à chaque banc adverse (~${OPP.benchCount})`);
    },
  },
  {
    // "…to each of your opponent's Benched Pokémon that has damage on it."
    rx: /also does (\d+) damage to each of your opponent's benched pok[eé]mon that has damage on it/i,
    apply: (m, _c, _b, a) => {
      a.benchTotal += num(m[1]) * OPP.benchCount * OPP.benchedDamagedFraction;
      a.conditional = true;
    },
  },
  {
    // "This attack also does D damage to N of your opponent's Benched Pokémon."
    rx: /also does (\d+) damage to (\d+) of your opponent's benched pok[eé]mon/i,
    apply: (m, _c, _b, a) => {
      a.benchTotal += num(m[1]) * Math.min(num(m[2]), OPP.benchCount);
      a.conditional = true;
    },
  },
  {
    // "This attack does D damage to N of your opponent's Benched Pokémon." (no "also" — a pure
    // snipe, usually base 0.) Must come before the plain "…of your opponent's Pokémon" clause.
    rx: /this attack does (\d+) damage to (\d+) of your opponent's benched pok[eé]mon(?! that has damage)/i,
    apply: (m, _c, _b, a) => {
      a.benchTotal += num(m[1]) * Math.min(num(m[2]), OPP.benchCount);
      a.conditional = true;
      a.notes.push(`${m[1]} snipe banc adverse ×${Math.min(num(m[2]), OPP.benchCount)}`);
    },
  },
  {
    // "…to N of your opponent's Benched Pokémon that has/have damage on them."
    rx: /this attack does (\d+) damage to (\d+) of your opponent's benched pok[eé]mon that ha(?:s|ve) damage on (?:it|them)/i,
    apply: (m, _c, _b, a) => {
      a.benchTotal += num(m[1]) * Math.min(num(m[2]), OPP.benchCount) * OPP.benchedDamagedFraction;
      a.conditional = true;
    },
  },
  {
    // Ampharos-style: "1 of your opponent's Benched Pokémon is chosen at random. This attack
    // also does D damage to it."
    rx: /1 of your opponent's benched pok[eé]mon is chosen at random\.\s*this attack also does (\d+) damage to it/i,
    apply: (m, _c, _b, a) => {
      a.benchTotal += num(m[1]);
      a.conditional = true;
      a.notes.push(`snipe aléatoire banc adverse +${m[1]}`);
    },
  },
  {
    // Mega Slowbro ex-style: "Flip N coins. This attack also does D damage for each heads to
    // each of your opponent's Benched Pokémon."
    rx: /flip (\d+) coins?\.\s*this attack also does (\d+) damage for each heads to each of your opponent's benched pok[eé]mon/i,
    apply: (m, _c, _b, a) => {
      const add = num(m[1]) * 0.5 * num(m[2]) * OPP.benchCount;
      a.benchTotal += add;
      a.conditional = true;
      a.notes.push(`pile×banc adverse (EV) +${add.toFixed(0)}`);
    },
  },
  {
    // Forretress-style: "…also does D damage to itself and E damage to all Benched Pokémon
    // (both yours and your opponent's)."
    rx: /also does (\d+) damage to itself and (\d+) damage to all benched pok[eé]mon \(both yours and your opponent's\)/i,
    apply: (m, _c, _b, a) => {
      a.self += num(m[1]);
      a.benchTotal += num(m[2]) * OPP.benchCount;
      a.conditional = true;
      a.notes.push(`recul ${m[1]} + banc adverse +${(num(m[2]) * OPP.benchCount).toFixed(0)}`);
    },
  },
  {
    // "This attack does D damage to each of your opponent's Pokémon." (Active + full Bench.)
    rx: /this attack does (\d+) damage to each of your opponent's pok[eé]mon/i,
    apply: (m, _c, base, a) => {
      a.activeBonus += num(m[1]) - base;
      a.benchTotal += num(m[1]) * OPP.benchCount;
      a.conditional = true;
      a.notes.push(`${m[1]} à tout le plateau adverse (banc ~${OPP.benchCount})`);
    },
  },
  {
    // "This attack does D damage to N of your opponent's Pokémon." (base 0 — pure spread)
    rx: /this attack does (\d+) damage to (\d+) of your opponent's pok[eé]mon/i,
    apply: (m, _c, base, a) => {
      // First target counts as Active if the attack has no printed number.
      const targets = num(m[2]);
      if (base === 0) {
        a.activeBonus += num(m[1]);
        a.benchTotal += num(m[1]) * Math.max(0, Math.min(targets - 1, OPP.benchCount));
      } else {
        a.benchTotal += num(m[1]) * Math.min(targets, OPP.benchCount);
      }
      a.conditional = true;
    },
  },
  {
    // "N of your opponent's Pokémon is chosen at random K times. For each time…, do D damage to it."
    rx: /(\d+) of your opponent's pok[eé]mon (?:is|are) chosen at random(?: (\d+) times)?\.\s*(?:for each time[^.]*)?do (\d+) damage/i,
    apply: (m, _c, _b, a) => {
      const times = num(m[2], 1);
      a.benchTotal += num(m[3]) * times;
      a.conditional = true;
    },
  },
  {
    // "This attack also does D damage to each of your Benched Pokémon." (your own — recoil)
    rx: /also does (\d+) damage to each of your benched pok[eé]mon/i,
    apply: (m, c, _b, a) => {
      a.self += num(m[1]) * c.benchCount * 0; // hits bench, not the attacker's own HP
      a.notes.push(`${m[1]} à ton propre banc`);
    },
  },

  // --- self damage --------------------------------------------------
  {
    // "This Pokémon also does D damage to itself." / "This attack does D damage to itself."
    rx: /this (?:pok[eé]mon also does|attack does) (\d+) damage to itself/i,
    apply: (m, _c, _b, a) => {
      a.self += num(m[1]);
    },
  },
];

export interface CompiledAttack {
  attack: Attack;
  /** True if the printed attack itself deals damage or a clause makes it deal damage. */
  dealsDamage: boolean;
  /** Energy the attack discards from the attacker on use (cadence penalty). */
  energyDiscarded: number;
  /** "This Pokémon can't attack next turn" style lockout. */
  selfLockout: boolean;
  estimate: (ctx: DamageContext) => DamageEstimate;
}

const DISCARD_ALL_RX = /discard all[^.]*energy from this pok[eé]mon/i;
const DISCARD_N_RX = /discard (\d+) \[?[A-Za-z]*\]?\s*energy from this pok[eé]mon/i;
const DISCARD_ONE_RX = /discard (?:a|an|1) \[?[A-Za-z]*\]?\s*energy from this pok[eé]mon/i;
const LOCKOUT_RX = /during your next turn, this pok[eé]mon can'?t attack/i;

const cache = new WeakMap<Attack, CompiledAttack>();

export function compileAttack(attack: Attack): CompiledAttack {
  const cached = cache.get(attack);
  if (cached) return cached;

  const text = attack.text ?? '';
  const matched = CLAUSES.filter((cl) => cl.rx.test(text));

  let energyDiscarded = 0;
  if (DISCARD_ALL_RX.test(text)) energyDiscarded = 99;
  else {
    const mn = text.match(DISCARD_N_RX);
    if (mn) energyDiscarded = num(mn[1]);
    else if (DISCARD_ONE_RX.test(text)) energyDiscarded = 1;
  }
  const selfLockout = LOCKOUT_RX.test(text);

  const estimate = (ctx: DamageContext): DamageEstimate => {
    const base = attack.damage;
    const acc: Acc = {
      activeBonus: 0,
      benchTotal: 0,
      self: 0,
      mult: 1,
      conditional: false,
      notes: [],
    };
    for (const cl of matched) {
      const m = text.match(cl.rx);
      if (m) cl.apply(m, ctx, base, acc);
    }
    const toActive = Math.max(0, (base + acc.activeBonus) * acc.mult);
    const toBench = Math.max(0, acc.benchTotal * acc.mult);
    return {
      toActive,
      toBench,
      selfDamage: acc.self,
      total: toActive + toBench,
      conditional: acc.conditional,
      notes: acc.notes,
    };
  };

  const probe = estimate(zeroContext());
  const dealsDamage = attack.damage > 0 || probe.total > 0 || matched.length > 0;

  const compiled: CompiledAttack = { attack, dealsDamage, energyDiscarded, selfLockout, estimate };
  cache.set(attack, compiled);
  return compiled;
}

export function zeroContext(): DamageContext {
  return {
    benchCount: 0,
    benchEvolvedCount: 0,
    benchByType: {},
    energyOnAttacker: 0,
    extraEnergy: 0,
    discardNames: new Set(),
    discardSupporterCount: 0,
    discardItemCount: 0,
    discardPokemonCount: 0,
    discardPokemonByType: {},
    ownPokemonInPlay: 1,
    handSize: 0,
    supporterPlayedThisTurn: false,
    itemPlayedThisTurn: false,
    movedFromBenchThisTurn: false,
    toolAttached: false,
    stadiumInPlay: false,
  };
}

/** Best expected offensive output among a Pokémon's attacks payable from `pool`, given `ctx`. */
export function bestAttackOutput(
  card: Card,
  payable: (cost: Attack['cost']) => boolean,
  ctx: DamageContext,
): { attack: Attack; estimate: DamageEstimate } | undefined {
  let best: { attack: Attack; estimate: DamageEstimate } | undefined;
  for (const atk of card.attacks ?? []) {
    if (!payable(atk.cost)) continue;
    const est = compileAttack(atk).estimate(ctx);
    if (est.total <= 0 && atk.damage <= 0) continue;
    if (!best || est.total > best.estimate.total) best = { attack: atk, estimate: est };
  }
  return best;
}

/** Damage from a benched Pokémon's once-per-turn ability ping ("do D damage to…"). */
const ABILITY_PING_RX =
  /once during your turn[^.]*?do (\d+) damage to (?:1 of )?your opponent's/i;

export function abilityPingDamage(card: Card): number {
  let total = 0;
  for (const ab of card.abilities ?? []) {
    const m = (ab.text ?? '').match(ABILITY_PING_RX);
    if (m) total += Number(m[1]);
  }
  return total;
}
