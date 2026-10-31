/** One frame of drivetrain state, as the engine sounds see it. */
export interface EngineSample {
  /** Current gear (-1 reverse, 1..n forward). */
  gear: number;
  rpm: number;
  /** Throttle actually reaching the engine (0 while a shift cuts the drive). */
  throttle: number;
  /** A gearshift is in progress. */
  shifting: boolean;
}

/**
 * upshift / downshift: a forward gear change. overrun: the driver lifted
 * off at high revs (pops and crackles follow). limiter: the engine just hit
 * the rev limiter at full throttle.
 */
export type EngineEvent = 'upshift' | 'downshift' | 'overrun' | 'limiter';

export type EngineEventCounts = Record<EngineEvent, number>;

/** Share of the redline above which a lift-off makes the exhaust pop. */
const OVERRUN_RPM = 0.7;
/** Throttle that arms the overrun detection, and the lift that triggers it. */
const OVERRUN_ARM = 0.6;
const OVERRUN_LIFT = 0.15;
/** The limiter engages at this share of the redline with the throttle at least this open. */
const LIMITER_RPM = 0.99;
const LIMITER_THROTTLE = 0.95;
/** Hysteresis: the limiter releases below these. */
const LIMITER_RELEASE_RPM = 0.97;
const LIMITER_RELEASE_THROTTLE = 0.9;

/**
 * Turns the successive drivetrain frames into discrete sound events. Pure
 * (no WebAudio), so it can be tested and its counters read without
 * listening. Call `reset()` whenever frames stop arriving (menu, pause) so
 * that resuming does not read as a gearshift.
 */
export class EngineEventDetector {
  /** Events detected since the last `resetCounts()`. */
  readonly counts: EngineEventCounts = { upshift: 0, downshift: 0, overrun: 0, limiter: 0 };
  private prev: EngineSample | null = null;
  private armed = false;
  private limiting = false;

  constructor(private redlineRpm: number) {}

  /** True while the engine sits on the rev limiter (the sound chops). */
  get atLimiter(): boolean {
    return this.limiting;
  }

  setRedline(rpm: number): void {
    this.redlineRpm = rpm;
  }

  step(f: EngineSample): EngineEvent[] {
    const out: EngineEvent[] = [];
    const prev = this.prev;
    this.prev = { ...f };
    if (!prev) return out;

    // Gear changes between forward gears (selecting reverse is silent).
    if (prev.gear > 0 && f.gear > 0 && f.gear !== prev.gear) out.push(f.gear > prev.gear ? 'upshift' : 'downshift');

    // A shift cuts the throttle: it is not the driver lifting off.
    const high = f.rpm >= this.redlineRpm * OVERRUN_RPM;
    if (!f.shifting) {
      if (f.throttle >= OVERRUN_ARM) this.armed = true;
      else if (f.throttle <= OVERRUN_LIFT && this.armed) {
        this.armed = false;
        if (high) out.push('overrun');
      }
    }

    const wasLimiting = this.limiting;
    if (f.shifting) this.limiting = false;
    else if (this.limiting) this.limiting = f.rpm >= this.redlineRpm * LIMITER_RELEASE_RPM && f.throttle >= LIMITER_RELEASE_THROTTLE;
    else this.limiting = f.rpm >= this.redlineRpm * LIMITER_RPM && f.throttle >= LIMITER_THROTTLE;
    if (this.limiting && !wasLimiting) out.push('limiter');

    for (const e of out) this.counts[e]++;
    return out;
  }

  /** Forgets the previous frame (keeps the counters). */
  reset(): void {
    this.prev = null;
    this.armed = false;
    this.limiting = false;
  }

  resetCounts(): void {
    for (const k of Object.keys(this.counts) as EngineEvent[]) this.counts[k] = 0;
  }
}
