# Pocket Deck Lab

Objective analysis and scoring of **Pokémon TCG Pocket** decks.

The interface is in French.

## Features

- Bundled card database, generated from the internal API of
  [Limitless TCG](https://pocket.limitlesstcg.com) (`/api/dm`): every
  expansion, up to date.
- **Consistency**: probability of drawing and chaining what the deck needs to
  run its game plan (exact hypergeometric maths + "goldfish" Monte Carlo
  simulation).
- Other metrics: **speed** in two modes, *stronger attacker* (turns to get the
  ready attacker into the Active Spot) or *full bench* (evolved attacker + full,
  evolved Bench), smoothed by Bench completion; **energy**; **resilience**
  (redundancy / bricks); **damage output** (mean damage per turn, every source,
  between the first evolved Pokémon and the fully evolved full Bench).
- Overall 0–100 score and grade, with every sub-score detailed and
  **inspectable** (see [DESIGN.md](DESIGN.md)).

## Pages

The app uses a hash router, so the routes below are served as `#/…`.

- **Decks** (`/`): deck gallery with the Limitless meta, sample decks and your
  own decks. The **Sync Limitless** button fetches the current meta
  archetypes. Click a deck to analyse it.
- **Builder** (`/build/:id`): visual deck building with search and filters
  (category, type, expansion, ex), click to add (max 2 per name, 20 cards),
  Energy Zone, `X / 20` counter, coverage counter (unique cards and prints in
  the app), live validation.
- **Analysis** (`/deck/:id`): editable game plan and score (see
  [DESIGN.md](DESIGN.md)).
- **Ranking** (`/ranking`): runs the simulation on every valid deck and ranks
  them; the metrics included in the total score can be toggled on the fly
  (instant re-sort, no new simulation).
- **Versus** (`/versus`): pits two decks against each other in fully simulated
  games (damage, Weakness, KOs, points, promotion, win/draw): win rate, mean
  game length, and the full log of one sample game.

## Run locally

```bash
npm install
npm run dev           # http://localhost:5173
npm run build         # typecheck + production build in dist/
npm run preview       # serve the production build
npm run test          # unit tests (hypergeometric maths + simulator)
npm run fetch-cards   # regenerate src/data/pocket-cards.json + src/data/evolutions.json from Limitless
npm run sync-decks    # regenerate src/data/metaDecks.json from Limitless
```

### Syncing the meta decks (Limitless)

- **"Sync Limitless" button**: only works under `npm run dev`. A dev-server
  endpoint scrapes `play.limitlesstcg.com/decks?game=POCKET` on the server
  side. Limitless has no public API, so this is best effort on the HTML.
- **Static build**: `npm run sync-decks` regenerates `src/data/metaDecks.json`,
  loaded as the default list.

> Cards and meta both come from Limitless, so synced decks resolve fully.
> After a new expansion, run `npm run fetch-cards` again to refresh
> `src/data/pocket-cards.json`.

### Deck list format (text import / builder)

```
Name: My deck
Energy: Fire

# Pokémon
2 Charmander
2 Charizard ex A2b-010

# Trainer
2 Professor's Research
```

The name alone is enough; the `A2b-010` id disambiguates reprints. The `Name:`
and `Energy:` lines are optional (Energy types are inferred otherwise).

## Architecture

```
src/
  model/        normalised cards & deck, rules (20 cards, max 2, Bench of 3…)
  data/         bundled card pool (pocket-cards.json), list parser,
                Limitless client (meta), saved decks (localStorage)
  state/        deck store (React context)
  engine/
    hypergeometric.ts    exact distributions (log-factorial table)
    analytic.ts          P(step on time) per turn
    plan.ts              attacker / line / engine detection, automatic plan
    sim/                 goldfish simulator + Versus battles + energy acceleration + Monte Carlo
    metrics/score.ts     5 sub-scores + overall score + confidence
    runAnalysis.ts       solo analysis in a Web Worker (synchronous fallback)
    runBattleAnalysis.ts Versus battle in a Web Worker (synchronous fallback)
  pages/        HomePage · RankingPage · VersusPage · BuilderPage · AnalyzePage
  ui/           widgets, CardBrowser, EnergyChips…
  App.tsx       routing (HashRouter) + layout
scripts/        fetch-cards · sync-decks · limitless-scrape
vite.config.ts  + dev endpoint /api/limitless/meta
```

## Stack

React 19 · TypeScript · Vite · React Router · Vitest · Web Workers.

## Status

v0. The engine runs end to end and the probabilities are tested. The scoring
constants are **not** calibrated on win-rate data, and energy acceleration is
only approximated; see the known limits in [DESIGN.md](DESIGN.md). The score
displays its own **confidence**.

## Context

Personal project.
