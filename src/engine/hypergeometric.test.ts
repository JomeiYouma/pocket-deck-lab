import { describe, expect, it } from 'vitest';
import { hyperAtLeast, hyperAtLeastOne, hyperPMF, multiHyper } from './hypergeometric';

describe('hypergeometric', () => {
  it('pmf sums to 1 over the support', () => {
    let s = 0;
    for (let k = 0; k <= 4; k++) s += hyperPMF(20, 4, 7, k);
    expect(s).toBeCloseTo(1, 10);
  });

  it('at-least-one of a 2-of in the opening 5 of a 20 deck', () => {
    // 1 - C(18,5)/C(20,5) = 1 - (8568/15504) = 0.447...
    expect(hyperAtLeastOne(20, 2, 5)).toBeCloseTo(0.447368, 5);
  });

  it('drawing the whole deck yields certainty', () => {
    expect(hyperAtLeast(20, 3, 20, 3)).toBeCloseTo(1, 10);
  });

  it('multiHyper matches the single-group formula', () => {
    const single = hyperAtLeastOne(20, 4, 6);
    const multi = multiHyper([4, 16], 6, (c) => c[0] >= 1);
    expect(multi).toBeCloseTo(single, 12);
  });

  it('multiHyper: P(>=1 Basic) with 10 basics in opening 5', () => {
    // 1 - C(10,5)/C(20,5) = 1 - 252/15504 = 0.98375...
    expect(multiHyper([10, 10], 5, (c) => c[0] >= 1)).toBeCloseTo(0.983746, 5);
  });
});
