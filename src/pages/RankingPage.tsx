import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { deckHasErrors } from '../model/deck';
import { resolveListLocally } from '../data/cardPool';
import { runAnalysis } from '../engine/runAnalysis';
import { DEFAULT_WEIGHTS, type SubScoreKey } from '../engine/metrics/score';
import type { FullAnalysis } from '../engine/analyze';
import type { SpeedMode } from '../engine/sim/montecarlo';
import type { SavedDeck } from '../data/savedDeck';
import { useDecks } from '../state/decks';
import { Bar, colorFor } from '../ui/widgets';

const METRICS: { key: SubScoreKey; label: string }[] = [
  { key: 'consistency', label: 'Consistance' },
  { key: 'speed', label: 'Vitesse' },
  { key: 'energy', label: 'Énergie' },
  { key: 'resilience', label: 'Résilience' },
  { key: 'output', label: 'Sortie de dégâts' },
];

const SPEED_MODES: { value: SpeedMode; label: string }[] = [
  { value: 'stronger-attacker', label: 'Attaquant fort au poste actif' },
  { value: 'full-bench', label: 'Attaquant + banc complet évolués' },
];

interface Row {
  deck: SavedDeck;
  invalid?: string;
  analysis?: FullAnalysis;
  error?: string;
}

/** Kept across navigation so revisiting the page doesn't re-run everything. */
let cache: { key: string; rows: Row[] } | null = null;

function compositeFrom(a: FullAnalysis, enabled: Set<SubScoreKey>): number {
  const active = a.score.subs.filter((s) => enabled.has(s.key));
  if (active.length === 0) return 0;
  const wSum = active.reduce((s, x) => s + DEFAULT_WEIGHTS[x.key], 0) || 1;
  return active.reduce((s, x) => s + x.value * DEFAULT_WEIGHTS[x.key], 0) / wSum;
}

function gradeFor(c: number): string {
  if (c >= 85) return 'S';
  if (c >= 72) return 'A';
  if (c >= 58) return 'B';
  if (c >= 44) return 'C';
  return 'D';
}

export function RankingPage() {
  const navigate = useNavigate();
  const { decks } = useDecks();

  const [iterations, setIterations] = useState(6000);
  const [speedMode, setSpeedMode] = useState<SpeedMode>('stronger-attacker');
  const [enabled, setEnabled] = useState<Set<SubScoreKey>>(new Set(METRICS.map((m) => m.key)));
  const [rows, setRows] = useState<Row[]>(() => (cache ? cache.rows : []));
  const [status, setStatus] = useState<'idle' | 'running' | 'done'>(() => (cache ? 'done' : 'idle'));
  const [done, setDone] = useState(0);

  const cacheKey = useMemo(
    () => `${iterations}|${speedMode}|${decks.map((d) => `${d.id}:${d.list.length}`).join(',')}`,
    [iterations, speedMode, decks],
  );
  const stale = status === 'done' && cache?.key !== cacheKey;

  const toRun = useMemo(
    () => decks.filter((d) => !deckHasErrors(resolveListLocally(d.list).deck)),
    [decks],
  );

  async function run() {
    setStatus('running');
    setDone(0);

    const working: Row[] = decks.map((d) => {
      const { deck } = resolveListLocally(d.list);
      return deckHasErrors(deck) ? { deck: d, invalid: 'Deck non conforme (≠ 20 cartes ou règles)' } : { deck: d };
    });
    setRows([...working]);

    const queue = working.map((r, i) => ({ i, r })).filter((x) => !x.r.invalid);
    let idx = 0;
    const runOne = async () => {
      while (idx < queue.length) {
        const { i } = queue[idx++];
        try {
          const { deck } = resolveListLocally(working[i].deck.list);
          const analysis = await runAnalysis(deck, undefined, { iterations, speedMode });
          working[i] = { ...working[i], analysis };
        } catch (e) {
          working[i] = { ...working[i], error: e instanceof Error ? e.message : String(e) };
        }
        setDone((d) => d + 1);
        setRows([...working]);
      }
    };
    await Promise.all([runOne(), runOne(), runOne()]);

    cache = { key: cacheKey, rows: working };
    setRows([...working]);
    setStatus('done');
  }

  function toggle(key: SubScoreKey) {
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next.size === 0 ? prev : next;
    });
  }

  const activeMetrics = METRICS.filter((m) => enabled.has(m.key));

  const ranked = useMemo(() => {
    const scored = rows
      .filter((r) => r.analysis)
      .map((r) => ({ r, score: compositeFrom(r.analysis!, enabled) }))
      .sort((a, b) => b.score - a.score);
    const rest = rows.filter((r) => !r.analysis);
    return { scored, rest };
  }, [rows, enabled]);

  return (
    <div>
      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <h2 style={{ margin: 0 }}>Classement</h2>
            <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
              Lance la simulation Monte-Carlo sur tous les decks et classe-les. Le score total est recalculé
              instantanément selon les métriques activées.
            </p>
          </div>
          <div className="row">
            <select value={iterations} onChange={(e) => setIterations(Number(e.target.value))} disabled={status === 'running'}>
              <option value={3000}>3 000 parties/deck</option>
              <option value={6000}>6 000 parties/deck</option>
              <option value={15000}>15 000 parties/deck</option>
            </select>
            <button onClick={run} disabled={status === 'running' || toRun.length === 0}>
              {status === 'running'
                ? `Simulation… ${done}/${toRun.length}`
                : status === 'done' && !stale
                  ? 'Relancer'
                  : `Lancer (${toRun.length} decks)`}
            </button>
          </div>
        </div>

        <div className="row" style={{ marginTop: 12, alignItems: 'center', gap: 10 }}>
          <label className="muted" style={{ fontSize: 12 }}>Objectif de vitesse</label>
          <select
            value={speedMode}
            onChange={(e) => {
              setSpeedMode(e.target.value as SpeedMode);
              setStatus('idle');
              setRows([]);
            }}
            disabled={status === 'running'}
          >
            {SPEED_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        {status === 'running' && (
          <div style={{ marginTop: 12 }}>
            <Bar value={(done / Math.max(1, toRun.length)) * 100} color="var(--accent)" />
          </div>
        )}
        {stale && (
          <p className="issues-note" style={{ marginTop: 12 }}>
            Les decks ou les réglages ont changé depuis la dernière simulation — relance pour rafraîchir.
          </p>
        )}
      </div>

      {(status !== 'idle' || rows.length > 0) && (
        <div className="panel">
          <h2>Métriques prises en compte</h2>
          <div className="row">
            {METRICS.map((m) => (
              <span
                key={m.key}
                className={`chip ${enabled.has(m.key) ? 'on' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => toggle(m.key)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && toggle(m.key)}
              >
                {m.label}
              </span>
            ))}
          </div>
          <p className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>
            Score = moyenne pondérée des métriques cochées (mêmes poids que l’analyse d’un deck).
          </p>
        </div>
      )}

      {ranked.scored.length > 0 && (
        <div className="panel">
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 28 }}>#</th>
                  <th>Deck</th>
                  <th className="num">Score</th>
                  <th className="num">Note</th>
                  {activeMetrics.map((m) => (
                    <th key={m.key} className="num">
                      {m.label}
                    </th>
                  ))}
                  <th className="num">Confiance</th>
                </tr>
              </thead>
              <tbody>
                {ranked.scored.map(({ r, score }, i) => {
                  const s = r.analysis!.score;
                  const byKey = new Map(s.subs.map((x) => [x.key, x.value]));
                  return (
                    <tr
                      key={r.deck.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => navigate(`/deck/${r.deck.id}`)}
                    >
                      <td className="num">{i + 1}</td>
                      <td>
                        {r.deck.name}
                        {r.deck.meta?.share != null && (
                          <span className="muted" style={{ fontSize: 11 }}> · {r.deck.meta.share}% méta</span>
                        )}
                      </td>
                      <td className="num" style={{ minWidth: 120 }}>
                        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                          <b style={{ color: colorFor(score) }}>{score.toFixed(0)}</b>
                          <span style={{ flex: 1, maxWidth: 70 }}>
                            <Bar value={score} />
                          </span>
                        </div>
                      </td>
                      <td className="num">{gradeFor(score)}</td>
                      {activeMetrics.map((m) => {
                        const v = byKey.get(m.key) ?? 0;
                        return (
                          <td key={m.key} className="num" style={{ color: colorFor(v) }}>
                            {v.toFixed(0)}
                          </td>
                        );
                      })}
                      <td className="num">{Math.round(s.confidence * 100)}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {ranked.rest.length > 0 && status !== 'running' && (
        <div className="panel">
          <h2>Non classés</h2>
          <ul className="issues">
            {ranked.rest.map((r) => (
              <li key={r.deck.id} className={r.invalid ? 'warning' : 'error'}>
                <b>{r.deck.name}</b> — {r.invalid ?? r.error ?? 'non analysé'}
              </li>
            ))}
          </ul>
        </div>
      )}

      {status === 'idle' && rows.length === 0 && (
        <div className="panel">
          <p className="muted">
            {toRun.length} deck(s) conforme(s) prêt(s). La simulation tourne dans des Web Workers (3 en parallèle) —
            compte ~1 à 3 s par deck selon le nombre de parties.
          </p>
        </div>
      )}
    </div>
  );
}
