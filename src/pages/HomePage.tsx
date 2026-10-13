import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { countCardsInList, type DeckSource, type SavedDeck } from '../data/savedDeck';
import { fetchLimitlessMeta } from '../data/limitless';
import { useDecks } from '../state/decks';

const SOURCE_LABEL: Record<DeckSource, string> = {
  limitless: 'Méta Limitless',
  sample: 'Exemples',
  custom: 'Mes decks',
};
const SOURCE_ORDER: DeckSource[] = ['limitless', 'custom', 'sample'];

export function HomePage() {
  const navigate = useNavigate();
  const { decks, remove, replaceLimitless } = useDecks();
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');

  async function sync() {
    setSyncing(true);
    setSyncMsg('Récupération depuis play.limitlesstcg.com…');
    try {
      const meta = await fetchLimitlessMeta(14);
      const fresh = replaceLimitless(meta);
      setSyncMsg(`${fresh.length} decks méta importés.`);
    } catch (e) {
      setSyncMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  const groups = SOURCE_ORDER.map((src) => ({
    src,
    items: decks.filter((d) => d.source === src),
  })).filter((g) => g.items.length > 0);

  return (
    <div>
      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ margin: 0 }}>Decks</h2>
            <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
              Choisis un deck à analyser, ou construis-en un.
            </p>
          </div>
          <div className="row">
            <button onClick={() => navigate('/build/new')}>Nouveau deck</button>
            <button className="secondary" onClick={sync} disabled={syncing}>
              {syncing ? 'Sync…' : 'Sync Limitless'}
            </button>
          </div>
        </div>
        {syncMsg && (
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            {syncMsg}
          </p>
        )}
      </div>

      {groups.map((g) => (
        <div className="panel" key={g.src}>
          <h2>{SOURCE_LABEL[g.src]}</h2>
          <div className="deck-gallery">
            {g.items
              .slice()
              .sort((a, b) => (b.meta?.share ?? 0) - (a.meta?.share ?? 0) || a.name.localeCompare(b.name))
              .map((d) => (
                <DeckCard key={d.id} deck={d} onOpen={() => navigate(`/deck/${d.id}`)} onEdit={() => navigate(`/build/${d.id}`)} onDelete={d.source === 'custom' ? () => remove(d.id) : undefined} />
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function DeckCard({
  deck,
  onOpen,
  onEdit,
  onDelete,
}: {
  deck: SavedDeck;
  onOpen: () => void;
  onEdit: () => void;
  onDelete?: () => void;
}) {
  const count = countCardsInList(deck.list);
  return (
    <div className="deck-card">
      <button className="deck-card-main" onClick={onOpen}>
        <span className="deck-card-name">{deck.name}</span>
        <span className="deck-card-sub">
          {count}/20 cartes
          {deck.meta?.share != null && <> · {deck.meta.share}% méta</>}
        </span>
      </button>
      <div className="row" style={{ gap: 6 }}>
        <button className="mini" onClick={onEdit}>
          éditer
        </button>
        {onDelete && (
          <button className="mini" onClick={onDelete}>
            suppr.
          </button>
        )}
      </div>
    </div>
  );
}
