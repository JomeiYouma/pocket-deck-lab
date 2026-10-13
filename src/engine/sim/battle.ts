import type { Attack, Card, EnergyType } from '../../model/card';
import { cheapestDamagingAttack, isBasic, koPoints } from '../../model/card';
import { BENCH_SIZE, MAX_HAND, OPENING_HAND, type Deck, expandDeck } from '../../model/deck';
import { makeRng, shuffle, type Rng } from '../rng';
import { evolutionChain, pickMainAttacker } from '../plan';
import { isConsistencyItem, resolveTrainer, type TrainerHost } from './effects';
import { attackPayable, isRareCandy } from './goldfish';
import { abilityPingDamage, bestAttackOutput, compileAttack, type DamageContext, type DamageEstimate } from './damage';

/**
 * Head-to-head battle sim: two decks actually attack each other (HP, weakness,
 * knockouts, points, promotion, win/draw), instead of the goldfish's single-deck
 * "how fast do I set up" model. Both sides run the same greedy development
 * policy as the goldfish (evolve → Supporter → Items → develop bench → promote
 * the main attacker → attach energy), then the Active swings with its best
 * payable attack.
 *
 * Deliberately out of scope for v1 (documented, not silently assumed away):
 * - Status conditions (Poison/Burn/Sleep/Paralysis/Confusion).
 * - Opponent-board-scaling attack clauses still resolve against the same
 *   neutral assumptions as the goldfish (`damage.ts`'s `OPP`), not the real
 *   opponent board, even though a real one exists here.
 * - Energy-acceleration engines (Stoke, Inferno Dance, ability accel) — a
 *   battle-only deck will look slower to power up than the solo analysis.
 * - Proactive retreating beyond "promote my main attacker once it's ready".
 */

interface Slot {
  card: Card;
  energy: EnergyType[];
  damage: number;
  /** Turn (this player's own turn count) the current card took this slot. */
  formSince: number;
}

export type PlayerLabel = 'A' | 'B';

export interface TurnLogEntry {
  turn: number;
  actor: PlayerLabel;
  text: string;
}

export interface BattleResult {
  /** null = draw (turn limit reached with neither side at 3 points). */
  winner: PlayerLabel | null;
  pointsA: number;
  pointsB: number;
  /** Shared game-turn count (both players combined, like the real turn counter). */
  turns: number;
  log: TurnLogEntry[];
}

export interface BattleOptions {
  seedA: number;
  seedB: number;
  /** Shared game-turn cap — Pocket's real "versus" limit is 30. */
  maxSharedTurns?: number;
  keepLog?: boolean;
}

const DEFAULT_MAX_SHARED_TURNS = 30;

class BattlePlayer implements TrainerHost {
  deck: Card[];
  hand: Card[] = [];
  discard: Card[] = [];
  active: Slot | null = null;
  bench: Slot[] = [];
  points = 0;
  turn = 0;
  unmodeled = 0;
  mulligans = 0;

  readonly rng: Rng;
  readonly mainId?: string;
  readonly lineNames: string[];
  readonly energyTypes: EnergyType[];
  readonly label: PlayerLabel;

  private supporterPlayedThisTurn = false;
  private pendingEnergy: EnergyType | null = null;

  constructor(deckDef: Deck, seed: number, label: PlayerLabel) {
    this.label = label;
    this.rng = makeRng(seed);
    this.deck = shuffle(expandDeck(deckDef), this.rng);
    this.energyTypes = deckDef.energyTypes;
    const main = pickMainAttacker(deckDef);
    this.mainId = main?.id;
    this.lineNames = main ? evolutionChain(main) : [];
  }

  // --- TrainerHost ---------------------------------------------------

  wants(c: Card): boolean {
    if (c.id === this.mainId) return true;
    return this.lineNames.includes(c.baseName) && !this.inPlay().some((p) => p.card.baseName === c.baseName);
  }
  mainAttackerInPlay(): boolean {
    return this.inPlay().some((p) => p.card.id === this.mainId);
  }
  pumpMainAttacker(n: number): number {
    const main = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!main || n <= 0) return 0;
    const type = main.card.types?.[0] ?? this.energyTypes[0] ?? 'Colorless';
    for (let i = 0; i < n; i++) main.energy.push(type);
    return n;
  }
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

  // --- setup -----------------------------------------------------------

  private inPlay(): Slot[] {
    return this.active ? [this.active, ...this.bench] : [...this.bench];
  }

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
    const basics = this.hand.filter(isBasic);
    const onLine = basics.find((c) => this.lineNames.includes(c.baseName));
    const bestAtk = [...basics].sort(
      (a, b) => (cheapestDamagingAttack(b)?.damage ?? 0) - (cheapestDamagingAttack(a)?.damage ?? 0),
    )[0];
    const chosen = onLine ?? bestAtk ?? basics[0];
    this.moveToActive(chosen);
    const rest = this.hand.filter(isBasic).sort((a, b) => this.benchPriority(b) - this.benchPriority(a));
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
    this.active = { card: c, energy: [], damage: 0, formSince: this.turn };
  }
  private moveToBench(c: Card): void {
    const i = this.hand.indexOf(c);
    if (i >= 0) this.hand.splice(i, 1);
    this.bench.push({ card: c, energy: [], damage: 0, formSince: this.turn });
  }

  // --- turn --------------------------------------------------------------

  startTurn(skipResources: boolean): void {
    this.turn++;
    this.supporterPlayedThisTurn = false;
    if (!skipResources && this.hand.length < MAX_HAND && this.deck.length > 0) {
      this.hand.push(this.deck.shift()!);
    }
    this.pendingEnergy = skipResources ? null : this.chooseEnergyType();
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
  private mainInPlay(): Slot | undefined {
    return (
      this.inPlay().find((p) => p.card.id === this.mainId) ??
      this.inPlay().find((p) => this.lineNames.includes(p.card.baseName))
    );
  }

  private evolveMainLine(): void {
    if (this.turn === 1) return;
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const slot of this.inPlay()) {
        if (slot.formSince >= this.turn) continue;
        const evo = this.hand.find(
          (h) =>
            h.category === 'Pokemon' &&
            h.evolveFrom === slot.card.baseName &&
            (this.lineNames.length === 0 || this.lineNames.includes(h.baseName)),
        );
        if (!evo) continue;
        this.hand.splice(this.hand.indexOf(evo), 1);
        this.discard.push(slot.card);
        slot.card = evo;
        slot.formSince = this.turn;
        progressed = true;
      }
    }
    this.tryRareCandy();
  }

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
    const items = this.hand.filter(
      (c) => c.category === 'Trainer' && c.trainerType === 'Item' && !isRareCandy(c) && isConsistencyItem(c),
    );
    for (const c of [...items]) {
      this.hand.splice(this.hand.indexOf(c), 1);
      resolveTrainer(this, c);
      this.discard.push(c);
    }
  }
  private developBench(): void {
    const basics = this.hand.filter(isBasic).sort((a, b) => this.benchPriority(b) - this.benchPriority(a));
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
  private promoteAttacker(): void {
    if (this.turn === 1) return;
    const main = this.inPlay().find((p) => p.card.id === this.mainId);
    if (!main || main === this.active) return;
    if (!this.active) {
      this.bench = this.bench.filter((p) => p !== main);
      this.active = main;
      return;
    }
    const retreatCost = this.active.card.retreat ?? 0;
    if (this.active.energy.length < retreatCost) return;
    this.active.energy.splice(0, retreatCost);
    this.bench = this.bench.filter((p) => p !== main);
    this.bench.push(this.active);
    this.active = main;
  }
  private attachEnergy(): void {
    if (!this.pendingEnergy) return;
    const target = this.mainInPlay() ?? this.active;
    if (!target) return;
    target.energy.push(this.pendingEnergy);
  }

  /** Everything for this turn except the attack: evolve, play cards, develop, attach energy. */
  develop(): void {
    this.evolveMainLine();
    this.playSupporter();
    this.playItems();
    this.evolveMainLine();
    this.developBench();
    this.promoteAttacker();
    this.attachEnergy();
  }

  private damageContext(slot: Slot): DamageContext {
    const benchByType: Partial<Record<EnergyType, number>> = {};
    for (const b of this.bench) {
      const t = b.card.types?.[0];
      if (t) benchByType[t] = (benchByType[t] ?? 0) + 1;
    }
    const primary = slot.card.types?.[0];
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
      extraEnergy: 0,
      attackerType: primary,
      discardNames: new Set(this.discard.map((c) => c.baseName)),
      discardSupporterCount,
      discardItemCount,
      discardPokemonCount,
      discardPokemonByType,
      ownPokemonInPlay: this.inPlay().length,
      handSize: this.hand.length,
      supporterPlayedThisTurn: this.supporterPlayedThisTurn,
      itemPlayedThisTurn: false,
      movedFromBenchThisTurn: false,
      toolAttached: false,
      stadiumInPlay: false,
    };
  }

  /** Best payable attack from the Active Pokémon, with its damage estimate. */
  chooseAttack(): { attack: Attack; estimate: DamageEstimate } | undefined {
    if (!this.active) return undefined;
    const active = this.active;
    const payable = (cost: EnergyType[]) => attackPayable(cost, active.energy);
    const ctx = this.damageContext(active);
    const pick = bestAttackOutput(active.card, payable, ctx);
    if (!pick) return undefined;
    return { attack: pick.attack, estimate: compileAttack(pick.attack).estimate(ctx) };
  }

  /** Apply damage to the Active. Returns the Knocked Out card, or null if it's still standing. */
  takeActiveDamage(amount: number): Card | null {
    if (!this.active || amount <= 0) return null;
    this.active.damage += amount;
    if (this.active.damage >= (this.active.card.hp ?? 0)) {
      const koCard = this.active.card;
      this.discard.push(koCard);
      this.active = null;
      return koCard;
    }
    return null;
  }

  /** Promote the strongest Benched Pokémon after a KO. False = no Bench left (loss). */
  promoteAfterKO(): boolean {
    if (this.bench.length === 0) return false;
    this.bench.sort((a, b) => this.benchPriority(b.card) - this.benchPriority(a.card));
    this.active = this.bench.shift()!;
    return true;
  }
}

export function runBattle(deckA: Deck, deckB: Deck, opts: BattleOptions): BattleResult {
  const maxSharedTurns = opts.maxSharedTurns ?? DEFAULT_MAX_SHARED_TURNS;
  const A = new BattlePlayer(deckA, opts.seedA, 'A');
  const B = new BattlePlayer(deckB, opts.seedB, 'B');
  A.setup();
  B.setup();

  const goesFirstIsA = makeRng(opts.seedA ^ (opts.seedB << 1)).next() < 0.5;
  const order: [BattlePlayer, BattlePlayer] = goesFirstIsA ? [A, B] : [B, A];

  const log: TurnLogEntry[] = [];
  let winner: PlayerLabel | null = null;
  let sharedTurn = 0;

  while (sharedTurn < maxSharedTurns) {
    const active = order[sharedTurn % 2];
    const other = active === A ? B : A;
    sharedTurn++;
    const skipResources = sharedTurn === 1; // only the very first turn of the whole game

    active.startTurn(skipResources);
    active.develop();

    if (!skipResources && other.active) {
      const pick = active.chooseAttack();
      if (pick) {
        const attackerType = active.active?.card.types?.[0];
        const weakness = attackerType && other.active.card.weakness === attackerType ? 20 : 0;
        const benchPing = active.bench.reduce((s, b) => s + abilityPingDamage(b.card), 0);
        const dmg = pick.estimate.toActive + weakness + benchPing;
        if (opts.keepLog) {
          log.push({
            turn: sharedTurn,
            actor: active.label,
            text: `${active.active?.card.name} utilise ${pick.attack.name} → ${dmg.toFixed(0)} dégâts sur ${other.active.card.name}`,
          });
        }
        const koCard = other.takeActiveDamage(dmg);
        if (koCard) {
          const pts = koPoints(koCard);
          active.points = Math.min(3, active.points + pts);
          if (opts.keepLog) {
            log.push({ turn: sharedTurn, actor: active.label, text: `KO ${koCard.name} (+${pts} pt${pts > 1 ? 's' : ''})` });
          }
          if (active.points >= 3) {
            winner = active.label;
            break;
          }
          if (!other.promoteAfterKO()) {
            winner = active.label; // opponent has nothing left to promote
            break;
          }
        }
      }
    }

    if (A.points >= 3) {
      winner = 'A';
      break;
    }
    if (B.points >= 3) {
      winner = 'B';
      break;
    }
  }

  return { winner, pointsA: A.points, pointsB: B.points, turns: sharedTurn, log };
}

export interface BattleAggregate {
  games: number;
  winsA: number;
  winsB: number;
  draws: number;
  winRateA: number;
  winRateB: number;
  drawRate: number;
  avgTurns: number;
  sampleLog: TurnLogEntry[];
}

export interface BattleSetOptions {
  iterations?: number;
  seed?: number;
  maxSharedTurns?: number;
  onProgress?: (done: number, total: number) => void;
}

export function runBattleSet(deckA: Deck, deckB: Deck, opts: BattleSetOptions = {}): BattleAggregate {
  const iterations = opts.iterations ?? 500;
  const baseSeed = opts.seed ?? 0x9e3779b9;
  const progressEvery = Math.max(1, Math.floor(iterations / 50));

  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let turnSum = 0;
  let sampleLog: TurnLogEntry[] = [];

  for (let i = 0; i < iterations; i++) {
    const keepLog = i === 0;
    const r = runBattle(deckA, deckB, {
      seedA: baseSeed + i * 2654435761,
      seedB: baseSeed + i * 40503 + 7,
      maxSharedTurns: opts.maxSharedTurns,
      keepLog,
    });
    if (r.winner === 'A') winsA++;
    else if (r.winner === 'B') winsB++;
    else draws++;
    turnSum += r.turns;
    if (keepLog) sampleLog = r.log;
    if (opts.onProgress && i % progressEvery === 0) opts.onProgress(i, iterations);
  }
  if (opts.onProgress) opts.onProgress(iterations, iterations);

  return {
    games: iterations,
    winsA,
    winsB,
    draws,
    winRateA: winsA / iterations,
    winRateB: winsB / iterations,
    drawRate: draws / iterations,
    avgTurns: turnSum / iterations,
    sampleLog,
  };
}
