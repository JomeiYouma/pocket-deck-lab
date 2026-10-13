// Builds the bundled card database from the Limitless TCG Pocket API
// (pocket.limitlesstcg.com/api/dm), which stays current with the newest sets.
//
//   node scripts/fetch-cards.mjs
//
// Writes:
//   src/data/pocket-cards.json   normalized cards (one entry per print)
//   src/data/evolutions.json     baseName -> { evolveFrom, stage }
//
// Note: /api/dm is Limitless's internal builder endpoint, not a documented
// public API. Be polite: modest concurrency, a real UA, run rarely.

import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://pocket.limitlesstcg.com';
const UA = 'pocket-deck-lab/0.1 (card db sync; local tool)';
const CONCURRENCY = 8;

const ENERGY_LETTER = {
  g: 'Grass', r: 'Fire', w: 'Water', l: 'Lightning', p: 'Psychic',
  f: 'Fighting', d: 'Darkness', m: 'Metal', n: 'Dragon', c: 'Colorless',
};
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

async function getJSON(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}
async function getText(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.text();
}

async function pool(items, worker, label) {
  const out = new Array(items.length);
  let i = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (i < items.length) {
        const idx = i++;
        try {
          out[idx] = await worker(items[idx]);
        } catch (e) {
          out[idx] = null;
          console.warn(`  skip ${label} ${JSON.stringify(items[idx])}: ${e.message}`);
        }
        if (++done % 200 === 0) console.log(`  ${label}: ${done}/${items.length}`);
      }
    }),
  );
  return out;
}

function parseCost(s) {
  if (!s) return [];
  return [...s.toLowerCase()].map((ch) => ENERGY_LETTER[ch] ?? 'Colorless');
}
function parseDamage(s) {
  const m = String(s ?? '').match(/\d+/);
  return m ? Number(m[0]) : 0;
}
function normStage(s) {
  return { basic: 'Basic', stage1: 'Stage1', stage2: 'Stage2' }[s] ?? (s ? 'Basic' : undefined);
}
function normTrainerType(s) {
  const t = cap(s ?? '');
  return ['Supporter', 'Item', 'Tool', 'Stadium'].includes(t) ? t : 'Item';
}

function normalize(raw, evolveFrom) {
  const isPokemon = raw.card_type === 'pokemon';
  const special = (raw.special ?? '').split(',').map((x) => x.trim());
  const isEX = special.includes('ex');
  const isMega = special.includes('mega');
  const baseName = raw.name.replace(/\s+ex$/i, '').trim();
  const num3 = String(raw.number).replace(/\D/g, '').padStart(3, '0');
  const image = `https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/pocket/${raw.set}/${raw.set}_${num3}_EN.webp`;

  const card = {
    id: `${raw.set}-${num3}`,
    name: raw.name,
    baseName,
    category: isPokemon ? 'Pokemon' : 'Trainer',
    setId: raw.set,
    rarity: raw.rarity != null ? String(raw.rarity) : undefined,
    image,
  };

  if (isPokemon) {
    const attacks = [];
    for (const n of [1, 2]) {
      const name = raw[`a${n}_name`];
      if (!name) continue;
      attacks.push({
        name,
        cost: parseCost(raw[`a${n}_cost`]),
        damage: parseDamage(raw[`a${n}_dmg`]),
        text: raw[`a${n}_effect`] || undefined,
      });
    }
    Object.assign(card, {
      hp: raw.hp ?? undefined,
      types: raw.type ? [cap(raw.type)] : [],
      stage: normStage(raw.stage),
      evolveFrom: evolveFrom || undefined,
      isEX,
      isMega,
      retreat: raw.retreat ?? undefined,
      weakness: raw.weakness ? cap(raw.weakness) : undefined,
      abilities: raw.ability_name ? [{ name: raw.ability_name, text: raw.ability_effect ?? '' }] : [],
      attacks,
    });
  } else {
    Object.assign(card, {
      trainerType: normTrainerType(raw.type),
      text: raw.effect || undefined,
    });
  }
  return card;
}

const EVOLVE_RX = /Evolves from\s*<a[^>]*>\s*([^<]+?)\s*<\/a>/i;

async function main() {
  console.log('Énumération des cartes…');
  const list = await getJSON(`${BASE}/api/dm/search?q=%20&lang=en`);
  // One representative print per unique gameplay card (data_id).
  const byId = new Map();
  for (const row of list) if (!byId.has(row.id)) byId.set(row.id, row);
  const refs = [...byId.values()];
  console.log(`${list.length} impressions → ${refs.length} cartes uniques.`);

  console.log('Récupération des fiches…');
  const raws = (
    await pool(
      refs,
      (ref) => getJSON(`${BASE}/api/dm/card?set=${encodeURIComponent(ref.set)}&number=${ref.number}&lang=en`),
      'fiche',
    )
  ).filter(Boolean);

  // evolveFrom lives only in the HTML page — fetch it once per non-basic family.
  const nonBasic = new Map(); // baseName -> {set, number}
  for (const r of raws) {
    if (r.card_type !== 'pokemon' || r.stage === 'basic') continue;
    const bn = r.name.replace(/\s+ex$/i, '').trim();
    if (!nonBasic.has(bn)) nonBasic.set(bn, r);
  }
  console.log(`Récupération des pré-évolutions (${nonBasic.size} familles)…`);
  const evoPairs = await pool(
    [...nonBasic.values()],
    async (r) => {
      const html = await getText(`${BASE}/cards/${r.set}/${String(r.number).replace(/\D/g, '')}`);
      const m = html.match(EVOLVE_RX);
      return [r.name.replace(/\s+ex$/i, '').trim(), m ? m[1].trim() : null];
    },
    'évolution',
  );
  const evolveFromByName = new Map(evoPairs.filter(Boolean));

  // Normalize the fetched fiche once per gameplay card...
  const normByDataId = new Map();
  for (const r of raws) {
    normByDataId.set(r.data_id, normalize(r, evolveFromByName.get(r.name.replace(/\s+ex$/i, '').trim())));
  }
  // ...then emit one entry per *print* so any "SET-NNN" id from a decklist resolves.
  const cards = [];
  const seenPrint = new Set();
  for (const row of list) {
    const base = normByDataId.get(row.id);
    if (!base) continue;
    const num3 = String(row.number).replace(/\D/g, '').padStart(3, '0');
    const id = `${row.set}-${num3}`;
    if (seenPrint.has(id)) continue;
    seenPrint.add(id);
    cards.push({
      ...base,
      id,
      dataId: row.id, // gameplay identity — prints of the same card share it
      setId: row.set,
      image: `https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/pocket/${row.set}/${row.set}_${num3}_EN.webp`,
    });
  }

  const evo = {};
  for (const c of cards) {
    if (c.category !== 'Pokemon' || !c.stage) continue;
    if (!evo[c.baseName] || (c.evolveFrom && !evo[c.baseName].evolveFrom)) {
      evo[c.baseName] = { evolveFrom: c.evolveFrom ?? null, stage: c.stage };
    }
  }

  await writeFile(resolve(ROOT, 'src/data/pocket-cards.json'), JSON.stringify(cards));
  await writeFile(resolve(ROOT, 'src/data/evolutions.json'), JSON.stringify(evo));
  const pk = cards.filter((c) => c.category === 'Pokemon').length;
  console.log(`écrit ${cards.length} cartes (${pk} Pokémon / ${cards.length - pk} Dresseur)`);
  console.log(`écrit ${Object.keys(evo).length} entrées d'évolution`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
