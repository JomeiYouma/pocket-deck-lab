import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { deckHasErrors, type Deck } from '../model/deck';
import { resolveListLocally } from '../data/cardPool';
import { runBattleAnalysis } from '../engine/runBattleAnalysis';
import type { BattleAggregate } from '../engine/sim/battle';
import type { SavedDeck } from '../data/savedDeck';
import { useDecks } from '../state/decks';
import { Bar } from '../ui/widgets';

type Status = 'idle' | 'running' | 'done' | 'error';

function useResolvedDeck(sd: SavedDeck | undefined): { deck: Deck | null; problems: string[] } {
  return useMemo(() => {
    if (!sd) return { deck: null, problems: [] };
    const { deck, problems } = resolveListLocally(sd.list);
    deck.name = sd.name;
    return { deck, problems };
  }, [sd]);
}

export function VersusPage() {
  const { decks } = useDecks();
  const sorted = useMemo(() => [...decks].sort((a, b) => a.name.localeCompare(b.name, 'fr')), [decks]);

  const [idA, setIdA] = useState<string>('');
  const [idB, setIdB] = useState<string>('');
  const [iterations, setIterations] = useState(300);
  const [status, setStatus] = useState<Status>('idle');
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<BattleAggregate | null>(null);
  const [error, setError] = useState('');
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    if (sorted.length === 0) return;
    if (!idA) setIdA(sorted[0].id);
    if (!idB) setIdB(sorted[1]?.id ?? sorted[0].id);
  }, [sorted, idA, idB]);

  const savedA = sorted.find((d) => d.id === idA);
  const savedB = sorted.find((d) => d.id === idB);
  const { deck: deckA, problems: problemsA } = useResolvedDeck(savedA);
  const { deck: deckB, problems: problemsB } = useResolvedDeck(savedB);
  const invalidA = deckA ? deckHasErrors(deckA) : false;
  const invalidB = deckB ? deckHasErrors(deckB) : false;
  const ready = !!deckA && !!deckB && !invalidA && !invalidB;

  async function run() {
    if (!deckA || !deckB) return;
    setStatus('running');
    setProgress(0);
    setError('');
    setResult(null);
    try {
      const r = await runBattleAnalysis(deckA, deckB, {
        iterations,
        onProgress: (done, total) => setProgress(done / total),
      });
      setResult(r);
      setStatus('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('error');
    }
  }

  function swap() {
    setIdA(idB);
    setIdB(idA);
    setResult(null);
    setStatus('idle');
  }

  return (
    <div>
      <div className="panel">
        <h2>Versus</h2>
        <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
          Fait s'affronter deux decks en vraies parties simulées (dégâts, faiblesse, KO, points, promotion) et donne
          le taux de victoire. Complémentaire au <Link to="/ranking">classement</Link>, qui note chaque deck seul.
        </p>

        <div className="row" style={{ marginTop: 12, gap: 16, alignItems: 'flex-end' }}>
          <div>
            <label className="muted" style={{ fontSize: 11 }}>
              Deck A
            </label>
            <br />
            <select value={idA} onChange={(e) => { setIdA(e.target.value); setResult(null); setStatus('idle'); }}>
              {sorted.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <button className="secondary" onClick={swap} disabled={status === 'running'} title="Échanger A et B">
            ⇄
          </button>
          <div>
            <label className="muted" style={{ fontSize: 11 }}>
              Deck B
            </label>
            <br />
            <select value={idB} onChange={(e) => { setIdB(e.target.value); setResult(null); setStatus('idle'); }}>
              {sorted.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="muted" style={{ fontSize: 11 }}>
              Parties
            </label>
            <br />
            <select value={iterations} onChange={(e) => setIterations(Number(e.target.value))} disabled={status === 'running'}>
              <option value={100}>100</option>
              <option value={300}>300</option>
              <option value={1000}>1 000</option>
            </select>
          </div>
          <button onClick={run} disabled={!ready || status === 'running'}>
            {status === 'running' ? `Combat… ${Math.round(progress * 100)}%` : 'Lancer le combat'}
          </button>
        </div>

        {(problemsA.length > 0 || invalidA) && (
          <p className="issues-note" style={{ marginTop: 10 }}>
            Deck A non conforme{problemsA.length > 0 ? ` — ${problemsA[0]}` : ''}.
          </p>
        )}
        {(problemsB.length > 0 || invalidB) && (
          <p className="issues-note" style={{ marginTop: 10 }}>
            Deck B non conforme{problemsB.length > 0 ? ` — ${problemsB[0]}` : ''}.
          </p>
        )}
        {status === 'running' && (
          <div style={{ marginTop: 12 }}>
            <Bar value={progress * 100} color="var(--accent)" />
          </div>
        )}
        {error && (
          <p className="issues-note" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}
      </div>

      {result && (
        <div className="panel">
          <h2>Résultat — {result.games.toLocaleString('fr')} parties</h2>
          <div className="row" style={{ gap: 24, marginTop: 4 }}>
            <Stat label={savedA?.name ?? 'A'} value={result.winRateA} tone="good" />
            <Stat label="Nul" value={result.drawRate} tone="muted" />
            <Stat label={savedB?.name ?? 'B'} value={result.winRateB} tone="bad" />
          </div>
          <div style={{ marginTop: 12 }}>
            <div className="stacked-bar">
              <span style={{ width: `${result.winRateA * 100}%`, background: 'var(--good)' }} />
              <span style={{ width: `${result.drawRate * 100}%`, background: 'var(--panel-2)' }} />
              <span style={{ width: `${result.winRateB * 100}%`, background: 'var(--bad)' }} />
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            Durée moyenne : <b>{result.avgTurns.toFixed(1)}</b> tours (limite 30 = nul, comme la vraie règle
            « versus »). {result.winsA} victoires A · {result.winsB} victoires B · {result.draws} nuls.
          </p>

          <button className="secondary" style={{ marginTop: 8 }} onClick={() => setShowLog((s) => !s)}>
            {showLog ? 'Masquer' : 'Voir'} le déroulé d'une partie exemple
          </button>
          {showLog && (
            <ul className="issues" style={{ marginTop: 10, maxHeight: 320, overflowY: 'auto' }}>
              {result.sampleLog.map((l, i) => (
                <li key={i} className="info">
                  <span className="mono" style={{ marginRight: 8 }}>
                    T{l.turn} · {l.actor === 'A' ? savedA?.name ?? 'A' : savedB?.name ?? 'B'}
                  </span>
                  {l.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="panel">
        <h2>Limites</h2>
        <p className="muted" style={{ fontSize: 12 }}>
          Pas de statuts (Poison/Brûlure/Sommeil/Paralysie/Confusion), pas de retraite volontaire au-delà de « faire
          entrer mon attaquant principal une fois prêt », et l'accélération d'énergie (Stoke, Inferno Dance…) n'est
          pas simulée en combat — un deck qui en dépend semblera plus lent ici qu'à l'analyse solo. Les clauses de
          dégâts qui scalent sur le plateau adverse utilisent encore des hypothèses neutres, pas l'état réel de
          l'adversaire.
        </p>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: 'good' | 'bad' | 'muted' }) {
  const color = tone === 'good' ? 'var(--good)' : tone === 'bad' ? 'var(--bad)' : 'var(--muted)';
  return (
    <div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{Math.round(value * 100)}%</div>
      <div className="muted" style={{ fontSize: 11.5 }}>
        {label}
      </div>
    </div>
  );
}
