// Best-effort scraper for the Limitless "Play" meta deck list (Pokémon TCG Pocket).
// Shared by the dev-server sync endpoint (vite.config.ts) and `npm run sync-decks`.
// Limitless has no public API for this, so it parses HTML — expect breakage when
// their markup changes.

const BASE = 'https://play.limitlesstcg.com';
const SET_TOKEN = /^[a-z]\d[a-z]?$/i; // slug fragments like "b3", "a2", "b4a"

async function getText(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'pocket-deck-lab/0.1 (+meta sync)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.text();
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+\n/g, '\n');
}

/** Re-join list entries whose count / name / set-code got split onto separate lines. */
function normalizeListText(text) {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/^ *(\d+) *\n+/gm, '$1 ') // lone "2" line -> prefix of next line
    .replace(/\n+\(\s*([A-Za-z0-9][A-Za-z0-9 -]*\d)\s*\)/g, ' ($1)') // "(B3-79)" pulled back up
    .replace(/\b(energy)\b\s*:?\s*\n+/gi, '$1: '); // "Energy:" then type on next line
}

function nameFromSlug(slug) {
  return slug
    .split('-')
    .filter((w) => w && !SET_TOKEN.test(w))
    .map((w) => (w === 'ex' ? 'ex' : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

function shareForSlug(listHtml, slug) {
  const i = listHtml.indexOf(`/decks/${slug}?`);
  if (i < 0) return undefined;
  const window = listHtml.slice(i, i + 600);
  const m = window.match(/(\d+\.\d+)\s*%/);
  return m ? Number(m[1]) : undefined;
}

/** Parse a decklist page's stripped text into { energyTypes, cards:[{count,name,setId,number}] }. */
const ZONE_TYPES = ['Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal'];
const HEADER_RX = /^(pok[eé]mon|trainer|energy|supporter|item|tool|stadium)\s*(\(\d+\)|:|-|$)/i;

function parseDecklist(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const cards = [];
  const energyTypes = [];
  for (const line of lines) {
    if (/^energy\b/i.test(line)) {
      for (const t of ZONE_TYPES) if (new RegExp(`\\b${t}\\b`, 'i').test(line)) energyTypes.push(t);
      continue;
    }
    // "2 Riolu (B3-79)" / "1 Frigibax (P-B-37)" / "2 Professor's Research"
    const m = line.match(/^(\d+)\s+(.+?)(?:\s+\(([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)-(\d+)\))?$/);
    if (!m) continue;
    const count = Number(m[1]);
    const name = m[2].trim();
    if (count < 1 || count > 4 || /^\d/.test(name) || HEADER_RX.test(line)) continue;
    cards.push({
      count,
      name,
      setId: m[3] ? m[3].toUpperCase() : undefined,
      number: m[4] ? m[4].padStart(3, '0') : undefined,
    });
  }
  return { energyTypes: [...new Set(energyTypes)], cards };
}

function toListString(name, parsed) {
  const line = (c) => `${c.count} ${c.name}${c.setId && c.number ? ` ${c.setId}-${c.number}` : ''}`;
  return [
    `Name: ${name}`,
    parsed.energyTypes.length ? `Energy: ${parsed.energyTypes.join(', ')}` : '',
    '',
    '# Deck',
    ...parsed.cards.map(line),
    '',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

export async function scrapeMeta(limit = 12) {
  const listHtml = await getText(`${BASE}/decks?game=POCKET&format=standard`);
  const slugs = [];
  const re = /\/decks\/([a-z0-9-]+)\?game=POCKET/gi;
  let m;
  while ((m = re.exec(listHtml))) if (!slugs.includes(m[1])) slugs.push(m[1]);

  const out = [];
  for (const slug of slugs.slice(0, limit)) {
    try {
      const archHtml = await getText(`${BASE}/decks/${slug}?game=POCKET&format=standard`);
      const dl = archHtml.match(/href="(\/tournament\/[^"]+?\/decklist)"/i);
      if (!dl) continue;
      const parsed = parseDecklist(normalizeListText(stripHtml(await getText(`${BASE}${dl[1]}`))));
      const total = parsed.cards.reduce((n, c) => n + c.count, 0);
      if (total < 15) continue;
      const name = nameFromSlug(slug);
      out.push({ name, share: shareForSlug(listHtml, slug), list: toListString(name, parsed) });
    } catch {
      /* skip this archetype */
    }
  }
  return out;
}
