// Refreshes src/data/metaDecks.json from the Limitless "Play" meta list.
//   node scripts/sync-decks.mjs [limit]

import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeMeta } from './limitless-scrape.mjs';

const limit = Number(process.argv[2] ?? 14);
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../src/data/metaDecks.json');

const decks = await scrapeMeta(limit);
if (decks.length === 0) {
  console.error('Aucun deck récupéré — le HTML de Limitless a probablement changé.');
  process.exit(1);
}
await writeFile(OUT, JSON.stringify(decks, null, 2) + '\n');
console.log(`écrit ${decks.length} decks méta → ${OUT}`);
for (const d of decks) console.log(`  ${d.share ?? '?'}%  ${d.name}`);
