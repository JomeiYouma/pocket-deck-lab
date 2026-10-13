/// <reference lib="webworker" />
import type { Deck } from '../../model/deck';
import type { GamePlan } from '../plan';
import type { SubScoreKey } from '../metrics/score';
import type { SpeedMode } from './montecarlo';
import { analyzeDeck, type FullAnalysis } from '../analyze';

export interface WorkerRequest {
  deck: Deck;
  plan?: GamePlan;
  iterations: number;
  weights?: Record<SubScoreKey, number>;
  speedMode?: SpeedMode;
}

export type WorkerMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'result'; result: FullAnalysis }
  | { type: 'error'; message: string };

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const { deck, plan, iterations, weights, speedMode } = ev.data;
  try {
    const result = analyzeDeck(deck, plan, {
      iterations,
      weights,
      speedMode,
      onProgress: (done, total) => {
        (self as unknown as Worker).postMessage({ type: 'progress', done, total } satisfies WorkerMessage);
      },
    });
    (self as unknown as Worker).postMessage({ type: 'result', result } satisfies WorkerMessage);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    } satisfies WorkerMessage);
  }
};
