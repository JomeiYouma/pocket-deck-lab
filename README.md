# Pocket Deck Lab

Analyse et notation objective de decks **Pokémon TCG Pocket**.

- Base de cartes bundlée, générée depuis l'API interne de [Limitless TCG](https://pocket.limitlesstcg.com)
  (`/api/dm`) — toutes les extensions, à jour.
- **Consistance / solidité** : probabilité de piocher/enchaîner ce qu'il faut pour
  dérouler son plan de jeu (analytique hypergéométrique + simulation Monte-Carlo goldfish).
- Autres métriques : **vitesse** — deux modes, *attaquant fort* (tours pour poser
  l'attaquant prêt au poste actif) ou *banc complet* (attaquant évolué + banc plein
  évolué), lissée par la complétion du banc — **énergie**, **résilience**
  (redondance / brick), **sortie de dégâts** (moyenne des dégâts/tour, toutes
  sources, entre le 1ᵉʳ Pokémon évolué et le banc complet évolué).
- Score global 0–100 + note, chaque sous-score détaillé et **inspectable** (voir [DESIGN.md](DESIGN.md)).

## Démarrer

```bash
npm install
npm run dev      # http://localhost:5173
```

### Pages

- **Decks** (`/`) — galerie de decks : méta Limitless, exemples, tes decks. Bouton
  **Sync Limitless** pour récupérer les archétypes méta actuels. Clic sur un deck →
  analyse.
- **Builder** (`/build/:id`) — construction visuelle : recherche + filtres
  (catégorie, type, extension, ex), clic pour ajouter (max 2 par nom, 20 cartes),
  Zone Énergie, compteur `X / 20`, compteur de couverture
  *« N cartes uniques dans l'app (M impressions) »*, validation en direct.
- **Analyse** (`/deck/:id`) — plan de jeu éditable + score (voir [DESIGN.md](DESIGN.md)).
- **Classement** (`/ranking`) — lance la simulation sur tous les decks conformes
  et les classe ; les métriques prises en compte dans le score total sont
  activables/désactivables à la volée (re-tri instantané, sans relancer la simu).
- **Versus** (`/versus`) — fait s'affronter deux decks en vraies parties
  simulées (dégâts, faiblesse, KO, points, promotion, victoire/nul) : taux de
  victoire, durée moyenne, et le déroulé complet d'une partie témoin.

### Sync des decks méta (Limitless)

- **Bouton « Sync Limitless »** : marche uniquement sous `npm run dev` (un endpoint
  du serveur de dev scrape `play.limitlesstcg.com/decks?game=POCKET` côté serveur —
  Limitless n'a pas d'API publique, donc c'est du *best effort* sur le HTML).
- **En build statique** : `npm run sync-decks` régénère `src/data/metaDecks.json`,
  chargé comme liste par défaut.

> Les cartes et le méta viennent tous deux de Limitless, donc les decks
> synchronisés se résolvent entièrement. Après une nouvelle extension, relance
> `npm run fetch-cards` pour rafraîchir `src/data/pocket-cards.json`.

### Format de liste (import texte / builder)

```
Name: Mon deck
Energy: Fire

# Pokémon
2 Charmander
2 Charizard ex A2b-010

# Trainer
2 Professor's Research
```

Le nom seul suffit ; l'id `A2b-010` lève l'ambiguïté entre réimpressions. Les
lignes `Name:` et `Energy:` sont optionnelles (types d'énergie déduits sinon).

## Scripts

```bash
npm run test          # tests unitaires (hypergéométrique + simulateur)
npm run build         # typecheck + build de prod
npm run fetch-cards   # régénère src/data/pocket-cards.json + src/data/evolutions.json depuis Limitless
npm run sync-decks    # régénère src/data/metaDecks.json depuis Limitless
```

## Architecture

```
src/
  model/        cartes & deck normalisés, règles (20 cartes, max 2, banc 3…)
  data/         pool de cartes bundlé (pocket-cards.json), parseur de liste,
                client Limitless (méta), decks sauvegardés (localStorage)
  state/        store des decks (React context)
  engine/
    hypergeometric.ts   lois exactes (table de log-factorielles)
    analytic.ts         P(étape à temps) par tour
    plan.ts             détection attaquant / ligne / moteur, plan auto
    sim/                simulateur goldfish + combat Versus + accélération d'énergie + Monte-Carlo
    metrics/score.ts    5 sous-scores + score global + confiance
    runAnalysis.ts      analyse solo dans un Web Worker (fallback synchrone)
    runBattleAnalysis.ts combat Versus dans un Web Worker (fallback synchrone)
  pages/        HomePage · RankingPage · VersusPage · BuilderPage · AnalyzePage
  ui/           widgets, CardBrowser, EnergyChips…
  App.tsx       routing (HashRouter) + layout
scripts/        fetch-cards · sync-decks · limitless-scrape
vite.config.ts  + endpoint dev /api/limitless/meta
```

## État

v0. Le moteur tourne de bout en bout, les probabilités sont testées. Les
constantes de scoring ne sont **pas** calibrées sur des données de winrate, et
l'accélération d'énergie n'est qu'approximée — voir la section « Limites connues »
de [DESIGN.md](DESIGN.md). Le score affiche sa propre **confiance**.
