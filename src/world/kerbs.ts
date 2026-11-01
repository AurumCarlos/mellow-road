import { smoothstep } from '../core/math';

/**
 * Kerbs: the kinds that line a circuit and the shape of each, in track
 * coordinates (`along` the lap, `into` the kerb from the edge of the
 * asphalt). Pure simulation (no three, no DOM, nothing random): the road
 * mesh draws the very profile the wheels roll over.
 *
 *  - flat: a painted strip 1 cm proud of the track, laid in 1 m blocks;
 *  - standard: ramps up from the track over 30 cm to a 3 cm body topped by
 *    2 cm sawtooth ridges every 30 cm (5 cm at the crest, the height the
 *    kerbs had before they had a profile), and back down over its outer
 *    30 cm, so a car running wide rolls off it rather than drops;
 *  - high: the same, taller (5 cm body, 3 cm ridges every 50 cm);
 *  - sausage: a flat strip with a 12 cm rounded hump along its outer half,
 *    there to stop cars cutting a chicane. Only laid where manual trackside
 *    data puts one: no rule ever invents a sausage.
 *
 * The 30 cm pitch of the standard ridges is what an onboard camera hears: a
 * 150–250 Hz buzz at 160–270 km/h (frequency = speed ÷ pitch).
 */
export type KerbType = 'flat' | 'standard' | 'high' | 'sausage';
/** Every kerb type, in a fixed order (the packed trackside files index it). */
export const KERB_TYPES: readonly KerbType[] = ['flat', 'standard', 'high', 'sausage'];

/** Width of the kerb band beside the asphalt (m). */
export const KERB_WIDTH = 1.2;

/** Grip of a (painted) kerb and its rolling resistance, as a share of the load. */
export const KERB_GRIP = 0.95;
export const KERB_DRAG = 0.004;
/** Wet paint holds even less than the wet track: grip factor on top of the rain's. */
export const WET_PAINT = 0.6;

/** A kerb laid by hand on a stretch of one side: [s0, s1) along the lap (s0 < s1 ≤ length). */
export interface KerbZone {
  s0: number;
  s1: number;
  /** +1: left of the track, −1: right. */
  side: 1 | -1;
  type: KerbType;
}

interface KerbShape {
  /** Breakpoints across the band (m from the asphalt edge, 0 … KERB_WIDTH). */
  u: readonly number[];
  /** Height of the kerb's body at each breakpoint (m). */
  base: readonly number[];
  /** Height of the ridges on top of the body at each breakpoint (m), 0 where smooth. */
  ridge: readonly number[];
  /** Spacing along the track of what the tyres feel and hear: ridges, or the joints between blocks (m). */
  pitch: number;
  /** How loud the rumble is, relative to a standard kerb. */
  rumble: number;
}

const SHAPES: Readonly<Record<KerbType, KerbShape>> = {
  flat: { u: [0, 0.1, 1.1, 1.2], base: [0, 0.01, 0.01, 0], ridge: [0, 0, 0, 0], pitch: 1, rumble: 0.3 },
  standard: { u: [0, 0.3, 0.9, 1.2], base: [0, 0.03, 0.03, 0], ridge: [0, 0.02, 0.02, 0], pitch: 0.3, rumble: 1 },
  high: { u: [0, 0.3, 0.9, 1.2], base: [0, 0.05, 0.05, 0], ridge: [0, 0.03, 0.03, 0], pitch: 0.5, rumble: 1.3 },
  sausage: {
    u: [0, 0.1, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2],
    base: [0, 0.01, 0.01, 0.05, 0.1, 0.12, 0.1, 0.05, 0],
    ridge: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    pitch: 1,
    rumble: 1.2,
  },
};

/** Where the profile of a kerb type changes slope across the band (m from the asphalt edge). */
export function kerbBreaks(type: KerbType): readonly number[] {
  return SHAPES[type].u;
}

/** No kerb: a flat strip, one piece across. */
const PLAIN: readonly number[] = [0, KERB_WIDTH];

/**
 * Where the band changes slope between two neighbouring samples' kerbs
 * (null: no kerb): the breakpoints of both, sorted. The road mesh cuts its
 * quads there; the wheels read the same pieces.
 */
export function kerbCuts(a: KerbType | null, b: KerbType | null): number[] {
  return [...new Set([...(a ? SHAPES[a].u : PLAIN), ...(b ? SHAPES[b].u : PLAIN)])].sort((x, y) => x - y);
}

/** Ridge (or block joint) spacing of a kerb type (m). */
export function kerbPitch(type: KerbType): number {
  return SHAPES[type].pitch;
}

/** Loudness of a kerb type's rumble relative to a standard kerb. */
export function kerbRumble(type: KerbType): number {
  return SHAPES[type].rumble;
}

/** Whether a kerb type is a sausage hump between these breakpoints (painted yellow). */
export function isHump(type: KerbType, into: number): boolean {
  return type === 'sausage' && into > 0.6 - 1e-6;
}

/** Piecewise-linear value of a table at x. */
function interp(xs: readonly number[], ys: readonly number[], x: number): number {
  if (x <= xs[0]) return ys[0];
  for (let k = 1; k < xs.length; k++) {
    if (x <= xs[k]) return ys[k - 1] + ((ys[k] - ys[k - 1]) * (x - xs[k - 1])) / (xs[k] - xs[k - 1]);
  }
  return ys[ys.length - 1];
}

/** Share of a ridge pitch spent climbing; the rest is the steep drop of the tooth. */
const RISE = 0.75;

/** One sawtooth ridge, 0 … 1, at `x` metres along the track (period `pitch`). */
export function tooth(x: number, pitch: number): number {
  const t = x / pitch - Math.floor(x / pitch);
  return t < RISE ? t / RISE : (1 - t) / (1 - RISE);
}

/** ∫₀ˣ tooth: half a pitch per whole pitch, plus the part of the last one. */
function toothIntegral(x: number, pitch: number): number {
  const n = Math.floor(x / pitch);
  const p = x - n * pitch;
  const r = RISE * pitch;
  const part = p < r ? (p * p) / (2 * r) : r / 2 + (p - r - (p * p - r * r) / (2 * pitch)) / (1 - RISE);
  return (n * pitch) / 2 + part;
}

/**
 * The ridges as a tyre feels them: averaged over its contact patch (`patch`
 * m long), a box filter that also keeps their sharp drops from reaching the
 * physics as steps. 0 … 1, its mean 0.5.
 */
export function ridgeUnderPatch(x: number, pitch: number, patch: number): number {
  if (patch <= 1e-6) return tooth(x, pitch);
  if (patch > 50 * pitch) return 0.5;
  return (toothIntegral(x + patch / 2, pitch) - toothIntegral(x - patch / 2, pitch)) / patch;
}

/**
 * How a wheel samples the kerb: its contact patch length (m), its speed
 * (m/s) and how often the simulation reads the ground (Hz).
 */
export interface KerbFeel {
  patch: number;
  speed: number;
  rate: number;
}

/**
 * Share of the ridges the suspension may feel. The ground is read `rate`
 * times a second: ridges passing faster than a quarter of that (v ÷ pitch)
 * would alias into slow, false bumps, so they fade out from an eighth of it
 * (30 → 60 Hz at 240 Hz: from 32 km/h on the standard kerb). Above, the
 * buzz is the sound's and the gamepad's, the car only rides the body.
 */
export function ridgeGain(type: KerbType, speed: number, rate: number): number {
  const f = Math.abs(speed) / SHAPES[type].pitch;
  return 1 - smoothstep(rate / 8, rate / 4, f);
}

/**
 * Height of a kerb above the road plane (m) at `along` metres along the lap
 * and `into` metres into the band from the asphalt edge. Without `feel`, the
 * mean along the track (what the road mesh draws); with it, the ridges as
 * that wheel feels them at its speed.
 */
export function kerbHeight(type: KerbType, along: number, into: number, feel?: KerbFeel): number {
  const k = SHAPES[type];
  const base = interp(k.u, k.base, into);
  const ridge = interp(k.u, k.ridge, into);
  if (ridge === 0 || !feel) return base + ridge * 0.5;
  const g = ridgeGain(type, feel.speed, feel.rate);
  return base + ridge * (0.5 + g * (ridgeUnderPatch(along, k.pitch, feel.patch) - 0.5));
}

/**
 * The default rules: a standard kerb at the inside of a corner, where the
 * cars clip the apex, a flat painted one at the outside, where they run
 * out wide on the exit.
 */
export function ruleKerb(inside: boolean): KerbType {
  return inside ? 'standard' : 'flat';
}
