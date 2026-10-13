// Exact hypergeometric probabilities for a 20-card deck.
// Everything is computed from a table of log-factorials to stay numerically safe.

const MAXN = 128;
const LOG_FACT: number[] = (() => {
  const t = new Array(MAXN + 1);
  t[0] = 0;
  for (let i = 1; i <= MAXN; i++) t[i] = t[i - 1] + Math.log(i);
  return t;
})();

function logC(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  return LOG_FACT[n] - LOG_FACT[k] - LOG_FACT[n - k];
}

/** P(exactly k successes) drawing `draw` cards without replacement from N with K successes. */
export function hyperPMF(N: number, K: number, draw: number, k: number): number {
  if (k < 0 || k > K || draw - k < 0 || draw - k > N - K) return 0;
  return Math.exp(logC(K, k) + logC(N - K, draw - k) - logC(N, draw));
}

/** P(at least `atLeast` successes). */
export function hyperAtLeast(N: number, K: number, draw: number, atLeast: number): number {
  if (atLeast <= 0) return 1;
  const hi = Math.min(K, draw);
  let p = 0;
  for (let k = atLeast; k <= hi; k++) p += hyperPMF(N, K, draw, k);
  return Math.min(1, Math.max(0, p));
}

/** P(at least one success). */
export function hyperAtLeastOne(N: number, K: number, draw: number): number {
  return hyperAtLeast(N, K, draw, 1);
}

/**
 * Multivariate hypergeometric: enumerate every way to split `draw` cards across
 * `categorySizes`, summing the probability of the draws where `predicate(counts)` holds.
 * Category count is tiny (<= ~5) and draw <= ~12, so this is cheap and exact.
 */
export function multiHyper(
  categorySizes: number[],
  draw: number,
  predicate: (counts: number[]) => boolean,
): number {
  const N = categorySizes.reduce((a, b) => a + b, 0);
  const logDenom = logC(N, draw);
  const counts = new Array(categorySizes.length).fill(0);
  let total = 0;

  const recurse = (idx: number, remaining: number, logNum: number) => {
    if (idx === categorySizes.length - 1) {
      const last = remaining;
      if (last < 0 || last > categorySizes[idx]) return;
      counts[idx] = last;
      if (predicate(counts)) {
        total += Math.exp(logNum + logC(categorySizes[idx], last) - logDenom);
      }
      return;
    }
    const maxHere = Math.min(categorySizes[idx], remaining);
    for (let c = 0; c <= maxHere; c++) {
      counts[idx] = c;
      recurse(idx + 1, remaining - c, logNum + logC(categorySizes[idx], c));
    }
  };

  recurse(0, draw, 0);
  return Math.min(1, Math.max(0, total));
}
