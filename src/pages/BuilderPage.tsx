import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Card, EnergyType } from '../model/card';
import {
  BENCH_SIZE,
  DECK_SIZE,
  MAX_COPIES,
  validateDeck,
  type Deck,
  type DeckEntry,
} from '../model/deck';
import { entriesToList, resolveListLocally } from '../data/cardPool';
import { makeSavedDeck, useDecks } from '../state/decks';
import { CardBrowser } from '../ui/CardBrowser';
import { EnergyChips } from '../ui/EnergyChips';
import { DeckIssues } from '../ui/DeckIssues';

interface DraftState {
  name: string;
  energyTypes: EnergyType[];
  entries: DeckEntry[];
}

export function BuilderPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { get, upsert } = useDecks();

  const [draft, setDraft] = useState<DraftState>(() => {
    const saved = id && id !== 'new' ? get(id) : undefined;
    if (saved) {
      const { deck } = resolveListLocally(saved.list);
      return { name: saved.name, energyTypes: deck.energyTypes, entries: deck.entries };
    }
    return { name: 'Nouveau deck', energyTypes: [], entries: [] };
  });
  const [savedId] = useState<string | undefined>(id && id !== 'new' ? id : undefined);

  const total = draft.entries.reduce((n, e) => n + e.count, 0);
  const deck: Deck = useMemo(
    () => ({ name: draft.name, entries: draft.entries, energyTypes: draft.energyTypes }),
    [draft],
  );
  const issues = useMemo(() => validateDeck(deck), [deck]);

  function countByName(card: Card): number {
    return draft.entries.filter((e) => e.card.name === card.name).reduce((n, e) => n + e.count, 0);
  }

  function canAdd(card: Card): boolean {
    return total < DECK_SIZE && countByName(card) < MAX_COPIES;
  }

  function add(card: Card) {
    setDraft((d) => {
      const t = d.entries.reduce((n, e) => n + e.count, 0);
      const byName = d.entries
        .filter((e) => e.card.name === card.name)
        .reduce((n, e) => n + e.count, 0);
      if (t >= DECK_SIZE || byName >= MAX_COPIES) return d;
      const sameCard = (e: DeckEntry) =>
        card.dataId != null ? e.card.dataId === card.dataId : e.card.id === card.id;
      const entries = [...d.entries];
      const i = entries.findIndex(sameCard);
      if (i >= 0) entries[i] = { ...entries[i], count: entries[i].count + 1 };
      else entries.push({ card, count: 1 });
      return { ...d, entries };
    });
  }

  function bump(cardId: string, delta: number) {
    setDraft((d) => {
      const target = d.entries.find((e) => e.card.id === cardId);
      if (!target) return d;
      const t = d.entries.reduce((n, e) => n + e.count, 0);
      const byName = d.entries
        .filter((e) => e.card.name === target.card.name)
        .reduce((n, e) => n + e.count, 0);
      if (delta > 0 && (t >= DECK_SIZE || byName >= MAX_COPIES)) return d;
      const entries = d.entries
        .map((e) => (e.card.id === cardId ? { ...e, count: e.count + delta } : e))
        .filter((e) => e.count > 0);
      return { ...d, entries };
    });
  }

  function persist(): string {
    const list = entriesToList(draft.name, draft.entries, draft.energyTypes);
    const target =
      savedId && get(savedId)
        ? { ...get(savedId)!, name: draft.name, list, updatedAt: Date.now() }
        : makeSavedDeck(draft.name, list, 'custom');
    upsert(target);
    return target.id;
  }

  const poke = draft.entries.filter((e) => e.card.category === 'Pokemon');
  const trainer = draft.entries.filter((e) => e.card.category === 'Trainer');

  return (
    <div className="grid">
      <div>
        <div className="panel">
          <h2>Deck</h2>
          <input
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            style={{ width: '100%', marginBottom: 10 }}
          />
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className={`pill ${total === DECK_SIZE ? '' : 'warnpill'}`}>
              {total} / {DECK_SIZE} cartes
            </span>
            <div className="row">
              <button
                onClick={() => navigate(`/deck/${persist()}`)}
                disabled={issues.some((i) => i.level === 'error')}
              >
                Analyser
              </button>
              <button className="secondary" onClick={() => navigate(`/deck/${persist()}`)}>
                Enregistrer
              </button>
            </div>
          </div>

          <h3>Zone Énergie</h3>
          <EnergyChips
            selected={draft.energyTypes}
            onChange={(next) => setDraft((d) => ({ ...d, energyTypes: next }))}
          />

          <h3>Pokémon ({poke.reduce((n, e) => n + e.count, 0)})</h3>
          <DeckColumn entries={poke} onBump={bump} />
          <h3>Dresseur ({trainer.reduce((n, e) => n + e.count, 0)})</h3>
          <DeckColumn entries={trainer} onBump={bump} />

          <h3>Validation</h3>
          <DeckIssues issues={issues} extra={benchHint(draft.entries)} />
        </div>
      </div>

      <div>
        <div className="panel">
          <h2>Catalogue de cartes</h2>
          <CardBrowser countFor={countByName} canAdd={canAdd} onAdd={add} />
        </div>
      </div>
    </div>
  );
}

function DeckColumn({
  entries,
  onBump,
}: {
  entries: DeckEntry[];
  onBump: (id: string, delta: number) => void;
}) {
  if (entries.length === 0) return <p className="muted" style={{ fontSize: 12 }}>—</p>;
  return (
    <ul className="deck-list">
      {[...entries]
        .sort((a, b) => (a.card.stage ?? '').localeCompare(b.card.stage ?? '') || a.card.name.localeCompare(b.card.name))
        .map((e) => (
          <li key={e.card.id}>
            <span className="cnt">{e.count}×</span>
            <span>{e.card.name}</span>
            <span className="tag">
              {e.card.category === 'Pokemon'
                ? `${e.card.stage ?? ''}${e.card.isEX ? ' ex' : ''} · ${e.card.hp ?? '?'} PV`
                : e.card.trainerType}
            </span>
            <span className="row" style={{ gap: 4, marginLeft: 6 }}>
              <button className="mini" onClick={() => onBump(e.card.id, -1)}>
                −
              </button>
              <button className="mini" onClick={() => onBump(e.card.id, +1)}>
                +
              </button>
            </span>
          </li>
        ))}
    </ul>
  );
}

function benchHint(entries: DeckEntry[]): string[] {
  const basics = entries
    .filter((e) => e.card.category === 'Pokemon' && e.card.stage === 'Basic')
    .reduce((n, e) => n + e.count, 0);
  return basics > 0 && basics < BENCH_SIZE + 1
    ? [`${basics} Pokémon de base — vise 5+ pour des ouvertures fiables.`]
    : [];
}
