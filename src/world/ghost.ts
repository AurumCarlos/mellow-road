import { wrapAngle } from '../core/math';

/**
 * Replay of a lap, independent of rendering: the car's pose sampled at a fixed
 * simulation rate, plus the lap time every few metres (the reference of the
 * live delta). Values are quantised to integers when recorded, so a ghost
 * replays the same whether it was just driven or loaded from storage; the
 * stored form packs them as varints of their 2nd (position, heading) or 1st
 * (attitude) differences, base64-encoded.
 */

export const GHOST_VERSION = 1;

/** Pose of the car at one simulation step. */
export interface GhostPose {
  x: number;
  y: number;
  z: number;
  heading: number;
  /** Front wheel angle (rad). */
  steer: number;
  /** Body roll and pitch on the suspension (rad). */
  roll: number;
  pitch: number;
  /** Attitude of the ground under the car (rad), as the chassis takes it. */
  groundRoll: number;
  groundPitch: number;
}

/** Channels of a pose sample, in storage order. */
const CHANNELS = ['x', 'y', 'z', 'heading', 'steer', 'roll', 'pitch', 'groundRoll', 'groundPitch'] as const;
const NCH = CHANNELS.length;
/** Quantisation step of each channel (m, rad). */
const QUANT = [0.01, 0.01, 0.01, 1e-4, 0.005, 0.005, 0.005, 0.005, 0.005];
/** Order of the differences stored: smooth channels compress best as 2nd differences. */
const ORDER = [2, 2, 2, 2, 1, 1, 1, 1, 1];
/** Lap times at the distance marks are kept to the millisecond. */
const SPLIT_QUANT = 0.001;

/** A recorded lap. */
export interface GhostLap {
  version: typeof GHOST_VERSION;
  /** Lap time (s). */
  time: number;
  /** Length of the lap it was driven on (m): a ghost from another layout is dropped. */
  lapLength: number;
  /** Time between two pose samples (s). */
  interval: number;
  /** Lap time of the first sample (s). */
  t0: number;
  /** Quantised samples, NCH integers each (heading unwrapped). */
  samples: Int32Array;
  /** Distance between two time marks (m). */
  splitStep: number;
  /** Quantised lap time (ms) at every splitStep metres from the line, mark 0 included. */
  splits: Int32Array;
}

export const sampleCount = (g: GhostLap): number => g.samples.length / NCH;

/** Lap time at which the ghost was at `d` metres from the line (linear between marks). */
export function referenceTime(g: GhostLap, d: number): number {
  const n = g.splits.length;
  const f = Math.max(0, d) / g.splitStep;
  const i = Math.floor(f);
  if (i >= n - 1) return g.splits[n - 1] * SPLIT_QUANT;
  return (g.splits[i] + (g.splits[i + 1] - g.splits[i]) * (f - i)) * SPLIT_QUANT;
}

/**
 * Live delta: time of the lap in progress minus the reference lap's time at
 * the same distance from the line (negative when ahead).
 */
export function lapDelta(ref: GhostLap, d: number, t: number): number {
  return t - referenceTime(ref, d);
}

/**
 * Pose of the ghost at a lap time (Catmull-Rom on position and heading,
 * linear on the rest). Returns false outside the recording.
 */
export function ghostPoseAt(g: GhostLap, t: number, out: GhostPose): boolean {
  const n = sampleCount(g);
  const f = (t - g.t0) / g.interval;
  if (n < 2 || f < 0 || f > n - 1) return false;
  const i = Math.min(Math.floor(f), n - 2);
  const u = f - i;
  const q = g.samples;
  const at = (k: number, c: number) => q[k * NCH + c];
  const o = out as unknown as Record<string, number>;
  for (let c = 0; c < NCH; c++) {
    const p1 = at(i, c), p2 = at(i + 1, c);
    let v: number;
    if (ORDER[c] === 2) {
      // Past either end, the neighbours are extrapolated so the curve keeps its speed.
      const p0 = i > 0 ? at(i - 1, c) : 2 * p1 - p2;
      const p3 = i + 2 < n ? at(i + 2, c) : 2 * p2 - p1;
      v = catmullRom(p0, p1, p2, p3, u);
    } else v = p1 + (p2 - p1) * u;
    o[CHANNELS[c]] = v * QUANT[c];
  }
  out.heading = wrapAngle(out.heading);
  return true;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (3 * p1 - p0 - 3 * p2 + p3) * u3);
}

/**
 * Records the lap in progress: a pose every `every` simulation steps and the
 * lap time at each `splitStep` metres (interpolated within the step).
 */
export class GhostRecorder {
  private samples: number[] = [];
  private splits: number[] = [];
  private steps = 0;
  private t0 = 0;
  private interval = 0;
  private heading = 0;

  constructor(
    /** Simulation steps between two pose samples (6 at 120 Hz = 20 samples/s). */
    readonly every = 6,
    readonly splitStep = 5,
  ) {}

  /** Starts a lap; `t` is the lap time already elapsed at the end of this step. */
  begin(t: number): void {
    this.samples = [];
    this.splits = [0];
    this.steps = 0;
    this.t0 = t;
  }

  get recording(): boolean {
    return this.splits.length > 0;
  }

  /**
   * Called every simulation step of the lap.
   * @param t lap time at the end of the step
   * @param dPrev, d distance from the line at the start and end of the step
   */
  step(dt: number, t: number, dPrev: number, d: number, pose: GhostPose): void {
    if (!this.recording) return;
    // Every mark passed for the first time gets its interpolated time.
    for (let k = this.splits.length; k * this.splitStep <= d; k++) {
      const mark = k * this.splitStep;
      const f = d > dPrev ? Math.min(1, Math.max(0, (mark - dPrev) / (d - dPrev))) : 1;
      this.splits.push(Math.round((t - dt * (1 - f)) / SPLIT_QUANT));
    }
    if (this.steps++ % this.every !== 0) return;
    if (this.samples.length === 0) {
      this.interval = dt * this.every;
      this.heading = pose.heading;
    } else this.heading += wrapAngle(pose.heading - this.heading);
    for (let c = 0; c < NCH; c++) {
      const v = c === 3 ? this.heading : (pose as unknown as Record<string, number>)[CHANNELS[c]];
      this.samples.push(Math.round(v / QUANT[c]));
    }
  }

  /** Closes the lap at its time; returns the recording, or null if there is none. */
  finish(time: number, lapLength: number): GhostLap | null {
    if (!this.recording || this.samples.length < 2 * NCH) {
      this.splits = [];
      return null;
    }
    // Marks missed at the very end (or skipped by a cut) close on the lap time.
    const splits = this.splits;
    const last = Math.floor(lapLength / this.splitStep);
    while (splits.length <= last) splits.push(Math.round(time / SPLIT_QUANT));
    const g: GhostLap = {
      version: GHOST_VERSION,
      time,
      lapLength,
      interval: this.interval,
      t0: this.t0,
      samples: Int32Array.from(this.samples),
      splitStep: this.splitStep,
      splits: Int32Array.from(splits.slice(0, last + 1)),
    };
    this.splits = [];
    return g;
  }

  /** Drops the lap in progress. */
  stop(): void {
    this.splits = [];
  }
}

// ------------------------------------------------------------- serialisation

/** Stored form: JSON with the sample and split streams as base64 varints. */
interface GhostJson {
  version: number;
  time: number;
  lapLength: number;
  interval: number;
  t0: number;
  count: number;
  splitStep: number;
  samples: string;
  splits: string;
}

export function serializeGhost(g: GhostLap): string {
  const n = sampleCount(g);
  const w = new ByteWriter();
  for (let c = 0; c < NCH; c++) {
    let a = 0, b = 0; // previous two values
    for (let k = 0; k < n; k++) {
      const v = g.samples[k * NCH + c];
      w.signed(ORDER[c] === 2 ? v - 2 * a + b : v - a);
      b = a;
      a = v;
    }
  }
  const sw = new ByteWriter();
  let prev = 0;
  for (const v of g.splits) {
    sw.signed(v - prev);
    prev = v;
  }
  const json: GhostJson = {
    version: g.version,
    time: g.time,
    lapLength: g.lapLength,
    interval: g.interval,
    t0: g.t0,
    count: n,
    splitStep: g.splitStep,
    samples: toBase64(w.bytes()),
    splits: toBase64(sw.bytes()),
  };
  return JSON.stringify(json);
}

/** Parses a stored ghost; null when corrupt or of an unknown version. */
export function parseGhost(text: string | null): GhostLap | null {
  if (!text) return null;
  try {
    const j = JSON.parse(text) as GhostJson;
    if (j.version !== GHOST_VERSION) return null;
    const nums = [j.time, j.lapLength, j.interval, j.t0, j.count, j.splitStep];
    if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v)) || j.count < 2 || j.interval <= 0 || j.splitStep <= 0) return null;
    const r = new ByteReader(fromBase64(j.samples));
    const samples = new Int32Array(j.count * NCH);
    for (let c = 0; c < NCH; c++) {
      let a = 0, b = 0;
      for (let k = 0; k < j.count; k++) {
        const e = r.signed();
        const v = ORDER[c] === 2 ? e + 2 * a - b : e + a;
        samples[k * NCH + c] = v;
        b = a;
        a = v;
      }
    }
    const sr = new ByteReader(fromBase64(j.splits));
    const splits: number[] = [];
    let prev = 0;
    while (!sr.done) splits.push((prev += sr.signed()));
    if (r.failed || sr.failed || splits.length < 2) return null;
    return { version: GHOST_VERSION, time: j.time, lapLength: j.lapLength, interval: j.interval, t0: j.t0, samples, splitStep: j.splitStep, splits: Int32Array.from(splits) };
  } catch {
    return null;
  }
}

class ByteWriter {
  private buf: number[] = [];
  /** Zigzag varint. */
  signed(v: number): void {
    let z = v < 0 ? -2 * v - 1 : 2 * v;
    while (z >= 128) {
      this.buf.push((z % 128) | 128);
      z = Math.floor(z / 128);
    }
    this.buf.push(z);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

class ByteReader {
  private i = 0;
  failed = false;
  constructor(private b: Uint8Array) {}
  get done(): boolean {
    return this.i >= this.b.length;
  }
  signed(): number {
    let z = 0, mul = 1;
    for (;;) {
      if (this.i >= this.b.length) {
        this.failed = true;
        return 0;
      }
      const byte = this.b[this.i++];
      z += (byte & 127) * mul;
      if (byte < 128) break;
      mul *= 128;
    }
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < b.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < b.length ? B64[n & 63] : '=';
  }
  return out;
}

export function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const c = i + k < clean.length ? B64.indexOf(clean[i + k]) : 0;
      if (c < 0) throw new Error('bad base64');
      n = (n << 6) | c;
    }
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}
