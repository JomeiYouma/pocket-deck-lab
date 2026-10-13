import { lazy, Suspense } from 'react';
import { HashRouter, Link, NavLink, Route, Routes, useParams } from 'react-router-dom';
import { DecksProvider } from './state/decks';
import { HomePage } from './pages/HomePage';

const BuilderPage = lazy(() => import('./pages/BuilderPage').then((m) => ({ default: m.BuilderPage })));
const AnalyzePage = lazy(() => import('./pages/AnalyzePage').then((m) => ({ default: m.AnalyzePage })));
const RankingPage = lazy(() => import('./pages/RankingPage').then((m) => ({ default: m.RankingPage })));
const VersusPage = lazy(() => import('./pages/VersusPage').then((m) => ({ default: m.VersusPage })));

// Remount the builder when the deck id changes so its draft reloads.
function BuilderRoute() {
  const { id } = useParams<{ id: string }>();
  return <BuilderPage key={id} />;
}

export function App() {
  return (
    <DecksProvider>
      <HashRouter>
        <div className="app">
          <header>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
              <h1>
                <Link to="/" style={{ color: 'inherit', textDecoration: 'none' }}>
                  Pocket Deck Lab
                </Link>
              </h1>
              <nav className="row" style={{ gap: 14 }}>
                <NavLink to="/" end className="navlink">
                  Decks
                </NavLink>
                <NavLink to="/ranking" className="navlink">
                  Classement
                </NavLink>
                <NavLink to="/versus" className="navlink">
                  Versus
                </NavLink>
                <NavLink to="/build/new" className="navlink">
                  Builder
                </NavLink>
              </nav>
            </div>
            <p>
              Analyse objective de decks Pokémon TCG Pocket — consistance, vitesse, énergie, résilience, sortie
              de dégâts. Données&nbsp;: Limitless TCG. Moteur&nbsp;: hypergéométrique + simulation Monte-Carlo goldfish.
            </p>
          </header>

          <Suspense fallback={<div className="panel">Chargement…</div>}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/ranking" element={<RankingPage />} />
              <Route path="/versus" element={<VersusPage />} />
              <Route path="/build/:id" element={<BuilderRoute />} />
              <Route path="/deck/:id" element={<AnalyzePage />} />
              <Route path="*" element={<HomePage />} />
            </Routes>
          </Suspense>
        </div>
      </HashRouter>
    </DecksProvider>
  );
}
