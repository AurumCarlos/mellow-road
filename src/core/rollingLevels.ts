import { clamp, smoothstep } from './math';

/** What a wheel rolls on, as its sound goes. */
export type Ground = 'asphalt' | 'kerb' | 'grass' | 'gravel' | 'sand';

/** One wheel of a car for its rolling sounds, in the physics' order (front left, front right, rear left, rear right). */
export interface WheelRoll {
  ground: Ground;
  /** On a kerb: spacing of its ridges or block joints (m) and how loud it rumbles (1 = standard kerb). */
  ridgePitch: number;
  ridgeLevel: number;
  /** Load on the tyre (N): 0 when the wheel is off the ground. */
  load: number;
  /** Longitudinal slip from the wheel's spin: (ω·r − v) / |v|, −1 when locked. */
  slipRatio: number;
  locked: boolean;
  /** Share of the tyre's grip in use (1 = at the limit, > 1 sliding). */
  usage: number;
}

/** One car's wheels for a frame, plus its floor. */
export interface RollingFrame {
  /** Car speed (m/s). */
  speed: number;
  wheels: readonly WheelRoll[];
  /** How hard the floor's plank rubs the ground, 0 … 1 (sunk into gravel, bottoming out). */
  plank: number;
}

/** How loud each rolling sound plays (0 … 1) and where. */
export interface RollingLevels {
  /** Kerb rumble on the left and right wheels, and its frequency (speed ÷ ridge pitch, Hz; 0 off the kerbs). */
  kerbLeft: number;
  kerbRight: number;
  kerbHz: number;
  /** Crunch of gravel, rustle of grass, hiss of sand. */
  gravel: number;
  grass: number;
  sand: number;
  /** Where the loose ground is heard: −1 all on the right wheels … +1 all on the left. */
  loosePan: number;
  plank: number;
  /** Wheels locked under braking. */
  lock: number;
  /** The tyres' low groan at the limit of grip (the squeal takes over once they slide). */
  scrub: number;
}

const LEFT = [true, false, true, false];

export const SILENT: Readonly<RollingLevels> = { kerbLeft: 0, kerbRight: 0, kerbHz: 0, gravel: 0, grass: 0, sand: 0, loosePan: 0, plank: 0, lock: 0, scrub: 0 };

/** Rumble frequency of a kerb under a wheel at a speed (Hz): one ridge (or joint) per pitch. */
export function rumbleHz(speed: number, pitch: number): number {
  return pitch > 0 ? Math.abs(speed) / pitch : 0;
}

/**
 * How much a wheel is locked, 0 … 1: from its spin against the road speed
 * (a slip ratio of −0.3 is a hard stop on the edge of locking, −0.8 nearly
 * stopped), or fully when it does not turn at all. Felt from walking pace up.
 */
export function wheelLock(w: WheelRoll, speed: number): number {
  if (w.load <= 0) return 0;
  const lock = w.locked ? 1 : smoothstep(0.3, 0.8, -w.slipRatio);
  return lock * smoothstep(2, 6, Math.abs(speed));
}

/**
 * The tyre's groan near its limit: grows from 80 % of the grip to the peak,
 * then gives way to the squeal as the slide develops. Heard on a hard
 * surface only (asphalt, kerbs).
 */
export function wheelScrub(w: WheelRoll, speed: number): number {
  if (w.load <= 0 || (w.ground !== 'asphalt' && w.ground !== 'kerb')) return 0;
  return smoothstep(0.8, 1, w.usage) * (1 - smoothstep(1, 1.4, w.usage)) * smoothstep(3, 12, Math.abs(speed));
}

/**
 * Turns what is under each wheel into sound levels. Pure (no WebAudio):
 * tested and read by the gamepad's rumble without listening. A wheel in the
 * air makes no sound.
 */
export function rollingLevels(f: RollingFrame): RollingLevels {
  const v = Math.abs(f.speed);
  const out: RollingLevels = { ...SILENT };
  let loud = 0;
  let loose = 0;
  let looseSide = 0;
  const kerbOn = smoothstep(1.5, 8, v);
  const looseOn = smoothstep(0.5, 6, v) * (0.6 + 0.4 * clamp(v / 40, 0, 1));
  for (let k = 0; k < f.wheels.length; k++) {
    const w = f.wheels[k];
    out.lock = Math.max(out.lock, wheelLock(w, v));
    out.scrub += wheelScrub(w, v) / f.wheels.length;
    if (w.load <= 0) continue;
    if (w.ground === 'kerb') {
      const level = (w.ridgeLevel / 2) * kerbOn;
      if (LEFT[k]) out.kerbLeft += level;
      else out.kerbRight += level;
      // The loudest kerb sets the pitch heard.
      if (w.ridgeLevel > loud) {
        loud = w.ridgeLevel;
        out.kerbHz = rumbleHz(v, w.ridgePitch);
      }
    } else if (w.ground !== 'asphalt') {
      out[w.ground] += looseOn / f.wheels.length;
      loose++;
      looseSide += LEFT[k] ? 1 : -1;
    }
  }
  out.kerbLeft = Math.min(1, out.kerbLeft);
  out.kerbRight = Math.min(1, out.kerbRight);
  out.loosePan = loose ? looseSide / loose : 0;
  out.plank = clamp(f.plank, 0, 1) * smoothstep(1, 8, v);
  return out;
}
