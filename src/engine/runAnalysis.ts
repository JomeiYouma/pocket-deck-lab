import type { Deck } from '../model/deck';
import type { GamePlan } from './plan';
import type { SubScoreKey } from './metrics/score';
import type { SpeedMode } from './sim/montecarlo';
import { analyzeDeck, type FullAnalysis } from './analyze';
import type { WorkerMessage, WorkerRequest } from './sim/worker';

export interface RunOptions {
  iterations?: number;
  weights?: Record<SubScoreKey, number>;
  speedMode?: SpeedMode;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Runs the full analysis in a Web Worker so the UI stays responsive.
 * Falls back to a synchronous run if workers are unavailable.
 */
export function runAnalysis(deck: Deck, plan: GamePlan | undefined, opts: RunOptions = {}): Promise<FullAnalysis> {
  const iterations = opts.iterations ?? 20000;

  if (typeof Worker === 'undefined') {
    return Promise.resolve(
      analyzeDeck(deck, plan, { iterations, weights: opts.weights, speedMode: opts.speedMode }),
    );
  }

  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(analyzeDeck(deck, plan, { iterations, weights: opts.weights, speedMode: opts.speedMode }));
      return;
    }

    worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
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
      // Fall back to a main-thread run rather than failing outright.
      try {
        resolve(analyzeDeck(deck, plan, { iterations, weights: opts.weights, speedMode: opts.speedMode }));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(e.message)));
      }
      worker.terminate();
    };

    worker.postMessage({
      deck,
      plan,
      iterations,
      weights: opts.weights,
      speedMode: opts.speedMode,
    } satisfies WorkerRequest);
  });
}
