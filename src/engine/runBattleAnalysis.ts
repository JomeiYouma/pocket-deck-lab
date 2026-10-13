import type { Deck } from '../model/deck';
import { runBattleSet, type BattleAggregate, type BattleSetOptions } from './sim/battle';
import type { BattleWorkerMessage, BattleWorkerRequest } from './sim/battleWorker';

/**
 * Runs a set of head-to-head battles in a Web Worker so the UI stays
 * responsive. Falls back to a synchronous run if workers are unavailable.
 */
export function runBattleAnalysis(deckA: Deck, deckB: Deck, opts: BattleSetOptions = {}): Promise<BattleAggregate> {
  if (typeof Worker === 'undefined') {
    return Promise.resolve(runBattleSet(deckA, deckB, opts));
  }

  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sim/battleWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(runBattleSet(deckA, deckB, opts));
      return;
    }

    worker.onmessage = (ev: MessageEvent<BattleWorkerMessage>) => {
      const msg = ev.data;
      if (msg.type === 'progress') opts.onProgress?.(msg.done, msg.total);
      else if (msg.type === 'result') {
        resolve(msg.result);
        worker.terminate();
      } else {
        reject(new Error(msg.message));
        worker.terminate();
      }
    };
    worker.onerror = (e) => {
      try {
        resolve(runBattleSet(deckA, deckB, opts));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(e.message)));
      }
      worker.terminate();
    };

    // `onProgress` is a function and can't cross the structured-clone boundary.
    const { onProgress: _onProgress, ...cloneableOpts } = opts;
    worker.postMessage({ deckA, deckB, opts: cloneableOpts } satisfies BattleWorkerRequest);
  });
}
