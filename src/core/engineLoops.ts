/**
 * Playing a short engine recording for as long as the revs hold without it
 * sounding like a loop. Two problems, two fixes:
 *
 * - The seam. A loop whose last sample does not lead into its first clicks
 *   once per turn, and decoders may add a few samples of padding at either
 *   end. `seamSamples` trims the padding, blends the tail over the head,
 *   whole engine cycles apart, at constant power, and evens out the level
 *   cycle by cycle (some recordings pulse on their own).
 * - The repetition. Even a clean loop of one to three seconds repeats its
 *   texture, which the ear catches at a steady rpm. `LoopVoices` keeps three
 *   copies of it running at offsets where they sound least alike and hops
 *   from one to
 *   another at irregular moments, so what is heard never comes back in the
 *   same order. Two stretches of a recording only blend smoothly where they
 *   happen to be alike, so a hop waits (a little) for a moment where the two
 *   copies match, and its crossfade is normalised by how well they match
 *   there: no dip, no swell.
 *
 * The sample maths and the hopping are pure (testable without WebAudio);
 * `LoopVoices` wires them to nodes.
 */

/** Amplitude under which the ends of a decoded loop count as decoder padding. */
const PADDING = 1e-4;
/** Shortest blend of the tail over the head (s); rounded up to whole engine cycles. */
const SEAM = 0.04;
/** Copies of each loop. */
export const COPIES = 3;
/** Crossfade (s) of a hop between copies, and the resolution (s) of where copies match. */
export const HOP_FADE = 0.08;
const MATCH_STEP = 0.01;
/**
 * A hop may be taken where the copies match at least this well, at a random
 * one of those moments (on average this long after the first, s), or once it
 * is this late (s).
 */
const GOOD_MATCH = 0.3;
const PICK = 0.1;
const MAX_DELAY = 0.4;
/** Steps of the crossfade curves. */
const CURVE_STEPS = 16;

/** Engine cycle (two revolutions) in samples. */
export function cycleSamples(rpm: number, sampleRate: number): number {
  return (120 / rpm) * sampleRate;
}

/** Normalised correlation of x from a and from b (circularly) over n samples. */
export function correlation(x: Float32Array, a: number, b: number, n: number): number {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) {
    const p = x[(a + i) % x.length], q = x[(b + i) % x.length];
    ab += p * q;
    aa += p * p;
    bb += q * q;
  }
  return ab / (Math.sqrt(aa * bb) || 1);
}

/**
 * Weights of a crossfade from one signal to another at constant power, given
 * how alike they are (ρ): plain equal-power for unrelated signals, closer to
 * linear for similar ones. `u` runs from 0 (all `from`) to 1 (all `to`).
 */
export function crossfade(u: number, rho: number): [number, number] {
  const k = u * Math.PI * 0.5;
  const out = Math.cos(k), into = Math.sin(k);
  const norm = Math.sqrt(Math.max(0.25, 1 + 2 * out * into * rho));
  return [out / norm, into / norm];
}

/**
 * Evens out the loudness of a loop from one engine cycle to the next
 * (circularly): divides by the RMS over one cycle, centred, then restores the
 * overall level. A recording that swells and fades on its own would otherwise
 * pulse at its own rhythm however it is played. The firing pulses inside a
 * cycle are kept.
 */
export function evenLevel(y: Float32Array, cycle: number): void {
  const n = y.length;
  const w = Math.min(Math.round(cycle / 2), Math.floor(n / 2));
  if (w < 1) return;
  const at = (i: number) => y[((i % n) + n) % n];
  const p = new Float64Array(n + 2 * w + 1);
  for (let i = -w; i < n + w; i++) p[i + w + 1] = p[i + w] + at(i) * at(i);
  let total = 0;
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    env[i] = Math.sqrt((p[i + 2 * w] - p[i]) / (2 * w)) + 1e-9;
    total += y[i] * y[i];
  }
  const rms = Math.sqrt(total / n);
  for (let i = 0; i < n; i++) y[i] *= rms / env[i];
}

/**
 * A loop ready to play: decoder padding trimmed, the tail blended over the
 * head (so it is a whole number of engine cycles long and the level neither
 * dips nor swells across the seam), then its loudness evened out cycle by
 * cycle.
 */
export function seamSamples(raw: Float32Array, rpm: number, sampleRate: number): Float32Array {
  let a = 0, b = raw.length;
  while (a < b && Math.abs(raw[a]) < PADDING) a++;
  while (b > a && Math.abs(raw[b - 1]) < PADDING) b--;
  const x = raw.subarray(a, b);
  const cycle = cycleSamples(rpm, sampleRate);
  const cycles = Math.floor((x.length - SEAM * sampleRate) / cycle);
  if (cycles < 2) return x.slice();
  const n = Math.round(cycles * cycle);
  const fade = x.length - n;
  const rho = correlation(x, n, 0, fade);
  const y = x.slice(0, n);
  for (let i = 0; i < fade; i++) {
    const [tail, head] = crossfade(i / fade, rho);
    y[i] = x[n + i] * tail + x[i] * head;
  }
  evenLevel(y, cycle);
  return y;
}

/** `seamSamples` on a decoded buffer (first channel), as a new mono buffer. */
export function seamBuffer(ctx: BaseAudioContext, raw: AudioBuffer, rpm: number): AudioBuffer {
  const y = seamSamples(raw.getChannelData(0), rpm, raw.sampleRate);
  const out = ctx.createBuffer(1, y.length, raw.sampleRate);
  out.copyToChannel(y, 0);
  return out;
}

/** Loudness of x (dB) over consecutive windows of `w` samples. */
function envelope(x: Float32Array, w: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + w <= x.length; i += w) {
    let e = 0;
    for (let j = 0; j < w; j++) e += x[i + j] * x[i + j];
    out.push(10 * Math.log10(e / w + 1e-12));
  }
  return out;
}

/**
 * Start offsets (samples) of the three copies, in whole engine cycles. Many
 * recordings swell and fade in a pattern that repeats within the loop (often
 * near a third of it); two copies offset by that much would sound the same
 * and hopping between them would change nothing. So the offsets, between a
 * fifth and four fifths of the loop and at least a fifth apart, are those
 * whose loudness patterns (20 ms windows) resemble each other least.
 */
export function copyOffsets(x: Float32Array, rpm: number, sampleRate: number): number[] {
  const cycle = cycleSamples(rpm, sampleRate);
  const env = envelope(x, Math.round(0.02 * sampleRate));
  const n = env.length;
  if (n < 10) return [0, Math.round(x.length / 3), Math.round((2 * x.length) / 3)];
  const mean = env.reduce((p, q) => p + q) / n;
  const d = env.map((v) => v - mean);
  const power = d.reduce((p, q) => p + q * q, 0) || 1;
  // Circular correlation of the loudness pattern with itself, k windows later.
  const like = d.map((_, k) => d.reduce((s, v, i) => s + v * d[(i + k) % n], 0) / power);
  const lo = Math.ceil(n / 5), hi = Math.floor((4 * n) / 5), gap = Math.ceil(n / 5);
  let best = [lo, hi], worst = Infinity;
  for (let a = lo; a <= hi; a++) {
    for (let b = a + gap; b <= hi; b++) {
      const w = Math.max(like[a], like[b], like[b - a]);
      if (w < worst) [best, worst] = [[a, b], w];
    }
  }
  const whole = (k: number) => Math.round(Math.round((k * x.length) / n / cycle) * cycle) % x.length;
  return [0, whole(best[0]), whole(best[1])];
}

/**
 * How well copies a and b match around each point of the loop: their
 * correlation over HOP_FADE from loop position p (of the first copy), every
 * MATCH_STEP. `match[a][b][j]` is for p = j·MATCH_STEP.
 */
export function copyMatch(x: Float32Array, offsets: number[], sampleRate: number): Float32Array[][] {
  const step = Math.round(MATCH_STEP * sampleRate);
  const n = Math.round(HOP_FADE * sampleRate);
  const points = Math.ceil(x.length / step);
  const match = offsets.map(() => offsets.map(() => new Float32Array(points)));
  for (let a = 0; a < offsets.length; a++) {
    for (let b = a + 1; b < offsets.length; b++) {
      for (let j = 0; j < points; j++) {
        const r = correlation(x, j * step + offsets[a], j * step + offsets[b], n);
        match[a][b][j] = match[b][a][j] = r;
      }
    }
  }
  return match;
}

/**
 * Which copy is heard. Every 0.25 to 0.7 s it is time to hop to another one;
 * the hop is taken at a random moment where one matches the current copy at
 * least GOOD_MATCH (to a random one if both do), or after MAX_DELAY to the
 * best match available. Taking the first good moment every time would land
 * the hops on the same few points of the loop and bring back a rhythm.
 */
export class CopyHopper {
  current: number;
  private wait: number;

  constructor(
    private readonly copies = COPIES,
    private readonly rng: () => number = Math.random,
  ) {
    this.current = Math.floor(rng() * copies);
    this.wait = this.interval();
  }

  private interval(): number {
    return 0.25 + 0.45 * this.rng();
  }

  /**
   * Advances by dt. `match(b)` is how well copy b matches the current one
   * right now. Returns the copy hopped to and that match, or null.
   */
  step(dt: number, match: (b: number) => number): { to: number; rho: number } | null {
    this.wait -= dt;
    if (this.wait > 0) return null;
    const others = Array.from({ length: this.copies - 1 }, (_, i) => (this.current + 1 + i) % this.copies);
    const good = others.filter((b) => match(b) >= GOOD_MATCH);
    let to: number;
    if (good.length && this.rng() < 1 - Math.exp(-dt / PICK)) to = good[Math.floor(this.rng() * good.length)];
    else if (this.wait <= -MAX_DELAY) to = others.reduce((p, q) => (match(q) > match(p) ? q : p));
    else return null;
    const rho = match(to);
    this.current = to;
    this.wait = this.interval();
    return { to, rho };
  }
}

/** Time constant (s) of the playback rate following the engine. */
const RATE_TC = 0.03;

/**
 * One loop of an engine bank: COPIES copies sharing one playback rate, one
 * heard at a time, hopping as a CopyHopper says. It follows where in the loop
 * the copies are by integrating the playback rate exactly as WebAudio applies
 * it (each frame's setTargetAtTime). `out` carries the loop's weight in the
 * bank.
 */
export class LoopVoices {
  readonly out: GainNode;
  private readonly src: AudioBufferSourceNode[] = [];
  private readonly gain: GainNode[] = [];
  private readonly match: Float32Array[][];
  private readonly hopper = new CopyHopper();
  private readonly length: number;
  private readonly sampleRate: number;
  /** Position of the first copy in the loop (samples), the actual rate, its target and when that was set. */
  private pos: number;
  private rate = 1;
  private target = 1;
  private last: number;

  constructor(ctx: BaseAudioContext, buffer: AudioBuffer, rpm: number, dest: AudioNode) {
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    const x = buffer.getChannelData(0);
    this.length = x.length;
    this.sampleRate = buffer.sampleRate;
    const offsets = copyOffsets(x, rpm, buffer.sampleRate);
    this.match = copyMatch(x, offsets, buffer.sampleRate);
    this.pos = Math.floor(Math.random() * x.length);
    this.last = ctx.currentTime;
    for (let k = 0; k < offsets.length; k++) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = k === this.hopper.current ? 1 : 0;
      src.connect(g).connect(this.out);
      // All start together, so their distances in the loop stay exactly as set.
      src.start(this.last, ((this.pos + offsets[k]) % x.length) / buffer.sampleRate);
      this.src.push(src);
      this.gain.push(g);
    }
  }

  /** Hops between copies when due, and sets the playback rate and the weight in the bank. */
  update(dt: number, t: number, rate: number, weight: number): void {
    // Advance the position: the rate glides from `this.rate` towards `this.target` since `this.last`.
    const span = Math.max(0, t - this.last);
    const decay = Math.exp(-span / RATE_TC);
    this.pos = (this.pos + this.sampleRate * (this.target * span + (this.rate - this.target) * RATE_TC * (1 - decay))) % this.length;
    this.rate = this.target + (this.rate - this.target) * decay;
    this.target = rate;
    this.last = t;
    const from = this.hopper.current;
    const j = Math.floor(this.pos / (MATCH_STEP * this.sampleRate)) % this.match[0][0].length;
    const hop = this.hopper.step(dt, (b) => this.match[from][b][j]);
    if (hop) {
      const out = new Float32Array(CURVE_STEPS), into = new Float32Array(CURVE_STEPS);
      for (let i = 0; i < CURVE_STEPS; i++) [out[i], into[i]] = crossfade(i / (CURVE_STEPS - 1), hop.rho);
      const len = HOP_FADE / Math.max(0.25, rate);
      this.gain[from].gain.cancelScheduledValues(t);
      this.gain[hop.to].gain.cancelScheduledValues(t);
      this.gain[from].gain.setValueCurveAtTime(out, t, len);
      this.gain[hop.to].gain.setValueCurveAtTime(into, t, len);
    }
    for (const s of this.src) s.playbackRate.setTargetAtTime(rate, t, RATE_TC);
    this.out.gain.setTargetAtTime(weight, t, 0.04);
  }

  stop(): void {
    for (let k = 0; k < this.src.length; k++) {
      this.src[k].stop();
      this.src[k].disconnect();
      this.gain[k].disconnect();
    }
    this.out.disconnect();
  }
}
