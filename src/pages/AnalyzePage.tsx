import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { EnergyType } from '../model/card';
import { validateDeck, countBasics, totalCards, type Deck } from '../model/deck';
import { autoGamePlan, type GamePlan, type PlanStep } from '../engine/plan';
import { MAX_TURN } from '../engine/analytic';
import { runAnalysis } from '../engine/runAnalysis';
import type { SpeedMode } from '../engine/sim/montecarlo';
import type { FullAnalysis } from '../engine/analyze';
import { resolveListLocally } from '../data/cardPool';
import { useDecks } from '../state/decks';
import { EnergyChips } from '../ui/EnergyChips';
import { DeckIssues } from '../ui/DeckIssues';
import { Bar, Sparkline, SubScoreRow, colorFor } from '../ui/widgets';

type Status = 'idle' | 'analyzing' | 'done' | 'error';

export function AnalyzePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { get } = useDecks();
  const saved = id ? get(id) : undefined;

  const [deck, setDeck] = useState<Deck | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [steps, setSteps] = useState<PlanStep[]>([]);
  const [analysis, setAnalysis] = useState<FullAnalysis | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [iterations, setIterations] = useState(20000);
  const [speedMode, setSpeedMode] = useState<SpeedMode>('stronger-attacker');

  useEffect(() => {
    if (!saved) return;
    const { deck: d, problems: p } = resolveListLocally(saved.list);
    d.name = saved.name;
    setDeck(d);
    setProblems(p);
    setSteps(autoGamePlan(d).steps);
    setAnalysis(null);
    setStatus('idle');
  }, [saved]);

  const issues = useMemo(() => (deck ? validateDeck(deck) : []), [deck]);
  const hasErrors = issues.some((i) => i.level === 'error');

  const plan: GamePlan | undefined = useMemo(() => {
    if (!deck) return undefined;
    return { steps: steps.filter((s) => s.weight > 0), mainAttackerId: autoGamePlan(deck).mainAttackerId };
  }, [deck, steps]);

  if (!saved) {
    return (
      <div className="panel">
        <p>Deck introuvable.</p>
        <button onClick={() => navigate('/')}>Retour</button>
      </div>
    );
  }

  async function onAnalyze() {
    if (!deck || !plan) return;
    setStatus('analyzing');
    setProgress(0);
    setError('');
    try {
      const result = await runAnalysis(deck, plan, {
        iterations,
        speedMode,
        onProgress: (done, tot) => setProgress(done / tot),
      });
      setAnalysis(result);
      setStatus('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('error');
    }
  }

  function patchStep(sid: string, patch: Partial<PlanStep>) {
    setSteps((prev) => prev.map((s) => (s.id === sid ? { ...s, ...patch } : s)));
    setAnalysis(null);
  }

  function setEnergy(next: EnergyType[]) {
    setDeck((d) => (d ? { ...d, energyTypes: next } : d));
    setAnalysis(null);
  }

  return (
    <div className="grid">
      <div>
        <div className="panel">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>{saved.name}</h2>
            <Link to={`/build/${saved.id}`} className="pill">
              Éditer dans le builder
            </Link>
          </div>
          {deck && (
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              {totalCards(deck)} cartes · {countBasics(deck)} basiques ·{' '}
              {saved.source === 'limitless' ? `méta Limitless${saved.meta?.share ? ` (${saved.meta.share}%)` : ''}` : saved.source}
            </p>
          )}
          <h3>Zone Énergie</h3>
          {deck && <EnergyChips selected={deck.energyTypes} onChange={setEnergy} />}
          <h3>Validation</h3>
          {problems.length > 0 && (
            <p className="issues-note">
              {problems.length} carte(s) non résolue(s). Si le méta vient de sortir une extension, relance{' '}
              <span className="mono">npm run fetch-cards</span> pour rafraîchir la base ; sinon corrige la liste dans le
              builder.
            </p>
          )}
          <DeckIssues issues={issues} extra={problems} />
        </div>

        {deck && (
          <div className="panel">
            <h2>Liste</h2>
            <ul className="deck-list">
              {deck.entries.map((e) => (
                <li key={e.card.id}>
                  <span className="cnt">{e.count}×</span>
                  <span>{e.card.name}</span>
                  <span className="tag">
                    {e.card.category === 'Pokemon'
                      ? `${e.card.stage ?? ''}${e.card.isEX ? ' ex' : ''} · ${e.card.hp ?? '?'} PV`
                      : e.card.trainerType}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div>
        {deck && (
          <div className="panel">
            <h2>Plan de jeu</h2>
            <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
              Autour de{' '}
              <b>{deck.entries.find((e) => e.card.id === plan?.mainAttackerId)?.card.name ?? '—'}</b>. Ajustez tour cible
              et poids (poids 0 = ignoré).
            </p>
            {steps.map((s) => (
              <div key={s.id} className="step-edit" style={{ margin: '10px 0' }}>
                <div>
                  <div>{s.label}</div>
                  <span className="muted" style={{ fontSize: 11 }}>{s.kind}</span>
                </div>
                <div>
                  <label>tour ≤ {s.byTurn}</label>
                  <br />
                  <input
                    type="range"
                    min={1}
                    max={MAX_TURN}
                    value={s.byTurn}
                    onChange={(e) => patchStep(s.id, { byTurn: Number(e.target.value) })}
                  />
                </div>
                <div>
                  <label>poids {s.weight.toFixed(1)}</label>
                  <br />
                  <input
                    type="range"
                    min={0}
                    max={4}
                    step={0.5}
                    value={s.weight}
                    onChange={(e) => patchStep(s.id, { weight: Number(e.target.value) })}
                  />
                </div>
                <div className="muted" style={{ fontSize: 11 }}>{s.need}× requis</div>
              </div>
            ))}

            <div style={{ marginTop: 14 }}>
              <label className="muted" style={{ fontSize: 12 }}>
                Métrique de vitesse
              </label>
              <br />
              <select
                value={speedMode}
                onChange={(e) => {
                  setSpeedMode(e.target.value as SpeedMode);
                  setAnalysis(null);
                }}
              >
                <option value="stronger-attacker">
                  Attaquant fort — tours pour le mettre au poste actif, prêt
                </option>
                <option value="full-bench">
                  Banc complet — attaquant évolué + banc plein, tout évolué
                </option>
              </select>
            </div>

            <div className="row" style={{ marginTop: 14 }}>
              <button onClick={onAnalyze} disabled={hasErrors || status === 'analyzing' || !steps.length}>
                {status === 'analyzing' ? `Analyse… ${Math.round(progress * 100)}%` : 'Lancer l’analyse'}
              </button>
              <select value={iterations} onChange={(e) => setIterations(Number(e.target.value))}>
                <option value={5000}>5 000 parties</option>
                <option value={20000}>20 000 parties</option>
                <option value={50000}>50 000 parties</option>
              </select>
              {hasErrors && <span className="muted">corrigez les erreurs</span>}
            </div>
          </div>
        )}

        {error && (
          <div className="panel">
            <h2>Erreur</h2>
            <p style={{ color: 'var(--bad)' }}>{error}</p>
          </div>
        )}

        {analysis && deck && <Results analysis={analysis} deck={deck} steps={steps} />}
      </div>
    </div>
  );
}

function Results({
  analysis,
  deck,
  steps,
}: {
  analysis: FullAnalysis;
  deck: Deck;
  steps: PlanStep[];
}) {
  const { score, analytic, monteCarlo: mc } = analysis;
  const stepLabel = (sid: string) => steps.find((s) => s.id === sid)?.label ?? sid;
  const sp = mc.speed[mc.speedMode];
  const brick = mc.brick[mc.speedMode];
  const modeLabel = mc.speedMode === 'full-bench' ? 'banc complet évolué' : 'attaquant fort au poste actif';
  const histLabels = sp.histogram.map((_, i) => `T${i + 1}`).concat('jamais');
  const histValues = [...sp.histogram, Math.round(sp.neverRate * mc.iterations)];
  const dmgLabels = mc.meanDamageByTurn.map((_, i) => `T${i + 1}`);

  return (
    <>
      <div className="panel">
        <h2>Score global</h2>
        <div className="score-hero">
          <div className="score-big" style={{ color: colorFor(score.composite) }}>
            {score.composite.toFixed(0)}
          </div>
          <div className="grade">
            note <b>{score.grade}</b>
            <br />
            confiance&nbsp;: {Math.round(score.confidence * 100)}%
          </div>
          <div style={{ flex: 1 }}>
            <Bar value={score.composite} />
          </div>
        </div>
        {score.notes.length > 0 && (
          <ul className="issues" style={{ marginTop: 12 }}>
            {score.notes.map((n, k) => (
              <li key={k} className="info">
                {n}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h2>Métriques</h2>
        {score.subs.map((s) => (
          <SubScoreRow key={s.key} label={s.label} value={s.value} detail={s.detail} />
        ))}
      </div>

      <div className="panel">
        <h2>Vitesse — objectif « {modeLabel} »</h2>
        <Sparkline values={histValues} labels={histLabels} highlight={sp.medianTurn - 1} />
        <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          Moyenne <b>{sp.meanTurn.toFixed(2)}</b> · médiane <b>{sp.medianTurn}</b> · jamais{' '}
          <b>{Math.round(sp.neverRate * 100)}%</b> · progression lissée{' '}
          <b>{Math.round(sp.smoothedProgress * 100)}%</b> · brick <b>{Math.round(brick.rate * 100)}%</b>
          {brick.rate > 0 && <> (tour {brick.meanTurn.toFixed(1)})</>} · {mc.iterations.toLocaleString('fr')} parties.
        </p>
        <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>
          Une partie qui atteint l’objectif n’est jamais comptée comme brick. La progression lissée
          récompense un banc partiellement monté tôt plutôt que tout d’un coup à la fin.
        </p>
      </div>

      <div className="panel">
        <h2>Sortie de dégâts (fenêtre 1ᵉʳ évolué → banc complet évolué)</h2>
        <Sparkline
          values={mc.meanDamageByTurn}
          labels={dmgLabels}
          highlight={mc.meanDamageByTurn.reduce((mi, v, i, a) => (v > a[mi] ? i : mi), 0)}
        />
        <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          Moyenne <b>{mc.meanDamageOutput.toFixed(0)}</b> dégâts/tour sur ~
          <b>{mc.meanDamageWindow.toFixed(1)}</b> tours ({Math.round(mc.damageOutputSampleRate * 100)}% des
          parties ont un attaquant évolué).{' '}
          {mc.damageUsesOpponentAssumptions && (
            <>Certaines attaques scalent sur le plateau adverse (hypothèses fixes).</>
          )}
        </p>
      </div>

      <div className="panel">
        <h2>Étapes du plan</h2>
        <table>
          <thead>
            <tr>
              <th>Étape</th>
              <th className="num">outs</th>
              <th className="num">P analytique</th>
              <th className="num">P simulation</th>
              <th className="num">tour moyen</th>
            </tr>
          </thead>
          <tbody>
            {analytic.steps.map((a) => {
              const sim = mc.steps.find((x) => x.stepId === a.step.id);
              return (
                <tr key={a.step.id}>
                  <td>{stepLabel(a.step.id)}</td>
                  <td className="num">{a.outs}</td>
                  <td className="num">{Math.round(a.probByTarget * 100)}%</td>
                  <td className="num">{sim ? `${Math.round(sim.metByTarget * 100)}%` : '—'}</td>
                  <td className="num">{sim ? sim.meanMetTurn.toFixed(2) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2>Diagnostic simulation</h2>
        <p className="muted" style={{ fontSize: 12.5 }}>
          Mulligans&nbsp;: {mc.meanMulligans.toFixed(2)} · énergie gaspillée&nbsp;: {mc.meanWastedEnergy.toFixed(2)}/partie
          · Trainer non modélisés&nbsp;: {mc.meanUnmodeled.toFixed(2)}/partie
          <br />
          Attaquant principal&nbsp;:{' '}
          <b>{deck.entries.find((e) => e.card.id === analysis.plan.mainAttackerId)?.card.name ?? '—'}</b>
        </p>
      </div>
    </>
  );
}
