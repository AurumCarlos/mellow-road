import { clamp } from './math';
import type { RollingLevels } from './rollingLevels';

/** Strength of a gamepad's two motors, 0 … 1: the heavy low one and the light buzzing one. */
export interface Rumble {
  strong: number;
  weak: number;
}

/** Band of pulse rates a gamepad motor renders as a distinct rhythm (Hz). */
const PULSE_MIN = 7;
const PULSE_MAX = 14;
/** How long one command lasts (ms), and how often a new one is sent (s): a little overlap, no gap. */
export const RUMBLE_MS = 80;
const RESEND = 0.05;
/** Decay (s) of a wall impact's jolt. */
const IMPACT_DECAY = 0.12;

/**
 * The kerb's rhythm for the pad: its ridges pass at 100–300 Hz, far faster
 * than a rumble motor can follow, so the frequency is halved (octave by
 * octave) into a band the hand feels as pulses. It keeps the speed's
 * proportion within an octave: faster still feels faster.
 */
export function padPulseHz(kerbHz: number): number {
  if (kerbHz <= 0) return 0;
  let f = kerbHz;
  while (f > PULSE_MAX) f /= 2;
  return Math.max(f, PULSE_MIN);
}

/**
 * Motor strengths for the rolling sounds of the player's car, `time`
 * seconds into the drive, plus a wall `impact` (0 … 1). Kerbs pulse the
 * light motor at their rhythm; loose ground and the plank shake both;
 * locked wheels judder the heavy one; an impact jolts it.
 */
export function padRumble(l: RollingLevels, impact: number, time: number): Rumble {
  const kerb = Math.max(l.kerbLeft, l.kerbRight);
  const pulse = padPulseHz(l.kerbHz);
  const beat = pulse > 0 && Math.sin(2 * Math.PI * pulse * time) < 0 ? 0.25 : 1;
  const loose = Math.max(l.gravel * 1.6, l.sand * 1.4, l.grass * 0.9);
  return {
    strong: clamp(kerb * 0.2 * beat + loose * 0.45 + l.plank * 0.5 + l.lock * 0.45 + impact, 0, 1),
    weak: clamp(kerb * 0.75 * beat + loose * 0.6 + l.plank * 0.6 + l.lock * 0.25 + impact * 0.5, 0, 1),
  };
}

/**
 * The gamepad rumble of the local player's car: decays wall impacts and
 * paces the commands (a new one every 50 ms while something shakes, one
 * stop when it ends). The caller sends them (Input.rumble).
 */
export class PadRumble {
  private time = 0;
  private impact = 0;
  private since = Infinity;
  private shaking = false;

  /** A wall impact of strength 0 … 1 (the thud's). */
  hit(k: number): void {
    this.impact = Math.max(this.impact, clamp(k, 0, 1));
  }

  /** Advances by dt; the command to send now, if any (strong = weak = 0 stops the motors). */
  update(dt: number, levels: RollingLevels): Rumble | null {
    this.time += dt;
    this.since += dt;
    const r = padRumble(levels, this.impact, this.time);
    this.impact *= Math.exp(-dt / IMPACT_DECAY);
    if (this.impact < 0.01) this.impact = 0;
    const on = r.strong > 0.02 || r.weak > 0.02;
    if (!on) {
      if (!this.shaking) return null;
      this.shaking = false;
      return { strong: 0, weak: 0 };
    }
    if (this.shaking && this.since < RESEND) return null;
    this.shaking = true;
    this.since = 0;
    return r;
  }

  /** Stops: the next command, if any, starts afresh. Returns whether the motors were running. */
  stop(): boolean {
    const was = this.shaking;
    this.shaking = false;
    this.impact = 0;
    return was;
  }
}
