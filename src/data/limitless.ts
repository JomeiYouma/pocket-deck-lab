export interface SyncedDeck {
  name: string;
  share?: number;
  list: string;
}

/**
 * Fetch the current Limitless (Play) meta decks via the dev-server endpoint.
 * Only works under `npm run dev`; in a static build, run `npm run sync-decks`
 * to bake `src/data/metaDecks.json` instead.
 */
export async function fetchLimitlessMeta(limit = 12): Promise<SyncedDeck[]> {
  let res: Response;
  try {
    res = await fetch(`/api/limitless/meta?limit=${limit}`);
  } catch {
    throw new Error(
      "Endpoint de sync injoignable. La sync live ne marche qu'en mode dev (npm run dev).",
    );
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { error?: string }).error ??
        `Sync échouée (HTTP ${res.status}). En build statique, lancer \`npm run sync-decks\`.`,
    );
  }
  const data = (await res.json()) as { decks?: SyncedDeck[] };
  return data.decks ?? [];
}
