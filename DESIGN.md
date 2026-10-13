# Pocket Deck Lab — modèle d'évaluation

Ce document décrit **exactement** ce que chaque métrique mesure, les formules, les
constantes, et les hypothèses / limites connues. Tout est conçu pour être
inspectable et recalibrable — rien n'est une boîte noire.

## 1. Règles de PTCG Pocket encodées

| Règle | Valeur | Encodée |
|---|---|---|
| Taille du deck | 20 | `DECK_SIZE`, `validateDeck` |
| Max exemplaires **par nom exact** | 2 (les réimpressions fusionnent, « Pikachu » ≠ « Pikachu ex ») | `validateDeck` (clé `card.name`) |
| Main de départ | 5, **avec ≥ 1 Pokémon de base garanti** (remélange sans pénalité) | sim : reshuffle ; analytique : conditionnement |
| Main max | 10 — pioche sautée à 10, talents de pioche inutilisables | `MAX_HAND`, `drawN` |
| Banc | 3 | `BENCH_SIZE` |
| Points pour gagner | 3 · **KO normal = 1, ex = 2, ex Méga = 3** | `koPoints()` |
| Joueur 1, tour 1 | **ne pioche pas**, **pas d'énergie** de la Zone ; peut jouer Supporter/Item ; ne peut pas évoluer | `skipResources` |
| Joueur 2, tour 1 | pioche + énergie ; ne peut pas évoluer | — |
| Évolution | jamais au 1ᵉʳ tour d'un joueur ni le tour où le Pokémon entre en jeu ; 1×/Pokémon/tour | `evolveMainLine`, `formSince` |
| Retraite | 1×/tour, défausse d'énergie = coût de retraite (le Pokémon garde le reste) | `promoteAttacker` |
| Supporter / Item | 1 Supporter / tour ; Items illimités | `supporterPlayedThisTurn`, `playItems` |
| Zone Énergie | 1 à 3 types ; 1 énergie/tour, **non cumulable** (perdue si non attachée) | `wastedEnergy` |
| Faiblesse | +20 (pas ×2), pas de résistance | non pertinent (pas d'adversaire) |
| Fin de partie | 3 points, **ou nul au tour 30** (versus) / 50 (solo) ; **pas de defeat par deck-out** | note « horloge » ; sim borne à `MAX_TURN`=10 |
| Nul | KO simultané / 3 points atteints en même temps → nul si les deux peuvent promouvoir | hors périmètre (pas d'adversaire) |

> Statuts (Poison 10, Brûlure 20 + pile, Sommeil, Paralysie 1 tour, Confusion) :
> infligés uniquement par l'adversaire → hors périmètre du goldfish solo.

## 2. Couches de calcul

### 2.1 Analytique (hypergéométrique) — `src/engine/analytic.ts`

Pour chaque étape du plan, on calcule `P(avoir ≥ need copies parmi K outs)` dans
les `cardsSeen(turn)` premières cartes :

```
cardsSeen(turn, onThePlay) = 5 + (onThePlay ? turn - 1 : turn)   // borné à 20
```

Résultat moyenné 50/50 entre « je commence » et « je suis deuxième » (pile ou face).
Depuis la révision « règles », la probabilité est **conditionnée à la garantie
basique** (≈ « ≥ 1 basique parmi les cartes vues », que la vraie garantie
implique) — ce qui remonte les étapes « poser le basique » au tour 1 pour les
decks pauvres en basiques, et ne change quasi rien au-delà du tour 2.

- `hyperAtLeast(N, K, draw, atLeast)` : somme exacte de la loi hypergéométrique,
  calculée via une table de log-factorielles (sûr numériquement jusqu'à N=128).
- `multiHyper(categorySizes, draw, predicate)` : hypergéométrique multivarié
  exact par énumération (utilisé pour la garantie « ≥ 1 basique »).

**Limite** : l'analytique mesure « avoir la carte en main », pas « avoir pu
l'utiliser ». Il ignore Poké Ball, l'évolution, l'énergie. C'est voulu — l'écart
avec la simulation est lui-même un signal.

### 2.2 Simulation Monte-Carlo « goldfish » — `src/engine/sim/`

Partie en solitaire (pas d'adversaire), `N` parties (défaut 20 000), moitié en
premier / moitié en second. Chaque partie :

1. Mélange, pioche 5, remélange tant qu'aucun basique (compte les mulligans).
2. Choix de l'actif : basique de la ligne principale > meilleur attaquant > 1er basique.
3. Boucle de tours (défaut 8 tours) :
   - pioche (sauf 1er tour du joueur qui commence),
   - énergie de la Zone (idem),
   - **politique gloutonne** : évoluer la ligne principale → Supporter (1/tour,
     priorité à la plus grosse pioche) → Items utiles (tuteurs, pioche) →
     re-évoluer → remplir le banc → attacher l'énergie sur l'attaquant → moteurs
     d'accélération (voir §3),
   - enregistrement des étapes atteintes et du tour où l'attaquant devient
     **opérationnel** = en jeu, évolué, capable de payer sa **première attaque
     qui inflige des dégâts**.

**Registre d'effets** (`effects.ts`) — cartes réellement modélisées :
- `Professor's Research` / `Professor Oak` → pioche 2 ; `Iono` → pioche 3
- `Poké Ball` / `Great Ball` / `Nest Ball` → tuteur (basique / Pokémon) vers la main
- `Pokémon Communication` → échange un Pokémon de la main contre un Pokémon **aléatoire** du deck
- `Misty` → pile jusqu'à face, +1 énergie/face sur l'attaquant (EV 1)
- `Mythical Slab` → pioche la carte du dessus si c'est un Pokémon Psy, sinon l'enterre
- `Dawn` / `Lt. Surge` → consolidation d'énergie du banc vers l'attaquant **s'il est Actif**
- `Rare Candy` → évolution directe Base → Stage 2 (géré par la logique d'évolution, `goldfish.ts`)
- Heuristiques génériques : `draw N cards`, `draw a card`, « put … Pokémon from your deck into your hand »

**Comptage des lacunes** : une carte est ignorée sans pénalité si elle ne fait
rien en solo (disruption, soin, +dégâts, coût de retraite — `isGoldfishNoop`).
Elle n'incrémente `meanUnmodeled` (et ne baisse la confiance) que si son texte
contient un verbe de consistance (pioche/recherche/énergie/évolution) non traité.

**Placement de l'attaquant** : dès que la ligne est complète, la simulation fait
retraiter l'Actif (défausse d'énergie = coût de retraite) pour mettre l'attaquant
principal au poste Actif — nécessaire pour Stoke, Dawn, Lt. Surge, Inferno Dance.

**Évolution du banc** : la simulation évolue **toute** carte en jeu dont elle tient
l'évolution en main (ligne principale d'abord), pas seulement l'attaquant — le but
« banc complet évolué » (§4.1) en dépend.

### 2.3 Modèle de dégâts — `src/engine/sim/damage.ts`

À chaque tour, après ses actions, la simulation estime la **sortie de dégâts** du
deck : elle prend le meilleur attaquant en jeu qui peut payer une attaque et
calcule une **espérance** de dégâts (Actif + éclaboussures sur le banc adverse),
`compileAttack(attack)` étant mis en cache par attaque.

Clauses reconnues par regex sur le texte d'attaque (toutes en espérance) :

| Clause | Modèle |
|---|---|
| `Flip N coins … D damage for each heads` | `+ N·0,5·D` |
| `Flip a coin. If heads … D more damage` | `+ 0,5·D` |
| `Flip a coin. If tails, this attack does nothing` | `× 0,5` |
| `Flip a coin until tails … D for each heads` | `+ D` (EV faces = 1) |
| `D more damage for each of your Benched Pokémon` (Altaria) | `+ D · bancPropre` |
| `D more damage for each Evolution Pokémon on your Bench` | `+ D · évoAuBanc` |
| `D damage for each of your Benched [X] Pokémon` | `+ D · bancType(X)` |
| `D more damage for each [X] Energy / Energy attached to this Pokémon` | `+ D · énergieAttachée` |
| `If this Pokémon has at least K extra [X] Energy … D more` | `+ D · min(1, extra/K)` |
| `If you played a Supporter/Item this turn … D more` | `+ D` si joué, sinon `+ 0,55·D` / `+ 0,6·D` |
| `If this Pokémon moved from your Bench to the Active Spot … D more` | `+ D` si promu ce tour |
| `If <Nom> is in your discard pile … D more` | `+ D` si présent, sinon `+ 0,3·D` |
| `If a Stadium is in play / has a Pokémon Tool … D more` | `+ D` si le deck en joue |
| `also does D damage to each of your opponent's Benched Pokémon` | banc `+= D · 3` |
| `also does D damage to N of your opponent's Benched Pokémon` | banc `+= D · min(N, 3)` |
| `N of your opponent's Pokémon chosen at random K times … D damage` | banc `+= D · K` |
| `This Pokémon also does D damage to itself` | recul `+= D` (noté, pas de KO) |
| `Discard all / N [X] Energy from this Pokémon` | **cadence** : l'énergie est retirée après l'attaque → l'attaquant re-charge avant de retaper |

Les clauses qui dépendent du plateau adverse (`your opponent's … ex / Energy /
Benched / damage`) sont résolues contre des **hypothèses fixes** (`OPP` : banc 3,
2 énergies sur l'Actif, 45 % de chances d'ex, retraite 1). Dès qu'une telle
clause compte, `damageUsesOpponentAssumptions` passe à vrai et la **confiance
baisse de 0,10**.

## 3. Accélération d'énergie (approximation)

`detectAccel()` repère par regex :
- **auto-charge** (Stoke) : `take (\d+) … energy from your energy zone and attach … to this pokémon` → l'attaquant, s'il est **actif**, se charge de N/tour.
- **pile ou face** (Inferno Dance) : `flip (\d+) coins … for each heads … energy` → binomiale(N, 0,5) énergies/tour sur l'attaquant si un fournisseur est en jeu.
- **talent** (Psy Shadow) : `once during your turn … attach … energy from your energy zone` → +1/tour.

C'est **grossier** : pas de gestion du banc, des types de cible, du fait que le
fournisseur doit être actif, etc. Dès qu'un deck en dépend, la **confiance du
score est réduite de 0,25** et une note l'indique.

## 4. Sous-scores (`src/engine/metrics/score.ts`)

Tous bornés 0–100. Constantes explicites, à recalibrer avec des données de ladder.

### 4.1 Vitesse — deux modes + lissage par complétion du banc

`runMonteCarlo` calcule **toujours** les deux modes ; le score en retient un
(`speedMode`, défaut `stronger-attacker`, choisi dans l'UI d'analyse).

| Mode | Objectif atteint quand… |
|---|---|
| **Attaquant fort** (`stronger-attacker`) | l'attaquant principal est **au poste Actif**, à sa forme finale, et peut payer une attaque qui fait des dégâts |
| **Banc complet** (`full-bench`) | attaquant principal évolué + **banc plein (3)** + **toute** carte en jeu qui a une évolution dans le deck est à sa forme finale |

Pour chaque partie et chaque tour on enregistre une **fraction de progression
0–1** vers l'objectif (pièce de ligne en jeu 0,3 → évoluée 0,6 → Actif 0,8 →
Actif + attaque payable 1 ; pour le banc : 0,4 attaquant + 0,3 remplissage +
0,3 évolutions maxées). `smoothedProgress` = moyenne de cette fraction sur tous
les tours et toutes les parties → une partie qui monte 2 bench + 1 évo **tôt**
puis complète 5 tours plus tard est mieux notée qu'une qui fait tout au dernier
tour, à tour d'objectif égal.

`Vitesse = 100 · (0,6 · smoothedProgress + 0,4 · exp(−0,45·max(0, tourMoyen−2))·(1−tauxJamais))`

### 4.2 Brick (`src/engine/sim/montecarlo.ts`)

Un tour compte comme **développé** si le joueur a pu, ce tour-là, au moins l'un de :
benc­her un Pokémon · évoluer un Pokémon · promouvoir l'attaquant · attacher de
l'énergie sur l'attaquant · attaquer · tenir en main une carte qui **ralentit
l'adversaire** (`isDisruption`) · valider une étape du plan.

- **Si l'objectif du mode est atteint** dans la partie → **pas de brick du tout**
  pour cette partie.
- Sinon, `brickTurn` = **premier tour mort** (aucune de ces actions possible). Une
  partie qui continue à se développer sans jamais assembler la wincon est
  *lente*, **pas brick** (ça se voit dans Vitesse / `tauxJamais`).
- `brick.rate` = part des parties avec un tour mort ; `brick.meanTurn` = moyenne
  du tour de brick sur ces parties.

### 4.3 Sortie de dégâts

Moyenne, sur les parties ayant un attaquant à forme finale, de la **moyenne des
dégâts par tour** (Actif + banc, toutes sources en espérance — §2.3) entre :
- **début** : `firstFullEvoTurn` (1ᵉʳ Pokémon évolué à forme finale en jeu ; pour
  un deck d'attaquants basiques : le tour où l'attaquant peut taper), et
- **fin** : `benchFullEvolvedTurn` (banc complet évolué) ou `MAX_TURN`.

`Sortie de dégâts = 100 · min(1, dégâts_par_tour / 150)`.
L'**horloge 3 points** = `tourObjectif + 3·⌈120 / dégâts_par_tour⌉` (note si > 18).

### 4.4 Tableau récapitulatif

| Score | Formule (résumé) |
|---|---|
| **Consistance** | `0,5 × analytique + 0,5 × (part moyenne des étapes atteintes à temps en simulation) × 100` |
| **Vitesse** | §4.1 |
| **Énergie** | `100 − 16 · max(0, coûtAttaqueLaMoinsChère − 2) + (accél ? 10 : 0) − 6 · énergieGaspillée/partie` |
| **Résilience** | `redondance + (récupération ? 8 : 0) − 14·brick.rate − 7·(pointsKO(attaquant) − 1) − 1,5·max(0, concessionPoints − 3)` · redondance : 1 out→22, 2→48, 3→68, 4→82, 5→92, 6+→100 |
| **Sortie de dégâts** | §4.3 |

**Score global** = moyenne pondérée, poids par défaut :
`consistance 0,32 · vitesse 0,22 · énergie 0,14 · résilience 0,16 · sortie 0,16`.

**Note** : S ≥ 85, A ≥ 72, B ≥ 58, C ≥ 44, D sinon.

**Confiance** = `1 − min(0,5, cartesNonModélisées/6) − (pas d'attaquant ? 0,3 : 0) − (accél non modélisée ? 0,25 : 0) − (dégâts scalant sur l'adversaire ? 0,1 : 0) − (itérations < 5000 ? 0,1 : 0)`.

## 5. Plan de jeu automatique (`src/engine/plan.ts`)

1. **Attaquant principal** = Pokémon avec `dégâts max × 1000 + (sommet d'une ligne d'évolution construite dans le deck ? 60000 : 0) + PV − coût × 20`.
2. Étapes générées : poser le basique de la ligne (T1), Stage 1 (T2), Stage 2 (T3),
   sinon « attaquant chargé » (T = coût + 1) ; + « accès pioche/recherche » (T2)
   si le deck contient des Supporters/Items de pioche.
3. L'utilisateur ajuste tour cible et poids (poids 0 = étape ignorée).

## 6. Limites connues / TODO

- Pas d'adversaire : ignore disruption (Sabrina, Cyrus…), échange forcé, statuts,
  faiblesse, et la course aux points réelle (le nul au tour 30 n'est qu'une *note*).
  La disruption compte quand même **contre le brick** (§4.2) : tenir une telle
  carte en main = tour non mort.
- Accélération d'énergie approximée (§3) — la plus grosse source d'imprécision.
- Sortie de dégâts (§2.3) : espérance sur le texte d'attaque uniquement. Les
  clauses scalant sur le plateau adverse sont résolues contre des hypothèses
  fixes ; faiblesse (+20) et talents de dégâts complexes ne sont pas modélisés.
  Une seule attaque par tour est comptée (la meilleure payable) + pings de talent
  du banc.
  **Audit de couverture (`src/engine/sim/damage.ts`)** : sur les ~160 attaques
  Pokémon dont le texte scale/varie, ~124 sont reconnues (banc propre, énergie
  sur l'attaquant/l'actif adverse/le plateau adverse, pile ou face en espérance,
  défausse par carte/type, snipe sur le banc adverse, taille de main…). Restent
  non modélisées, sciemment : dégâts de recul (n'affectent pas la sortie
  offensive, juste la résilience — non exploité aujourd'hui), effets qui
  dépendent de l'historique de partie (points marqués, KO subis ce match — pas
  de suivi d'état de partie dans le goldfish), scaling sur le nombre exact de
  cartes révélées en haut du deck / dans le deck adverse, et une poignée de cas
  strictement nominatifs (« Benché Nidoking », « Tandemaus et Maushold »). La
  page d'analyse affiche désormais **« Attaque la plus forte : N imprimés,
  jusqu'à ~M plateau développé »** pour qu'un attaquant à scaling ne paraisse
  pas plafonné à son nombre imprimé.
- Main max 10 : la pioche s'arrête à 10 (les cartes en trop restent dans le deck)
  au lieu de « piocher puis défausser le surplus » — légèrement favorable au deck.
- `countAccess` en simulation compte « en main + défausse + en jeu » : une carte
  actif compte comme « accès », ce qui gonfle légèrement les étapes « poser X ».
- Constantes des sous-scores non calibrées empiriquement (aucune donnée de winrate).
- Données cartes = API interne Limitless (`pocket.limitlesstcg.com/api/dm`),
  bundlées dans `src/data/pocket-cards.json` (une entrée par impression ;
  `dataId` = identité de jeu, partagée entre réimpressions mais pas entre deux
  cartes homonymes). Le builder dédoublonne par `dataId`, la règle « max 2 » est
  par nom. `evolveFrom` scrapé du HTML des fiches. `npm run fetch-cards` rafraîchit.
- Détection ex / ex Méga : tag `special` (`ex`, `mega`) → `koPoints()` 1 / 2 / 3.
- Codes de deck / QR PTCG Pocket : format non public, non implémenté (import par liste uniquement).

## 7. Combat Versus (`src/engine/sim/battle.ts`)

Contrairement au goldfish (§2, un seul deck, pas d'adversaire), le mode **Versus**
fait vraiment s'affronter deux decks : chaque joueur applique la même politique
gloutonne que le goldfish (évoluer → Supporter → Items → développer le banc →
faire entrer l'attaquant principal → attacher l'énergie), puis l'Actif attaque
l'Actif adverse avec sa meilleure attaque payable (espérance de `damage.ts`, §2.3).

- **Dégâts** = estimation de l'attaque + **faiblesse réelle** (+20 si le type de
  l'attaquant correspond à la faiblesse imprimée du défenseur — connue ici,
  contrairement au goldfish) + pings de talent du banc.
- **KO** : dégâts cumulés ≥ PV → la carte est défaussée, l'attaquant marque
  `koPoints()` points (1/2/3), le défenseur fait entrer le meilleur Pokémon de
  son banc (`benchPriority`, même heuristique que le goldfish) ou **perd** s'il
  n'a plus de banc.
- **Fin de partie** : 3 points, ou nul à la limite de tours (30 tours partagés,
  la vraie règle « versus » — §1).
- Premier joueur tiré à pile ou face par partie ; ordre alterné.
- `runBattleSet` agrège N parties (moitié des seeds mélangés indépendamment par
  côté) → taux de victoire A/B, taux de nul, durée moyenne, et le journal complet
  d'une partie témoin (`sampleLog`) affiché dans l'UI pour l'inspectabilité.
- Tourne dans un Web Worker (`battleWorker.ts` / `runBattleAnalysis.ts`), même
  mécanique que l'analyse solo.

**Limites assumées (v1)** : pas de statuts (Poison/Brûlure/Sommeil/Paralysie/
Confusion — infligés par l'adversaire, jamais modélisés) ; pas de retraite
volontaire au-delà de « faire entrer mon attaquant principal une fois prêt » ;
l'accélération d'énergie (Stoke, Inferno Dance, talents) n'est **pas** simulée
en combat (elle l'est dans le goldfish) — un deck qui en dépend paraît plus lent
ici ; les clauses de dégâts qui scalent sur le plateau adverse (§2.3) utilisent
encore les hypothèses neutres `OPP`, pas l'état réel de l'adversaire pourtant
disponible — amélioration possible plus tard en passant `other`'s réel
banc/énergie/ex à `DamageContext`.
