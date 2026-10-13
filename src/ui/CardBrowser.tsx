import { useMemo, useState } from 'react';
import type { Card, EnergyType } from '../model/card';
import { ZONE_ENERGY_TYPES } from '../model/card';
import { cardPool, poolStats, printsFor, SET_IDS } from '../data/cardPool';

const PAGE = 60;

type CatFilter = 'all' | 'Pokemon' | 'Trainer';

export function CardBrowser({
  countFor,
  canAdd,
  onAdd,
}: {
  countFor: (card: Card) => number;
  canAdd: (card: Card) => boolean;
  onAdd: (card: Card) => void;
}) {
  const pool = cardPool();
  const stats = useMemo(poolStats, []);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<CatFilter>('all');
  const [type, setType] = useState<EnergyType | 'all'>('all');
  const [set, setSet] = useState<string>('all');
  const [exOnly, setExOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return pool.filter((c) => {
      if (needle && !c.name.toLowerCase().includes(needle)) return false;
      if (cat !== 'all' && c.category !== cat) return false;
      // A card matches a set if *any* of its prints belongs to that set.
      if (set !== 'all' && !printsFor(c).some((p) => p.setId === set)) return false;
      if (exOnly && !c.isEX) return false;
      if (type !== 'all') {
        if (c.category !== 'Pokemon') return false;
        if (!(c.types ?? []).includes(type)) return false;
      }
      return true;
    });
  }, [pool, q, cat, type, set, exOnly]);

  // When a set is selected, show (and add) that set's print.
  const inSetPrint = (c: Card): Card =>
    set === 'all' ? c : printsFor(c).find((p) => p.setId === set) ?? c;

  const shown = filtered.slice(0, limit).map(inSetPrint);

  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <input
          placeholder="Rechercher une carte…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setLimit(PAGE);
          }}
          style={{ flex: 1, minWidth: 160 }}
        />
      </div>
      <div className="row" style={{ marginBottom: 8, gap: 6 }}>
        <select value={cat} onChange={(e) => setCat(e.target.value as CatFilter)}>
          <option value="all">Toutes catégories</option>
          <option value="Pokemon">Pokémon</option>
          <option value="Trainer">Dresseur</option>
        </select>
        <select value={type} onChange={(e) => setType(e.target.value as EnergyType | 'all')}>
          <option value="all">Tous types</option>
          {ZONE_ENERGY_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select value={set} onChange={(e) => setSet(e.target.value)}>
          <option value="all">Toutes extensions</option>
          {SET_IDS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <label className="chip" style={{ cursor: 'pointer' }}>
          <input type="checkbox" checked={exOnly} onChange={(e) => setExOnly(e.target.checked)} /> ex
        </label>
      </div>

      <p className="muted" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
        <b>{stats.unique.toLocaleString('fr')}</b> cartes distinctes dans l’app (versions de jeu uniques ;{' '}
        {stats.prints.toLocaleString('fr')} impressions au total · {stats.pokemon} Pokémon / {stats.trainers} Dresseur) —{' '}
        <b>{filtered.length}</b> correspondent au filtre.
      </p>

      <div className="card-grid">
        {shown.map((c) => {
          const n = countFor(c);
          const disabled = !canAdd(c);
          return (
            <button
              key={c.id}
              className="card-tile"
              onClick={() => onAdd(c)}
              disabled={disabled}
              title={c.category === 'Pokemon' ? `${c.stage ?? ''} · ${c.hp ?? '?'} PV` : c.trainerType}
            >
              {c.image ? (
                <img src={c.image.replace('/high.webp', '/low.webp')} alt={c.name} loading="lazy" />
              ) : (
                <div className="card-noimg">{c.name}</div>
              )}
              <span className="card-name">{c.name}</span>
              <span className="card-meta">
                {c.category === 'Pokemon'
                  ? `${c.setId} · ${c.hp ?? '?'} PV${c.attacks?.[0] ? ` · ${c.attacks[0].name}` : ''}`
                  : `${c.setId} · ${c.trainerType}`}
                {n > 0 && <b> · {n}/2</b>}
              </span>
            </button>
          );
        })}
      </div>

      {shown.length < filtered.length && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button className="secondary" onClick={() => setLimit((l) => l + PAGE)}>
            Afficher plus ({filtered.length - shown.length})
          </button>
        </div>
      )}
    </div>
  );
}
