/// <reference lib="webworker" />
import type { Deck } from '../../model/deck';
import { runBattleSet, type BattleAggregate, type BattleSetOptions } from './battle';

export interface BattleWorkerRequest {
  deckA: Deck;
  deckB: Deck;
  opts: BattleSetOptions;
}

export type BattleWorkerMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'result'; result: BattleAggregate }
  | { type: 'error'; message: string };

self.onmessage = (ev: MessageEvent<BattleWorkerRequest>) => {
  const { deckA, deckB, opts } = ev.data;
  try {
    const result = runBattleSet(deckA, deckB, {
      ...opts,
      onProgress: (done, total) => {
        (self as unknown as Worker).postMessage({ type: 'progress', done, total } satisfies BattleWorkerMessage);
      },
    });
    (self as unknown as Worker).postMessage({ type: 'result', result } satisfies BattleWorkerMessage);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    } satisfies BattleWorkerMessage);
  }
};
