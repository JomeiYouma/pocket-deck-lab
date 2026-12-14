# Pocket Deck Lab — evaluation model

This document describes **exactly** what each metric measures, the formulas, the
constants, and the known assumptions / limits. Everything is designed to be
inspectable and recalibrated; nothing is a black box.

## 1. PTCG Pocket rules encoded

| Rule | Value | Encoded in |
|---|---|---|
| Deck size | 20 | `DECK_SIZE`, `validateDeck` |
| Max copies **per exact name** | 2 (reprints merge, "Pikachu" ≠ "Pikachu ex") | `validateDeck` (key `card.name`) |
| Opening hand | 5, **with ≥ 1 Basic Pokémon guaranteed** (reshuffle with no penalty) | sim: reshuffle; analytic: conditioning |
| Max hand | 10: the draw is skipped at 10, draw abilities cannot be used | `MAX_HAND`, `drawN` |
| Bench | 3 | `BENCH_SIZE` |
| Points to win | 3 · **regular KO = 1, ex = 2, Mega ex = 3** | `koPoints()` |
| Player 1, turn 1 | **no draw**, **no Energy** from the Zone; may play Supporter/Item; cannot evolve | `skipResources` |
| Player 2, turn 1 | draw + Energy; cannot evolve | — |
| Evolution | never on a player's 1st turn nor on the turn the Pokémon comes into play; once per Pokémon per turn | `evolveMainLine`, `formSince` |
| Retreat | once per turn, Energy discarded = retreat cost (the Pokémon keeps the rest) | `promoteAttacker` |
| Supporter / Item | 1 Supporter per turn; unlimited Items | `supporterPlayedThisTurn`, `playItems` |
| Energy Zone | 1 to 3 types; 1 Energy per turn, **does not stack** (lost if not attached) | `wastedEnergy` |
| Weakness | +20 (not ×2), no resistance | not relevant (no opponent) |
| End of game | 3 points, **or a draw at turn 30** (versus) / 50 (solo); **no deck-out loss** | "clock" note; the sim stops at `MAX_TURN`=10 |
| Draw | simultaneous KO / both reach 3 points at once → draw if both can promote | out of scope (no opponent) |

> Special Conditions (Poison 10, Burn 20 + coin flip, Asleep, Paralysis for 1
> turn, Confusion) are only inflicted by the opponent, so they are out of scope
> for the solo goldfish.

## 2. Computation layers

### 2.1 Analytic (hypergeometric) — `src/engine/analytic.ts`

For each plan step, compute `P(at least need copies among K outs)` within the
first `cardsSeen(turn)` cards:

```
cardsSeen(turn, onThePlay) = 5 + (onThePlay ? turn - 1 : turn)   // capped at 20
```

The result is averaged 50/50 between going first and going second (coin flip).
Since the "rules" revision, the probability is **conditioned on the Basic
guarantee** (≈ "≥ 1 Basic among the cards seen", which the real guarantee
implies). This raises the "play the Basic" steps on turn 1 for decks low on
Basics, and changes almost nothing after turn 2.

- `hyperAtLeast(N, K, draw, atLeast)`: exact sum of the hypergeometric
  distribution, computed from a log-factorial table (numerically safe up to N=128).
- `multiHyper(categorySizes, draw, predicate)`: exact multivariate
  hypergeometric by enumeration (used for the "≥ 1 Basic" guarantee).

**Limit**: the analytic layer measures "having the card in hand", not "having
been able to use it". It ignores Poké Ball, evolution and Energy. This is on
purpose: the gap with the simulation is itself a signal.

### 2.2 "Goldfish" Monte Carlo simulation — `src/engine/sim/`

Solo game (no opponent), `N` games (default 20,000), half going first and half
going second. Each game:

1. Shuffle, draw 5, reshuffle while there is no Basic (counts the mulligans).
2. Choose the Active: Basic of the main line > best attacker > first Basic.
3. Turn loop (default 8 turns):
   - draw (except on the first turn of the player going first),
   - Energy from the Zone (same),
   - **greedy policy**: evolve the main line → Supporter (1 per turn, the
     biggest draw first) → useful Items (tutors, draw) → evolve again → fill the
     Bench → attach Energy to the attacker → acceleration engines (see §3),
   - record the steps reached and the turn the attacker becomes **operational**
     = in play, evolved, able to pay for its **first attack that deals damage**.

**Effect registry** (`effects.ts`), cards actually modelled:
- `Professor's Research` / `Professor Oak` → draw 2; `Iono` → draw 3
- `Poké Ball` / `Great Ball` / `Nest Ball` → tutor (Basic / Pokémon) to hand
- `Pokémon Communication` → swaps a Pokémon in hand for a **random** Pokémon from the deck
- `Misty` → flip until tails, +1 Energy per heads on the attacker (EV 1)
- `Mythical Slab` → draws the top card if it is a Psychic Pokémon, otherwise buries it
- `Dawn` / `Lt. Surge` → moves Energy from the Bench to the attacker **if it is Active**
- `Rare Candy` → evolves Basic → Stage 2 directly (handled by the evolution logic, `goldfish.ts`)
- Generic heuristics: `draw N cards`, `draw a card`, "put … Pokémon from your deck into your hand"

**Counting gaps**: a card is ignored with no penalty when it does nothing in
solo play (disruption, healing, +damage, retreat cost; `isGoldfishNoop`). It
only increments `meanUnmodeled` (and lowers the confidence) when its text
contains an unhandled consistency verb (draw/search/Energy/evolution).

**Attacker placement**: as soon as the line is complete, the simulation
retreats the Active (Energy discarded = retreat cost) to put the main attacker
in the Active Spot; this is required for Stoke, Dawn, Lt. Surge, Inferno Dance.

**Bench evolution**: the simulation evolves **every** card in play whose
evolution it holds in hand (main line first), not only the attacker; the
"fully evolved full Bench" goal (§4.1) depends on it.

### 2.3 Damage model — `src/engine/sim/damage.ts`

Every turn, after its actions, the simulation estimates the deck's **damage
output**: it takes the best attacker in play that can pay for an attack and
computes an **expected value** of damage (Active + spread on the opponent's
Bench), with `compileAttack(attack)` cached per attack.

Clauses recognised by regex on the attack text (all as expected values):

| Clause | Model |
|---|---|
| `Flip N coins … D damage for each heads` | `+ N·0.5·D` |
| `Flip a coin. If heads … D more damage` | `+ 0.5·D` |
| `Flip a coin. If tails, this attack does nothing` | `× 0.5` |
| `Flip a coin until tails … D for each heads` | `+ D` (EV of heads = 1) |
| `D more damage for each of your Benched Pokémon` (Altaria) | `+ D · ownBench` |
| `D more damage for each Evolution Pokémon on your Bench` | `+ D · evolvedOnBench` |
| `D damage for each of your Benched [X] Pokémon` | `+ D · benchOfType(X)` |
| `D more damage for each [X] Energy / Energy attached to this Pokémon` | `+ D · attachedEnergy` |
| `If this Pokémon has at least K extra [X] Energy … D more` | `+ D · min(1, extra/K)` |
| `If you played a Supporter/Item this turn … D more` | `+ D` if played, otherwise `+ 0.55·D` / `+ 0.6·D` |
| `If this Pokémon moved from your Bench to the Active Spot … D more` | `+ D` if promoted this turn |
| `If <Name> is in your discard pile … D more` | `+ D` if present, otherwise `+ 0.3·D` |
| `If a Stadium is in play / has a Pokémon Tool … D more` | `+ D` if the deck plays one |
| `also does D damage to each of your opponent's Benched Pokémon` | bench `+= D · 3` |
| `also does D damage to N of your opponent's Benched Pokémon` | bench `+= D · min(N, 3)` |
| `N of your opponent's Pokémon chosen at random K times … D damage` | bench `+= D · K` |
| `This Pokémon also does D damage to itself` | recoil `+= D` (recorded, no KO) |
| `Discard all / N [X] Energy from this Pokémon` | **cadence**: the Energy is removed after the attack, so the attacker recharges before attacking again |

Clauses that depend on the opponent's board (`your opponent's … ex / Energy /
Benched / damage`) are resolved against **fixed assumptions** (`OPP`: Bench of
3, 2 Energy on the Active, 45% chance of an ex, retreat 1). As soon as such a
clause counts, `damageUsesOpponentAssumptions` becomes true and the
**confidence drops by 0.10**.

## 3. Energy acceleration (approximation)

`detectAccel()` detects by regex:
- **self-charge** (Stoke): `take (\d+) … energy from your energy zone and attach … to this pokémon` → the attacker, if **Active**, charges N per turn.
- **coin flip** (Inferno Dance): `flip (\d+) coins … for each heads … energy` → binomial(N, 0.5) Energy per turn on the attacker if a provider is in play.
- **ability** (Psy Shadow): `once during your turn … attach … energy from your energy zone` → +1 per turn.

This is **rough**: no handling of the Bench, of target types, of the provider
having to be Active, etc. As soon as a deck depends on it, the **score
confidence is reduced by 0.25** and a note says so.

## 4. Sub-scores (`src/engine/metrics/score.ts`)

All clamped to 0–100. Explicit constants, to be recalibrated with ladder data.

### 4.1 Speed — two modes + smoothing by Bench completion

`runMonteCarlo` **always** computes both modes; the score keeps one
(`speedMode`, default `stronger-attacker`, chosen in the analysis UI).

| Mode | Goal reached when… |
|---|---|
| **Stronger attacker** (`stronger-attacker`) | the main attacker is **in the Active Spot**, in its final form, and can pay for an attack that deals damage |
| **Full Bench** (`full-bench`) | main attacker evolved + **full Bench (3)** + **every** card in play that has an evolution in the deck is in its final form |

For each game and each turn, a **progress fraction 0–1** towards the goal is
recorded (line piece in play 0.3 → evolved 0.6 → Active 0.8 → Active + payable
attack 1; for the Bench: 0.4 attacker + 0.3 filling + 0.3 maxed evolutions).
`smoothedProgress` = mean of this fraction over every turn and every game, so a
game that benches 2 + evolves 1 **early** and then completes 5 turns later
scores better than one that does everything on the last turn, for the same
goal turn.

`Speed = 100 · (0.6 · smoothedProgress + 0.4 · exp(−0.45·max(0, meanTurn−2))·(1−neverRate))`

### 4.2 Brick (`src/engine/sim/montecarlo.ts`)

A turn counts as **developed** if, on that turn, the player could do at least
one of: bench a Pokémon · evolve a Pokémon · promote the attacker · attach
Energy to the attacker · attack · hold a card in hand that **slows the
opponent down** (`isDisruption`) · complete a plan step.

- **If the mode's goal is reached** in the game → **no brick at all** for that
  game.
- Otherwise, `brickTurn` = **first dead turn** (none of these actions possible).
  A game that keeps developing without ever assembling the win condition is
  *slow*, **not a brick** (it shows in Speed / `neverRate`).
- `brick.rate` = share of games with a dead turn; `brick.meanTurn` = mean brick
  turn over those games.

### 4.3 Damage output

Mean, over the games that have an attacker in its final form, of the **mean
damage per turn** (Active + Bench, every source as an expected value, §2.3)
between:
- **start**: `firstFullEvoTurn` (1st fully evolved Pokémon in play; for a deck
  of Basic attackers: the turn the attacker can hit), and
- **end**: `benchFullEvolvedTurn` (fully evolved full Bench) or `MAX_TURN`.

`Damage output = 100 · min(1, damage_per_turn / 150)`.
The **3-point clock** = `goalTurn + 3·⌈120 / damage_per_turn⌉` (a note is shown if > 18).

### 4.4 Summary table

| Score | Formula (summary) |
|---|---|
| **Consistency** | `0.5 × analytic + 0.5 × (mean share of steps reached on time in simulation) × 100` |
| **Speed** | §4.1 |
| **Energy** | `100 − 16 · max(0, cheapestAttackCost − 2) + (accel ? 10 : 0) − 6 · wastedEnergy/game` |
| **Resilience** | `redundancy + (recovery ? 8 : 0) − 14·brick.rate − 7·(koPoints(attacker) − 1) − 1.5·max(0, pointsConceded − 3)` · redundancy: 1 out→22, 2→48, 3→68, 4→82, 5→92, 6+→100 |
| **Damage output** | §4.3 |

**Overall score** = weighted mean, default weights:
`consistency 0.32 · speed 0.22 · energy 0.14 · resilience 0.16 · output 0.16`.

**Grade**: S ≥ 85, A ≥ 72, B ≥ 58, C ≥ 44, D otherwise.

**Confidence** = `1 − min(0.5, unmodeledCards/6) − (no attacker ? 0.3 : 0) − (unmodeled accel ? 0.25 : 0) − (damage scaling on the opponent ? 0.1 : 0) − (iterations < 5000 ? 0.1 : 0)`.

## 5. Automatic game plan (`src/engine/plan.ts`)

1. **Main attacker** = the Pokémon with the highest `max damage × 1000 + (top of an evolution line built in the deck ? 60000 : 0) + HP − cost × 20`.
2. Generated steps: play the line's Basic (T1), Stage 1 (T2), Stage 2 (T3),
   otherwise "attacker charged" (T = cost + 1); plus "draw/search access" (T2)
   if the deck contains draw Supporters/Items.
3. The user adjusts the target turn and the weight (weight 0 = step ignored).

## 6. Known limits / TODO

- No opponent: ignores disruption (Sabrina, Cyrus…), forced switching, Special
  Conditions, Weakness, and the real points race (the turn-30 draw is only a
  *note*). Disruption still counts **against bricks** (§4.2): holding such a
  card in hand = not a dead turn.
- Energy acceleration is approximated (§3); the biggest source of inaccuracy.
- Damage output (§2.3): expected value from the attack text only. Clauses
  scaling on the opponent's board are resolved against fixed assumptions;
  Weakness (+20) and complex damage abilities are not modelled. Only one attack
  per turn is counted (the best payable one) + ability pings from the Bench.
  **Coverage audit (`src/engine/sim/damage.ts`)**: of the ~160 Pokémon attacks
  whose text scales or varies, ~124 are recognised (own Bench, Energy on the
  attacker / the opponent's Active / the opponent's board, coin flips as
  expected values, discard per card/type, snipe on the opponent's Bench, hand
  size…). Deliberately left unmodelled: recoil damage (does not affect the
  offensive output, only resilience, which does not use it today), effects that
  depend on the game history (points scored, KOs taken this match; the
  goldfish tracks no game state), scaling on the exact number of cards revealed
  from the top of the deck / in the opponent's deck, and a handful of strictly
  name-based cases ("Benched Nidoking", "Tandemaus and Maushold"). The analysis
  page now shows **"Attaque la plus forte : N imprimés, jusqu'à ~M plateau
  développé"** (strongest attack: N printed, up to ~M on a developed board) so
  that a scaling attacker does not look capped at its printed number.
- Max hand 10: drawing stops at 10 (the extra cards stay in the deck) instead of
  "draw then discard the excess"; slightly favourable to the deck.
- `countAccess` in the simulation counts "in hand + discard + in play": a card
  in the Active Spot counts as "access", which slightly inflates the "play X"
  steps.
- Sub-score constants are not calibrated empirically (no win-rate data).
- Card data = Limitless internal API (`pocket.limitlesstcg.com/api/dm`),
  bundled in `src/data/pocket-cards.json` (one entry per print; `dataId` = game
  identity, shared between reprints but not between two cards with the same
  name). The builder deduplicates by `dataId`; the "max 2" rule is per name.
  `evolveFrom` is scraped from the card pages' HTML. `npm run fetch-cards`
  refreshes it.
- ex / Mega ex detection: `special` tag (`ex`, `mega`) → `koPoints()` 1 / 2 / 3.
- PTCG Pocket deck codes / QR codes: non-public format, not implemented (import
  by list only).

## 7. Versus battles (`src/engine/sim/battle.ts`)

Unlike the goldfish (§2, a single deck, no opponent), **Versus** mode really
pits two decks against each other: each player applies the same greedy policy
as the goldfish (evolve → Supporter → Items → develop the Bench → bring in the
main attacker → attach Energy), then the Active attacks the opponent's Active
with its best payable attack (expected value from `damage.ts`, §2.3).

- **Damage** = attack estimate + **real Weakness** (+20 if the attacker's type
  matches the defender's printed Weakness, known here unlike in the goldfish) +
  ability pings from the Bench.
- **KO**: accumulated damage ≥ HP → the card is discarded, the attacker scores
  `koPoints()` points (1/2/3), the defender brings in the best Pokémon from its
  Bench (`benchPriority`, same heuristic as the goldfish) or **loses** if it has
  no Bench left.
- **End of game**: 3 points, or a draw at the turn limit (30 shared turns, the
  real "versus" rule, §1).
- First player decided by a coin flip per game; alternating order.
- `runBattleSet` aggregates N games (half of the seeds shuffled independently
  per side) → A/B win rates, draw rate, mean length, and the full log of one
  sample game (`sampleLog`) shown in the UI for inspectability.
- Runs in a Web Worker (`battleWorker.ts` / `runBattleAnalysis.ts`), same
  mechanism as the solo analysis.

**Accepted limits (v1)**: no Special Conditions (Poison/Burn/Asleep/Paralysis/
Confusion, inflicted by the opponent, never modelled); no voluntary retreat
beyond "bring in my main attacker once ready"; Energy acceleration (Stoke,
Inferno Dance, abilities) is **not** simulated in battles (it is in the
goldfish), so a deck that relies on it looks slower here; damage clauses that
scale on the opponent's board (§2.3) still use the neutral `OPP` assumptions,
not the opponent's real state even though it is available. A possible later
improvement: pass the real `other` Bench/Energy/ex to `DamageContext`.
