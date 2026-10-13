// Normalized card model. This is the shape the engine and UI consume.
// It is produced from the Limitless card API by scripts/fetch-cards.mjs and
// bundled as src/data/pocket-cards.json.

export type EnergyType =
  | 'Grass'
  | 'Fire'
  | 'Water'
  | 'Lightning'
  | 'Psychic'
  | 'Fighting'
  | 'Darkness'
  | 'Metal'
  | 'Dragon'
  | 'Colorless';

// Types that can actually be registered in the Energy Zone (Dragon/Colorless cannot).
export const ZONE_ENERGY_TYPES: EnergyType[] = [
  'Grass',
  'Fire',
  'Water',
  'Lightning',
  'Psychic',
  'Fighting',
  'Darkness',
  'Metal',
];

export type CardCategory = 'Pokemon' | 'Trainer';
export type Stage = 'Basic' | 'Stage1' | 'Stage2';
export type TrainerType = 'Supporter' | 'Item' | 'Tool' | 'Stadium';

export interface Attack {
  name: string;
  /** Energy cost, one entry per symbol. "Colorless" means "any type". */
  cost: EnergyType[];
  /** Base damage number (0 when the attack has no printed number). */
  damage: number;
  text?: string;
}

export interface Ability {
  name: string;
  text: string;
}

export interface Card {
  /** "<SET>-<NNN>" id, e.g. "A1-001". Unique per print. */
  id: string;
  /** Gameplay identity (Limitless data_id). Prints of the same card share it;
   *  cards that merely share a name (the many different "Pikachu") do not. */
  dataId?: number;
  /** Display name including the " ex" suffix when present. */
  name: string;
  /** Name without the " ex" suffix — used for the "max 2 per name" rule. */
  baseName: string;
  category: CardCategory;
  setId: string;
  rarity?: string;
  image?: string;

  // --- Pokémon only ---
  hp?: number;
  types?: EnergyType[];
  stage?: Stage;
  /** baseName of the Pokémon this evolves from. */
  evolveFrom?: string;
  isEX?: boolean;
  /** Mega Evolution Pokémon ex — worth 3 points when Knocked Out. */
  isMega?: boolean;
  abilities?: Ability[];
  attacks?: Attack[];
  retreat?: number;
  weakness?: EnergyType;

  // --- Trainer only ---
  trainerType?: TrainerType;
  text?: string;
}

export function isPokemon(c: Card): boolean {
  return c.category === 'Pokemon';
}

export function isBasic(c: Card): boolean {
  return c.category === 'Pokemon' && c.stage === 'Basic';
}

/** Points the opponent scores for Knocking Out this Pokémon: regular 1, ex 2, Mega ex 3. */
export function koPoints(c: Card): 1 | 2 | 3 {
  if (c.isMega) return 3;
  if (c.isEX) return 2;
  return 1;
}

/** Cheapest attack by number of energy symbols; undefined if the Pokémon has no attack. */
export function cheapestAttack(c: Card): Attack | undefined {
  if (!c.attacks || c.attacks.length === 0) return undefined;
  return [...c.attacks].sort((a, b) => a.cost.length - b.cost.length)[0];
}

/**
 * Cheapest attack that actually deals damage — this is the one that matters for
 * "is the attacker online?". Falls back to the cheapest attack of any kind.
 */
export function cheapestDamagingAttack(c: Card): Attack | undefined {
  const damaging = (c.attacks ?? []).filter((a) => a.damage > 0);
  if (damaging.length === 0) return cheapestAttack(c);
  return [...damaging].sort((a, b) => a.cost.length - b.cost.length)[0];
}

/** Highest printed damage among attacks costing <= maxCost symbols. */
export function bestDamage(c: Card, maxCost = 5): number {
  if (!c.attacks) return 0;
  return c.attacks
    .filter((a) => a.cost.length <= maxCost)
    .reduce((m, a) => Math.max(m, a.damage), 0);
}

/** Highest printed damage across every attack, ignoring cost. */
export function maxDamage(c: Card): number {
  if (!c.attacks) return 0;
  return c.attacks.reduce((m, a) => Math.max(m, a.damage), 0);
}
