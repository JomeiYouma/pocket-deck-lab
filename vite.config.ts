/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { scrapeMeta } from './scripts/limitless-scrape.mjs';

/** Dev-only endpoint that scrapes the Limitless meta list server-side (no CORS). */
function limitlessSync(): Plugin {
  const cache = new Map<number, { at: number; body: string }>();
  const TTL = 15 * 60 * 1000;
  return {
    name: 'limitless-sync',
    configureServer(server) {
      server.middlewares.use('/api/limitless/meta', async (req, res) => {
        const reqUrl = (req as { url?: string }).url ?? '';
        const limit = Number(new URL(reqUrl, 'http://x').searchParams.get('limit') ?? 12);
        try {
          const hit = cache.get(limit);
          if (!hit || Date.now() - hit.at > TTL) {
            const decks = await scrapeMeta(limit);
            cache.set(limit, { at: Date.now(), body: JSON.stringify({ decks, fetchedAt: Date.now() }) });
          }
          res.setHeader('content-type', 'application/json');
          res.end(cache.get(limit)!.body);
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), limitlessSync()],
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
