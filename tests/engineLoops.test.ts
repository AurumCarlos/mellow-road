import { describe, expect, it } from 'vitest';
import { CopyHopper, HOP_FADE, copyMatch, copyOffsets, crossfade, cycleSamples, evenLevel, seamSamples } from '../src/core/engineLoops';

const SR = 44100;

/** Deterministic random numbers in [0, 1). */
function lcg(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/**
 * A synthetic engine recording: firing pulses (six harmonics of rpm·cyl/120
 * Hz, each wandering slowly in level, as a real exhaust note does) over
 * low-passed noise, `seconds` long, optionally swelling and fading every
 * `pulse` seconds.
 */
function engine(rpm: number, cyl: number, seconds: number, pulse = 0, seed = 1): Float32Array {
  const rnd = lcg(seed);
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  const f = (rpm * cyl) / 120;
  const amp = [1, 0.5, 0.33, 0.25, 0.2, 0.17];
  const drift = amp.map(() => 0);
  let phase = 0, noise = 0;
  for (let i = 0; i < n; i++) {
    phase += f / SR;
    if (i % 64 === 0) for (let k = 0; k < 6; k++) drift[k] = 0.995 * drift[k] + 0.06 * (rnd() * 2 - 1);
    let v = 0;
    for (let k = 0; k < 6; k++) v += amp[k] * (1 + drift[k] * 4) * Math.sin(2 * Math.PI * (k + 1) * phase + k);
    noise = 0.9 * noise + 0.1 * (rnd() * 2 - 1);
    const swell = pulse ? 1 + 0.4 * Math.sin((2 * Math.PI * i) / (pulse * SR)) : 1;
    x[i] = (0.15 * v + 0.8 * noise) * swell;
  }
  return x;
}

/** Loudness (dB) over windows of `w` seconds. */
function envelope(x: Float32Array, w: number): number[] {
  const n = Math.round(w * SR);
  const db: number[] = [];
  for (let i = 0; i + n <= x.length; i += n) {
    let e = 0;
    for (let j = 0; j < n; j++) e += x[i + j] * x[i + j];
    db.push(10 * Math.log10(e / n));
  }
  return db;
}

function sd(v: number[]): number {
  const m = v.reduce((a, b) => a + b) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
}

/** Largest jump between consecutive samples, against the 99th percentile of jumps. */
function wrapJump(y: Float32Array): number {
  const steps: number[] = [];
  for (let i = 1; i < y.length; i++) steps.push(Math.abs(y[i] - y[i - 1]));
  steps.sort((a, b) => a - b);
  return Math.abs(y[0] - y[y.length - 1]) / steps[Math.floor(steps.length * 0.99)];
}

/**
 * Plays a loop for `seconds` at rate 1 the way LoopVoices does: three copies,
 * one heard at a time, hopping when the CopyHopper says, with the crossfade
 * normalised by the local match. Returns the output and the hop times (s).
 */
function play(x: Float32Array, rpm: number, seconds: number, seed: number): { y: Float32Array; hops: number[] } {
  const offsets = copyOffsets(x, rpm, SR);
  const match = copyMatch(x, offsets, SR);
  const hopper = new CopyHopper(3, lcg(seed));
  const n = Math.round(seconds * SR), fade = Math.round(HOP_FADE * SR), frame = SR / 60;
  const y = new Float32Array(n);
  const hops: number[] = [];
  let cur = hopper.current, from = cur, at = -fade, rho = 0;
  const read = (k: number, i: number) => x[(i + offsets[k]) % x.length];
  for (let i = 0; i < n; i++) {
    if (i % frame === 0) {
      const j = Math.floor((i % x.length) / (0.01 * SR)) % match[0][0].length;
      const c = hopper.current;
      const hop = hopper.step(1 / 60, (b) => match[c][b][j]);
      if (hop) [from, cur, rho, at] = [c, hop.to, hop.rho, i];
      if (hop) hops.push(i / SR);
    }
    if (i - at < fade) {
      const [a, b] = crossfade((i - at) / fade, rho);
      y[i] = read(from, i) * a + read(cur, i) * b;
    } else y[i] = read(cur, i);
  }
  return { y, hops };
}

/** Mean best correlation of 50 ms stretches with the stretch `lag` samples later (±0.5 %). */
function repeats(y: Float32Array, lag: number): number {
  const seg = Math.round(0.05 * SR), reach = Math.round(lag * 0.005);
  let sum = 0;
  for (let k = 0; k < 30; k++) {
    const t = Math.round((k / 30) * (y.length - lag - reach - seg - 1));
    let best = -1;
    for (let d = -reach; d <= reach; d++) {
      let ab = 0, aa = 0, bb = 0;
      for (let i = 0; i < seg; i++) {
        const p = y[t + i], q = y[t + lag + d + i];
        ab += p * q;
        aa += p * p;
        bb += q * q;
      }
      best = Math.max(best, ab / Math.sqrt(aa * bb));
    }
    sum += best;
  }
  return sum / 30;
}

describe('engine loop seams', () => {
  it('trims decoder padding and blends a clicking seam into whole engine cycles', () => {
    const rpm = 2300;
    const raw = engine(rpm, 4, 1.83);
    const padded = new Float32Array(raw.length + 1500);
    padded.set(raw, 529);
    expect(wrapJump(raw)).toBeGreaterThan(3);
    const y = seamSamples(padded, rpm, SR);
    expect(wrapJump(y)).toBeLessThan(1);
    const cycles = y.length / cycleSamples(rpm, SR);
    expect(Math.abs(cycles - Math.round(cycles)) * cycleSamples(rpm, SR)).toBeLessThanOrEqual(1);
    // Across the seam, played twice in a row, the level holds.
    const twice = new Float32Array(y.length * 2);
    twice.set(y);
    twice.set(y, y.length);
    const env = envelope(twice.subarray(y.length - 0.2 * SR, y.length + 0.2 * SR), 0.02);
    expect(Math.max(...env) - Math.min(...env)).toBeLessThan(3);
  });

  it('evens out a recording that swells and fades on its own', () => {
    const x = engine(4100, 6, 1.6, 0.53);
    const before = sd(envelope(x, 0.1));
    evenLevel(x, cycleSamples(4100, SR));
    const after = sd(envelope(x, 0.1));
    console.log('loudness swell (100 ms windows):', before.toFixed(2), 'dB ->', after.toFixed(2), 'dB');
    expect(before).toBeGreaterThan(1.5);
    expect(after).toBeLessThan(0.3);
  });
});

describe('engine loop copies', () => {
  it('places the copies away from a loudness pattern repeating at a third of the loop', () => {
    const x = engine(4100, 6, 1.5, 0.5);
    const offsets = copyOffsets(x, 4100, SR);
    for (const o of offsets.slice(1)) {
      const third = (o / x.length) * 3;
      expect(Math.abs(third - Math.round(third))).toBeGreaterThan(0.2);
    }
  });

  it('a steady rpm no longer repeats the loop, without dips at the hops', () => {
    const rpm = 7140;
    const x = seamSamples(engine(rpm, 8, 1.0, 0, 3), rpm, SR);
    const once = new Float32Array(10 * SR);
    for (let i = 0; i < once.length; i++) once[i] = x[i % x.length];
    const { y, hops } = play(x, rpm, 10, 5);
    const exact = repeats(once, x.length);
    const hopped = repeats(y, x.length);
    const elsewhere = repeats(y, Math.round(x.length * 0.77));
    console.log(`loop repetition at its period: ${exact.toFixed(2)} looped, ${hopped.toFixed(2)} hopping (${hops.length} hops; ${elsewhere.toFixed(2)} at another lag)`);
    expect(exact).toBeGreaterThan(0.99);
    expect(hops.length).toBeGreaterThan(10);
    // Hopping brings the repetition at the loop's period down to about what any other lag shows.
    expect(hopped).toBeLessThan(elsewhere + 0.25);
    expect(hopped).toBeLessThan(exact - 0.3);
    // No dip or swell at the hops: 20 ms loudness within 2 dB of the median.
    const env = envelope(y, 0.02);
    const median = [...env].sort((a, b) => a - b)[env.length >> 1];
    for (const v of env) expect(Math.abs(v - median)).toBeLessThan(2);
  });
});
