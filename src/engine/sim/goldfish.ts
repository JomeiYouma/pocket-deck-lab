import type { Attack, Card, EnergyType } from '../../model/card';
import { cheapestAttack, cheapestDamagingAttack, isBasic } from '../../model/card';
import { BENCH_SIZE, MAX_HAND, OPENING_HAND, type Deck, expandDeck } from '../../model/deck';
import { makeRng, shuffle, type Rng } from '../rng';
import type { GamePlan } from '../plan';
import { evolutionChain, evolutionLines } from '../plan';
import { isConsistencyItem, isDisruption, resolveTrainer } from './effects';
import { abilityPingDamage, bestAttackOutput, compileAttack, type DamageContext } from './damage';

// --- energy-acceleration heuristics -------------------------------------
// These let the goldfish approximate the engine of accel decks (Charizard's
// Stoke, Moltres ex's Inferno Dance, Gardevoir's Psy Shadow, …) without a full
// effect system. They are intentionally rough; the score reports lower
// confidence whenever a deck leans on them.
const SELF_ACCEL_RX =
  /take (\d+)\s*\{?\w*\}?\s*energy from your energy zone and attach (?:it|them) to this pok[eé]mon/i;
const COIN_ACCEL_RX = /flip (\d+) coins?.*?for each heads.*?energy/i;
const ABILITY_ACCEL_RX =
  /once during your turn.*?(?:take|attach)\s*(?:a|an|1|\d)?\s*\{?\w*\}?\s*energy from your energy zone/i;
const RARE_CANDY_RX = /onto the basic pok[eé]mon to evolve it, skipping the stage 1/i;

export function isRareCandy(c: Card): boolean {
  return c.category === 'Trainer' && (c.baseName === 'Rare Candy' || RARE_CANDY_RX.test(c.text ?? ''));
}

interface AccelProfile {
  /** Energy the main attacker can pump onto itself each turn (Stoke-style). */
  selfPerTurn: number;
  /** Coins flipped by a bench/attack accel that attaches on heads (Inferno Dance-style). */
  coinFlips: number;
  /** Flat energy/turn from an ability accel (Gardevoir-style). */
  abilityPerTurn: number;
  /** True if any of the above were found (drives the confidence penalty upstream). */
  any: boolean;
}

function detectAccel(deck: Deck, mainId?: string): AccelProfile {
  let selfPerTurn = 0;
  let coinFlips = 0;
  let abilityPerTurn = 0;
  for (const e of deck.entries) {
    const texts = [
      ...(e.card.attacks ?? []).map((a) => a.text ?? ''),
      ...(e.card.abilities ?? []).map((a) => a.text),
    ];
    for (const t of texts) {
      const self = t.match(SELF_ACCEL_RX);
      if (self && e.card.id === mainId) selfPerTurn = Math.max(selfPerTurn, Number(self[1]));
      const coin = t.match(COIN_ACCEL_RX);
      if (coin) coinFlips = Math.max(coinFlips, Number(coin[1]));
      if (ABILITY_ACCEL_RX.test(t)) abilityPerTurn = Math.max(abilityPerTurn, 1);
    }
  }
  return {
    selfPerTurn,
    coinFlips,
    abilityPerTurn,
    any: selfPerTurn > 0 || coinFlips > 0 || abilityPerTurn > 0,
  };
}

export function deckLeansOnUnmodeledAccel(deck: Deck, mainId?: string): boolean {
  return detectAccel(deck, mainId).any;
}

interface InPlay {
  card: Card;
  energy: EnergyType[];
  /** Turn the current card took this slot (a Basic played, or an evolution). */
  formSince: number;
}

export interface GoldfishOptions {
  onThePlay: boolean;
  maxTurn: number;
  seed: number;
}

export interface GoldfishRun {
  onThePlay: boolean;
  mulligans: number;
  unmodeled: number;
  wastedEnergy: number;
  /** Turn the main attacker first became "online" (in play, evolved, attack payable). */
  attackerOnlineTurn?: number;
  /** Turn the main attacker was online *and* standing in the Active spot. */
  attackerActiveOnlineTurn?: number;
  /** First turn a fully-evolved Pokémon (top of a line built in the deck) was in play. */
  firstFullEvoTurn?: number;
  /** First turn: attacker evolved + Bench full (3) + every evolvable slot at its top form. */
  benchFullEvolvedTurn?: number;
  /** Progress 0..1 toward "stronger attacker Active & online", per turn (index 0 = turn 1). */
  attackerProgressByTurn: number[];
  /** Progress 0..1 toward "attacker evolved + full evolved bench", per turn. */
  benchProgressByTurn: number[];
  /** Did the player have a meaningful developing action available that turn? (brick signal) */
  progressByTurn: boolean[];
  /** Estimated offensive damage output that turn (0 before an attacker can attack). */
  damageByTurn: number[];
  /** stepId -> earliest turn the step had access satisfied. */
  stepMetTurn: Record<string, number | undefined>;
}

/** Can `cost` be paid from `pool` (Colorless = any leftover)? */
export function attackPayable(cost: EnergyType[], pool: EnergyType[]): boolean {
  const remaining = [...pool];
  let colorless = 0;
  for (const sym of cost) {
    if (sym === 'Colorless') {
      colorless++;
      continue;
    }
    const i = remaining.indexOf(sym);
    if (i < 0) return false;
    remaining.splice(i, 1);
  }
  return remaining.length >= colorless;
}

export class SimState {
  deck: Card[];
  hand: Card[] = [];
  discard: Card[] = [];
  active: InPlay | null = null;
  bench: InPlay[] = [];
  turn = 0;
  unmodeled = 0;
  wastedEnergy = 0;
  mulligans = 0;

  readonly onThePlay: boolean;
  readonly maxTurn: number;
  readonly rng: Rng;
  readonly plan: GamePlan;
  readonly mainId?: string;
  readonly energyTypes: EnergyType[];
  /** baseNames on the main attacker's evolution line, lowest stage first. */
  readonly lineNames: string[];
  private readonly accel: AccelProfile;

  private supporterPlayedThisTurn = false;
  private itemPlayedThisTurn = false;
  private energyThisTurnUsed = false;
  attackerOnlineTurn?: number;
  attackerActiveOnlineTurn?: number;
  firstFullEvoTurn?: number;
  benchFullEvolvedTurn?: number;
  attackerProgressByTurn: number[] = [];
  benchProgressByTurn: number[] = [];
  progressByTurn: boolean[] = [];
  damageByTurn: number[] = [];
  stepMetTurn: Record<string, number | undefined> = {};

  /** baseName (any stage of a line built in the deck) -> top form baseName in the deck. */
  private readonly topFormByBase: Record<string, string> = {};
  private readonly deckHasStadium: boolean;
  private readonly deckHasDisruption: boolean;
  private readonly deckHasEvoLine: boolean;

  // Per-turn scratch flags, reset at the top of playTurn().
  private tEvolved = false;
  private tBenched = false;
  private tPromoted = false;
  private tAttachedMain = false;
  private tAttackerMovedFromBench = false;

  constructor(deck: Deck, plan: GamePlan, opts: GoldfishOptions) {
    this.rng = makeRng(opts.seed);
    this.deck = shuffle(expandDeck(deck), this.rng);
    this.onThePlay = opts.onThePlay;
    this.maxTurn = opts.maxTurn;
    this.plan = plan;
    this.mainId = plan.mainAttackerId;
    this.energyTypes = deck.energyTypes;

    const mainCard = deck.entries.find((e) => e.card.id === this.mainId)?.card;
    this.lineNames = mainCard ? evolutionChain(mainCard) : [];
    this.accel = detectAccel(deck, this.mainId);
    for (const s of plan.steps) this.stepMetTurn[s.id] = undefined;

    const lines = evolutionLines(deck);
    for (const l of lines) {
      const top = l.stage2?.baseName ?? l.stage1?.baseName ?? l.basic.baseName;
      for (const c of [l.basic, l.stage1, l.stage2]) if (c) this.topFormByBase[c.baseName] = top;
    }
    this.deckHasEvoLine = lines.some((l) => l.stage1 || l.stage2);
    this.deckHasStadium = deck.entries.some(
      (e) => e.card.category === 'Trainer' && e.card.trainerType === 'Stadium',
    );
    this.deckHasDisruption = deck.entries.some(
      (e) => e.card.category === 'Trainer' && isDisruption(e.card),
    );
  }

  /** Does the sim currently "want" this card (a missing main-line piece)? */
  wants(c: Card): boolean {
    if (c.id === this.mainId) return true;
    return this.lineNames.includes(c.baseName) && !this.inPlayByName(c.baseName);
  }

  private inPlay(): InPlay[] {
    return this.active ? [this.active, ...this.bench] : [...this.bench];
  }

  private inPlayByName(baseName: string): boolean {
    return this.inPlay().some((p) => p.card.baseName === baseName);
  }

  private countAccess(ids: string[]): number {
    let n = 0;
    const inPlayIds = this.inPlay().map((p) => p.card.id);
    for (const id of ids) {
      n += this.hand.filter((c) => c.id === id).length;
      n += this.discard.filter((c) => c.id === id).length;
      n += inPlayIds.filter((x) => x === id).length;
    }
    return n;
  }

  // --- setup ---------------------------------------------------------------

  setup(): void {
    let tries = 0;
    while (tries++ < 60) {
      this.hand = this.deck.splice(0, OPENING_HAND);
      if (this.hand.some(isBasic)) break;
      this.deck.push(...this.hand);
      this.hand = [];
      shuffle(this.deck, this.rng);
      this.mulligans++;
    }

    // Active: prefer a Basic on the main line, else best attacker, else first Basic.
    const basics = this.hand.filter(isBasic);
    const onLine = basics.find((c) => this.lineNames.includes(c.baseName));
    const bestAtk = [...basics].sort(
      (a, b) => (cheapestAttack(b)?.damage ?? 0) - (cheapestAttack(a)?.damage ?? 0),
    )[0];
    const chosen = onLine ?? bestAtk ?? basics[0];
    this.moveToActive(chosen);

    // Bench the rest of the Basics (line pieces & attackers first).
    const rest = this.hand
      .filter(isBasic)
      .sort((a, b) => this.benchPriority(b) - this.benchPriority(a));
    for (const c of rest) {
      if (this.bench.length >= BENCH_SIZE) break;
      this.moveToBench(c);
    }
  }

  private benchPriority(c: Card): number {
    let p = 0;
    if (this.lineNames.includes(c.baseName)) p += 100;
    if ((c.attacks?.length ?? 0) > 0) p += 10;
    if ((c.abilities?.length ?? 0) > 0) p += 5;
    return p + (c.hp ?? 0) / 100;
  }

  private moveToActive(c: Card): void {
    const i = this.hand.indexOf(c);
    if (i >= 0) this.hand.splice(i, 1);
    this.active = { card: c, energy: [], formSince: this.turn };
  }

  private moveToBench(c: Card): void {
    const i = this.hand.indexOf(c);
    if (i >= 0) this.hand.splice(i, 1);
    this.bench.push({ card: c, energy: [], formSince: this.turn });
    if (this.turn > 0) this.tBenched = true;
  }

  // --- turn --------------------------------------------------------------

  playTurn(): void {
    this.turn++;
    this.supporterPlayedThisTurn = false;
    this.itemPlayedThisTurn = false;
    this.energyThisTurnUsed = false;
    this.tEvolved = false;
    this.tBenched = false;
    this.tPromoted = false;
    this.tAttachedMain = false;
    this.tAttackerMovedFromBench = false;

    const skipResources = this.onThePlay && this.turn === 1;
    if (!skipResources && this.hand.length < MAX_HAND && this.deck.length > 0) {
      this.hand.push(this.deck.shift()!);
    }
    const energyThisTurn = skipResources ? null : this.chooseEnergyType();

    this.evolveMainLine();
    this.playSupporter();
    this.playItems();
    this.evolveMainLine();
    this.developBench();
    this.promoteAttacker();
    if (energyThisTurn) this.attachEnergy(energyThisTurn);
    if (!skipResources) this.applyEnergyEngines();

    if (energyThisTurn && !this.energyThisTurnUsed) this.wastedEnergy++;
    this.simulateAttack();
    this.recordProgress();
  }

  private chooseEnergyType(): EnergyType {
    const target = this.mainInPlay();
    const atk = target ? cheapestDamagingAttack(target.card) : undefined;
    if (atk) {
      for (const sym of atk.cost) {
        if (sym === 'Colorless') continue;
        if (!this.energyTypes.includes(sym)) continue;
        const have = target!.energy.filter((e) => e === sym).length;
        const want = atk.cost.filter((c) => c === sym).length;
        if (have < want) return sym;
      }
    }
    return this.energyTypes[0] ?? 'Colorless';
  }

  private mainInPlay(): InPlay | undefined {
    return this.inPlay().find((p) => p.card.id === this.mainId)
      ?? this.inPlay().find((p) => this.lineNames.includes(p.card.baseName));
  }

  private evolveMainLine(): void {
    if (this.turn === 1) return;
    let progressed = true;
    while (progressed) {
      progressed = false;
      // Main line first, then any other in-play Pokémon we can evolve — a real
      // deck evolves its bench support too, and the "full evolved bench" goal
      // depends on it.
      const slots = [...this.inPlay()].sort((a, b) => {
        const am = this.lineNames.includes(a.card.baseName) ? 0 : 1;
        const bm = this.lineNames.includes(b.card.baseName) ? 0 : 1;
        return am - bm;
      });
      for (const slot of slots) {
        if (slot.formSince >= this.turn) continue;
        const evo = this.hand.find(
          (h) => h.category === 'Pokemon' && h.evolveFrom === slot.card.baseName,
        );
        if (!evo) continue;
        this.hand.splice(this.hand.indexOf(evo), 1);
        this.discard.push(slot.card);
        slot.card = evo;
        slot.formSince = this.turn;
        progressed = true;
        this.tEvolved = true;
      }
    }
    this.tryRareCandy();
  }

  /** Rare Candy: jump a line Basic straight to its Stage 2. */
  private tryRareCandy(): void {
    if (this.turn === 1 || this.lineNames.length < 3) return;
    const [basicName, , stage2Name] = this.lineNames;
    for (const slot of this.inPlay()) {
      if (slot.formSince >= this.turn) continue;
      if (slot.card.baseName !== basicName) continue;
      const candyIdx = this.hand.findIndex(isRareCandy);
      const stage2Idx = this.hand.findIndex((h) => h.baseName === stage2Name && h.stage === 'Stage2');
      if (candyIdx < 0 || stage2Idx < 0) continue;
      const [stage2] = this.hand.splice(stage2Idx, 1);
      this.hand.splice(this.hand.findIndex(isRareCandy), 1);
      this.discard.push(slot.card);
      slot.card = stage2;
      slot.formSince = this.turn;
      this.tEvolved = true;
    }
  }

  private mainNeedsEnergy(): boolean {
    const main = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!main) return false;
    const atk = cheapestDamagingAttack(main.card);
    return !!atk && !attackPayable(atk.cost, main.energy);
  }

  private supporterUtility(c: Card): number {
    const t = c.text ?? '';
    const m = t.match(/draw (\d+) cards?/i);
    if (m) return Number(m[1]);
    if (/draw a card/i.test(t)) return 1;
    // Energy-accel supporter (Misty): worth it once the attacker is down and hungry.
    if (/energy from your energy zone/i.test(t) && this.mainNeedsEnergy()) return 2.5;
    return 0;
  }

  private playSupporter(): void {
    if (this.supporterPlayedThisTurn) return;
    const ranked = this.hand
      .filter((c) => c.category === 'Trainer' && c.trainerType === 'Supporter')
      .sort((a, b) => this.supporterUtility(b) - this.supporterUtility(a));
    for (const c of ranked) {
      if (this.supporterUtility(c) <= 0) break;
      this.hand.splice(this.hand.indexOf(c), 1);
      const played = resolveTrainer(this, c);
      this.discard.push(c);
      if (played) {
        this.supporterPlayedThisTurn = true;
        return;
      }
    }
  }

  private playItems(): void {
    // Rare Candy is consumed by the evolution logic, not here.
    const items = this.hand.filter(
      (c) => c.category === 'Trainer' && c.trainerType === 'Item' && !isRareCandy(c) && isConsistencyItem(c),
    );
    for (const c of [...items]) {
      this.hand.splice(this.hand.indexOf(c), 1);
      resolveTrainer(this, c);
      this.discard.push(c);
      this.itemPlayedThisTurn = true;
    }
  }

  private developBench(): void {
    const basics = this.hand
      .filter(isBasic)
      .sort((a, b) => this.benchPriority(b) - this.benchPriority(a));
    for (const c of basics) {
      if (this.bench.length >= BENCH_SIZE) break;
      this.moveToBench(c);
    }
    if (!this.active && (this.bench.length > 0 || this.hand.some(isBasic))) {
      const fromBench = this.bench.shift();
      if (fromBench) this.active = fromBench;
      else {
        const b = this.hand.find(isBasic)!;
        this.moveToActive(b);
      }
    }
  }

  private attachEnergy(type: EnergyType): void {
    const target = this.mainInPlay() ?? this.active;
    if (!target) return;
    target.energy.push(type);
    this.energyThisTurnUsed = true;
    if (target.card.id === this.mainId || this.lineNames.includes(target.card.baseName)) {
      this.tAttachedMain = true;
    }
  }

  /** Retreat the current Active to put the fully-evolved main attacker in the Active spot. */
  private promoteAttacker(): void {
    if (this.turn === 1) return;
    const main = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!main || main === this.active) return;
    if (!this.active) {
      this.bench = this.bench.filter((p) => p !== main);
      this.active = main;
      this.tPromoted = true;
      this.tAttackerMovedFromBench = true;
      return;
    }
    const retreatCost = this.active.card.retreat ?? 0;
    if (this.active.energy.length < retreatCost) return; // can't pay retreat this turn
    this.active.energy.splice(0, retreatCost); // discarded with the Pokémon's move to bench
    this.bench = this.bench.filter((p) => p !== main);
    this.bench.push(this.active);
    this.active = main;
    this.tPromoted = true;
    this.tAttackerMovedFromBench = true;
  }

  // --- hooks used by the trainer effect registry -----------------------

  mainAttackerInPlay(): boolean {
    return this.inPlay().some((p) => p.card.id === this.mainId);
  }

  /** Push `n` energy of the attacker's primary type onto it. Returns amount added. */
  pumpMainAttacker(n: number): number {
    const main = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!main || n <= 0) return 0;
    const type = main.card.types?.[0] ?? this.energyTypes[0] ?? 'Colorless';
    for (let i = 0; i < n; i++) main.energy.push(type);
    return n;
  }

  /** Move up to `max` energy from benched Pokémon onto the main attacker if it is Active. */
  consolidateEnergyToMain(max: number): number {
    if (!this.active || this.active.card.id !== this.mainId) return 0;
    let moved = 0;
    for (const b of this.bench) {
      while (b.energy.length > 0 && moved < max) {
        this.active.energy.push(b.energy.pop()!);
        moved++;
      }
    }
    return moved;
  }

  /**
   * Rough model of energy-acceleration engines. Optimistic by design; the score
   * lowers its confidence whenever `deckLeansOnUnmodeledAccel` is true.
   */
  private applyEnergyEngines(): void {
    const main = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!main) return;
    const atk = cheapestDamagingAttack(main.card);
    if (!atk || attackPayable(atk.cost, main.energy)) return;
    const chargeType = main.card.types?.[0] ?? this.energyTypes[0] ?? 'Colorless';

    // Stoke-style: the attacker is Active and spends its turn charging itself.
    if (this.accel.selfPerTurn > 0 && main === this.active) {
      for (let i = 0; i < this.accel.selfPerTurn; i++) main.energy.push(chargeType);
      return;
    }

    const provider = this.inPlay().some((p) => {
      if (p.card.id === this.mainId) return false;
      const texts = [
        ...(p.card.attacks ?? []).map((a) => a.text ?? ''),
        ...(p.card.abilities ?? []).map((a) => a.text),
      ];
      return texts.some((t) => COIN_ACCEL_RX.test(t) || ABILITY_ACCEL_RX.test(t));
    });
    if (!provider) return;

    if (this.accel.coinFlips > 0) {
      let heads = 0;
      for (let i = 0; i < this.accel.coinFlips; i++) if (this.rng.next() < 0.5) heads++;
      for (let i = 0; i < heads; i++) main.energy.push(chargeType);
    }
    if (this.accel.abilityPerTurn > 0) main.energy.push(chargeType);
  }

  // --- damage & milestones --------------------------------------------

  /** Is this in-play slot a Pokémon at the top form of a line built in the deck? */
  private slotFullyEvolved(slot: InPlay): boolean {
    const top = this.topFormByBase[slot.card.baseName];
    if (!top) return true; // not part of a buildable line → already at its final form
    return slot.card.baseName === top;
  }

  /** Can this slot still evolve into something the deck actually runs? */
  private slotCanStillEvolve(slot: InPlay): boolean {
    const top = this.topFormByBase[slot.card.baseName];
    return !!top && top !== slot.card.baseName;
  }

  private buildDamageContext(slot: InPlay, atk: Attack): DamageContext {
    const benchByType: Partial<Record<EnergyType, number>> = {};
    for (const b of this.bench) {
      const t = b.card.types?.[0];
      if (t) benchByType[t] = (benchByType[t] ?? 0) + 1;
    }
    let neededOfType = 0;
    const primary = slot.card.types?.[0];
    if (primary) neededOfType = atk.cost.filter((c) => c === primary).length;
    const haveOfType = primary ? slot.energy.filter((e) => e === primary).length : 0;

    let discardSupporterCount = 0;
    let discardItemCount = 0;
    let discardPokemonCount = 0;
    const discardPokemonByType: Partial<Record<EnergyType, number>> = {};
    for (const c of this.discard) {
      if (c.category === 'Trainer') {
        if (c.trainerType === 'Supporter') discardSupporterCount++;
        else if (c.trainerType === 'Item') discardItemCount++;
      } else if (c.category === 'Pokemon') {
        discardPokemonCount++;
        const t = c.types?.[0];
        if (t) discardPokemonByType[t] = (discardPokemonByType[t] ?? 0) + 1;
      }
    }

    return {
      benchCount: this.bench.length,
      benchEvolvedCount: this.bench.filter((b) => b.card.stage !== 'Basic').length,
      benchByType,
      energyOnAttacker: slot.energy.length,
      extraEnergy: Math.max(0, haveOfType - neededOfType),
      attackerType: primary,
      discardNames: new Set(this.discard.map((c) => c.baseName)),
      discardSupporterCount,
      discardItemCount,
      discardPokemonCount,
      discardPokemonByType,
      ownPokemonInPlay: this.inPlay().length,
      handSize: this.hand.length,
      supporterPlayedThisTurn: this.supporterPlayedThisTurn,
      itemPlayedThisTurn: this.itemPlayedThisTurn,
      movedFromBenchThisTurn: slot === this.active && this.tAttackerMovedFromBench,
      toolAttached: false,
      stadiumInPlay: this.deckHasStadium,
    };
  }

  /** Estimate the deck's offensive output this turn and pay the attack's energy cost. */
  private simulateAttack(): void {
    if (this.onThePlay && this.turn === 1) return; // P1T1 cannot attack

    // Prefer the main attacker if it can swing; else the best other attacker in play.
    const candidates = this.inPlay();
    let best: { slot: InPlay; attack: Attack; total: number; discard: number } | undefined;
    for (const slot of candidates) {
      const payable = (cost: EnergyType[]) => attackPayable(cost, slot.energy);
      const ctxFor = (atk: Attack) => this.buildDamageContext(slot, atk);
      const pick = bestAttackOutput(slot.card, payable, ctxFor({ name: '', cost: [], damage: 0 }));
      if (!pick) continue;
      // Re-estimate with the context tuned to the actually-chosen attack.
      const est = compileAttack(pick.attack).estimate(ctxFor(pick.attack));
      const total = est.total;
      const isMain = slot.card.id === this.mainId;
      const score = total + (isMain ? 0.01 : 0);
      if (!best || score > best.total) {
        best = { slot, attack: pick.attack, total, discard: compileAttack(pick.attack).energyDiscarded };
      }
    }

    let dmg = best?.total ?? 0;
    // Once-per-turn ability pings from the bench stack on top.
    for (const b of this.bench) dmg += abilityPingDamage(b.card);

    this.damageByTurn[this.turn - 1] = dmg;

    // The main attacker just swung → it is online. Record it now, *before* an
    // "discard all Energy" cost empties the pool and hides it from recordProgress.
    if (best && best.slot.card.id === this.mainId && !this.slotCanStillEvolve(best.slot)) {
      if (this.attackerOnlineTurn === undefined) this.attackerOnlineTurn = this.turn;
      if (this.attackerActiveOnlineTurn === undefined && best.slot === this.active) {
        this.attackerActiveOnlineTurn = this.turn;
      }
    }

    if (best && best.discard > 0) {
      const n = Math.min(best.discard, best.slot.energy.length);
      best.slot.energy.splice(0, n); // recoil-cost attacks self-throttle next turn
    }
  }

  private attackerFinalFormInPlay(): InPlay | undefined {
    const slot = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!slot) return undefined;
    return this.slotCanStillEvolve(slot) ? undefined : slot;
  }

  /** 0..1 progress toward "stronger attacker Active and able to attack". */
  private attackerProgress(): number {
    const anyLine = this.inPlay().find(
      (p) => p.card.id === this.mainId || this.lineNames.includes(p.card.baseName),
    );
    if (!anyLine) return 0;
    let p = 0.3; // a line piece is on the board
    const finalForm = this.attackerFinalFormInPlay();
    if (finalForm) p = 0.6; // fully evolved
    if (finalForm && finalForm === this.active) p = 0.8; // in the Active spot
    if (this.attackerActiveOnlineTurn !== undefined) p = 1; // Active + attack payable
    else if (this.attackerOnlineTurn !== undefined) p = Math.max(p, 0.9);
    return p;
  }

  /** 0..1 progress toward "attacker evolved + Bench full (3) + every evolvable slot maxed". */
  private benchProgress(): number {
    const attackerPart = this.attackerFinalFormInPlay() ? 0.4 : this.attackerProgress() * 0.4;
    const fillPart = 0.3 * (this.bench.length / BENCH_SIZE);
    const evolvable = this.inPlay().filter((s) => this.topFormByBase[s.card.baseName]);
    const evolvedPart =
      evolvable.length === 0
        ? 0.3
        : 0.3 * (evolvable.filter((s) => this.slotFullyEvolved(s)).length / evolvable.length);
    return Math.min(1, attackerPart + fillPart + evolvedPart);
  }

  private recordProgress(): void {
    for (const step of this.plan.steps) {
      if (this.stepMetTurn[step.id] !== undefined) continue;
      if (this.countAccess(step.anyOf) >= step.need) this.stepMetTurn[step.id] = this.turn;
    }

    const mainSlot = this.inPlay().find((p) => p.card.id === this.mainId);
    const online = mainSlot ? this.isAttackerOnline(mainSlot) : false;
    if (this.attackerOnlineTurn === undefined && online) this.attackerOnlineTurn = this.turn;
    if (
      this.attackerActiveOnlineTurn === undefined &&
      online &&
      mainSlot === this.active
    ) {
      this.attackerActiveOnlineTurn = this.turn;
    }

    if (this.firstFullEvoTurn === undefined) {
      const evolved = this.inPlay().some(
        (s) => s.card.stage !== 'Basic' && this.slotFullyEvolved(s),
      );
      // Basic-attacker decks never "evolve" — the damage window then opens when
      // the main attacker is first able to swing.
      if (evolved || (this.attackerOnlineTurn !== undefined && !this.deckHasEvoLine)) {
        this.firstFullEvoTurn = this.turn;
      }
    }

    if (this.benchFullEvolvedTurn === undefined) {
      const attackerReady = !!this.attackerFinalFormInPlay();
      const benchFull = this.bench.length >= BENCH_SIZE && this.active !== null;
      const allMaxed = this.inPlay()
        .filter((s) => this.topFormByBase[s.card.baseName])
        .every((s) => this.slotFullyEvolved(s));
      if (attackerReady && benchFull && allMaxed) this.benchFullEvolvedTurn = this.turn;
    }

    // Brick signal: did the player get to develop the board this turn at all?
    const disruptionInHand = this.hand.some(
      (c) => c.category === 'Trainer' && isDisruption(c),
    );
    const stepMetThisTurn = Object.values(this.stepMetTurn).some((t) => t === this.turn);
    const developed =
      this.turn === 1 ||
      this.tBenched ||
      this.tEvolved ||
      this.tPromoted ||
      this.tAttachedMain ||
      stepMetThisTurn ||
      (this.damageByTurn[this.turn - 1] ?? 0) > 0 ||
      (this.deckHasDisruption && disruptionInHand);
    this.progressByTurn[this.turn - 1] = developed;

    this.attackerProgressByTurn[this.turn - 1] = this.attackerProgress();
    this.benchProgressByTurn[this.turn - 1] = this.benchProgress();
  }

  private isAttackerOnline(slot: InPlay): boolean {
    if (this.slotCanStillEvolve(slot)) return false;
    const atk: Attack | undefined = cheapestDamagingAttack(slot.card);
    if (!atk) return false;
    return attackPayable(atk.cost, slot.energy);
  }

  run(): GoldfishRun {
    this.setup();
    for (let t = 0; t < this.maxTurn; t++) this.playTurn();
    return {
      onThePlay: this.onThePlay,
      mulligans: this.mulligans,
      unmodeled: this.unmodeled,
      wastedEnergy: this.wastedEnergy,
      attackerOnlineTurn: this.attackerOnlineTurn,
      attackerActiveOnlineTurn: this.attackerActiveOnlineTurn,
      firstFullEvoTurn: this.firstFullEvoTurn,
      benchFullEvolvedTurn: this.benchFullEvolvedTurn,
      attackerProgressByTurn: this.attackerProgressByTurn,
      benchProgressByTurn: this.benchProgressByTurn,
      progressByTurn: this.progressByTurn,
      damageByTurn: this.damageByTurn,
      stepMetTurn: this.stepMetTurn,
    };
  }
}

export function runGoldfish(deck: Deck, plan: GamePlan, opts: GoldfishOptions): GoldfishRun {
  return new SimState(deck, plan, opts).run();
}
