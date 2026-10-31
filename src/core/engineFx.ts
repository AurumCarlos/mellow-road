import { EngineEventDetector, type EngineEventCounts } from './engineEvents';

/** Sound character of an engine (set per mode). */
export interface EngineSound {
  /** Synth: cylinder count (sets the firing frequency) and brightness (0..1). */
  cylinders: number;
  brightness: number;
  /** Level of the dry crack of an upshift (0 = none). */
  shiftCrack: number;
  /** Centre of that crack (Hz): high rings narrow and metallic, low sounds soft. */
  crackTone: number;
  /** How far the engine sound dips while an upshift cuts the drive (0..1). */
  shiftDip: number;
  /** Strength of the throttle blip heard on a downshift (0..1). */
  blip: number;
  /** Level of the pops and crackles after a lift-off at high revs (0 = none, 1 = a tuned drift car). */
  pops: number;
  /** Rate (Hz) at which the rev limiter chops the sound. */
  limiterHz: number;
}

/** One car's drivetrain, as its sounds see it for a frame. */
export interface EngineFxFrame {
  /** Current gear (-1 reverse) and whether a shift is cutting the drive. */
  gear: number;
  shifting: boolean;
  rpm: number;
  /** Throttle actually reaching the engine. */
  throttle: number;
  redlineRpm: number;
  sound: EngineSound;
}

/** Engine events detected, plus the individual exhaust pops actually played. */
export type SoundEventCounts = EngineEventCounts & { pops: number };

/** How the car's continuous engine sound should be shaped this frame. */
export interface EngineShape {
  /** Throttle the engine sound follows (a downshift blip briefly opens it up). */
  throttle: number;
  /** Level multiplier: below 1 while an upshift cuts the drive. */
  level: number;
  /** Depth of the rev-limiter chop (0 = none): the level swings between 1 - 2·chop and 1. */
  chop: number;
}

const LIMITER_DEPTH = 0.42;
/** Time constant (s) of the downshift blip's decay. */
const BLIP_DECAY = 0.12;

type ShotKind = 'crack' | 'pop';

/**
 * Gearbox and exhaust sounds of one car: its event detector, the blip and
 * shift-dip envelopes, and the one-shots (upshift cracks, overrun pops) it
 * plays into its own output node. One instance per car, fed that car's
 * frames, so several cars can be heard at once; it does not know which car
 * is the player's. Until `connect()` it only detects (the counters work
 * without sound).
 */
export class EngineFx {
  private readonly detector = new EngineEventDetector(1);
  private pops = 0;
  private blip = 0;
  /** The shift in progress is an upshift. */
  private upshifting = false;
  private ctx: BaseAudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private out: AudioNode | null = null;
  /** One-shots still scheduled or playing, with their kind and cleanup. */
  private shots = new Map<AudioBufferSourceNode, { kind: ShotKind; done: () => void }>();

  /**
   * Plays the one-shots into `out`, this car's output (the master today, a
   * spatialiser per car later). `noise` is a buffer of bright white noise.
   */
  connect(ctx: BaseAudioContext, noise: AudioBuffer, out: AudioNode): void {
    this.ctx = ctx;
    this.noise = noise;
    this.out = out;
  }

  /** Events since the last `resetCounts()` (a copy). */
  get counts(): SoundEventCounts {
    return { ...this.detector.counts, pops: this.pops };
  }

  resetCounts(): void {
    this.detector.resetCounts();
    this.pops = 0;
  }

  /**
   * Advances one frame of this car. When not `audible` (muted, context
   * suspended) events are still counted but nothing plays.
   */
  update(dt: number, f: EngineFxFrame, audible: boolean): EngineShape {
    this.detector.setRedline(f.redlineRpm);
    const events = this.detector.step({ gear: f.gear, rpm: f.rpm, throttle: f.throttle, shifting: f.shifting });
    const play = audible && this.ctx !== null;
    if (!play) this.cancel();
    const snd = f.sound;
    for (const e of events) {
      if (e === 'upshift' || e === 'downshift') this.upshifting = e === 'upshift';
      if (!play) continue;
      if (e === 'upshift') this.shiftCrack(snd);
      else if (e === 'downshift') this.blip = snd.blip;
      else if (e === 'overrun') this.popSalvo(snd);
    }
    // Back on the throttle: the overrun crackle stops.
    if (f.throttle > 0.5) this.cancel('pop');
    this.blip *= Math.exp(-dt / BLIP_DECAY);
    return {
      throttle: Math.max(f.throttle, this.blip),
      level: f.shifting && this.upshifting ? 1 - snd.shiftDip : 1,
      chop: this.detector.atLimiter ? LIMITER_DEPTH : 0,
    };
  }

  /** The car is not being driven (menu, pause): silences it and forgets its last frame. */
  idle(throttle: number): EngineShape {
    this.detector.reset();
    this.cancel();
    this.blip = 0;
    return { throttle, level: 1, chop: 0 };
  }

  /** Stops everything this car scheduled (call when the car leaves). */
  dispose(): void {
    this.cancel();
  }

  /**
   * Plays a burst of bright noise through a band-pass at time `at`: a 2 ms
   * attack, then an exponential decay over `len` seconds. Its nodes are
   * disconnected once it ends or is cancelled.
   */
  private burst(kind: ShotKind, at: number, len: number, level: number, freq: number, q: number): void {
    const ctx = this.ctx!;
    const noise = this.noise!;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(level, 0.0002), at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    src.connect(bp).connect(g).connect(this.out!);
    src.start(at, Math.random() * (noise.duration - len - 0.05));
    src.stop(at + len + 0.01);
    const done = () => {
      if (!this.shots.delete(src)) return;
      src.disconnect();
      bp.disconnect();
      g.disconnect();
    };
    src.onended = done;
    this.shots.set(src, { kind, done });
  }

  /** Upshift: a short dry crack, narrower and higher (metallic) as crackTone rises. */
  private shiftCrack(snd: EngineSound): void {
    if (snd.shiftCrack <= 0) return;
    this.burst('crack', this.ctx!.currentTime, 0.02 + 30 / snd.crackTone, 0.5 * snd.shiftCrack, snd.crackTone, snd.crackTone / 600);
  }

  /** Overrun: a random salvo of small detonations over 0.3 to 1 s, thinning out. */
  private popSalvo(snd: EngineSound): void {
    if (snd.pops <= 0) return;
    const t = this.ctx!.currentTime;
    const span = 0.3 + 0.7 * snd.pops * (0.6 + 0.4 * Math.random());
    const n = Math.round(snd.pops * (4 + Math.random() * 8));
    for (let i = 0; i < n; i++) {
      const r = Math.random();
      const level = 0.55 * Math.sqrt(snd.pops) * (0.35 + 0.65 * Math.random()) * (1 - 0.5 * r);
      this.burst('pop', t + 0.04 + span * r ** 1.5, 0.008 + Math.random() * 0.025, level, 300 + Math.random() * 1300, 0.9);
      this.pops++;
    }
  }

  /** Stops the scheduled one-shots (all of them, or one kind). */
  private cancel(kind?: ShotKind): void {
    for (const [src, shot] of [...this.shots]) {
      if (kind && shot.kind !== kind) continue;
      src.stop();
      shot.done();
    }
  }
}
