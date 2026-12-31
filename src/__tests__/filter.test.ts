import { describe, expect, it } from 'vitest';
import { OneEuroFilter1D } from '../input/OneEuroFilter';

describe('OneEuroFilter1D', () => {
  it('attenuates high-frequency stationary jitter by >60% in variance', () => {
    const filter = new OneEuroFilter1D({ minCutoff: 1.4, beta: 0.05, dCutoff: 1.0 });
    const raw: number[] = [];
    const filtered: number[] = [];
    const dt = 1 / 30;

    for (let i = 0; i < 120; i++) {
      // Deterministic alternating jitter around 0.5
      const noise = Math.sin(i * 2.1) * 0.03 + Math.cos(i * 3.7) * 0.02;
      const x = 0.5 + noise;
      raw.push(x);
      filtered.push(filter.filter(x, i * dt));
    }

    const variance = (arr: number[]) => {
      const slice = arr.slice(20);
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      return slice.reduce((s, v) => s + (v - mean) ** 2, 0) / slice.length;
    };

    const rawVar = variance(raw);
    const filtVar = variance(filtered);
    expect(filtVar).toBeLessThan(rawVar * 0.4); // >60% jitter variance reduction
  });

  it('tracks a fast step change rapidly with low latency', () => {
    const filter = new OneEuroFilter1D({ minCutoff: 1.6, beta: 0.25, dCutoff: 1.0 });
    const dt = 1 / 60;
    let out = 0;

    // Settle at 0
    for (let i = 0; i < 20; i++) {
      out = filter.filter(0, i * dt);
    }

    // Sudden swing step to 1.0; check after 6 frames (~100ms)
    for (let i = 20; i < 26; i++) {
      out = filter.filter(1.0, i * dt);
    }

    expect(out).toBeGreaterThan(0.82);
  });
});
