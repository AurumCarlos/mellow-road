import { EngineEventDetector, type EngineEvent, type EngineEventCounts } from './engineEvents';
import { clamp } from './math';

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

export interface AudioFrame {
  rpm: number;
  throttle: number;
  speed: number;
  slide: number;
  /** Current gear (-1 reverse) and whether a shift is cutting the drive. */
  gear: number;
  shifting: boolean;
  redlineRpm: number;
  sound: EngineSound;
  /** Recorded engine bank to play (a key of ENGINE_BANKS); the synth is used without one. */
  bank: string;
  active: boolean;
}

/** Engine events detected, plus the individual exhaust pops actually played. */
export type SoundEventCounts = EngineEventCounts & { pops: number };

interface EngineLoop {
  file: string;
  /** Steady engine speed of the recording and its cylinder count (sets its firing frequency). */
  rpm: number;
  cyl: number;
}

/**
 * Real engine recordings (see public/sounds/CREDITS.md), lowest rpm first.
 * Each loop is pitched to the firing frequency of the simulated engine and
 * neighbouring loops crossfade on a log scale.
 */
const ENGINE_BANKS: Record<string, EngineLoop[]> = {
  highway: [
    { file: 'i4s_idle', rpm: 877, cyl: 4 },
    { file: 'i4_rev', rpm: 2274, cyl: 4 },
    { file: 'f4_rev', rpm: 5472, cyl: 4 },
  ],
  drift: [
    { file: 'i6_idle', rpm: 757, cyl: 6 },
    { file: 'i6t_rev', rpm: 3530, cyl: 6 },
    { file: 'v6_rev', rpm: 4111, cyl: 6 },
  ],
  f1: [
    { file: 'v8f_idle', rpm: 1087, cyl: 8 },
    { file: 'v8f_rev', rpm: 1657, cyl: 8 },
    { file: 'v8f_hi', rpm: 4342, cyl: 8 },
  ],
};

/** Level of the recorded engine relative to the rest of the mix. */
const SAMPLE_LEVEL = 0.45;

/** Recorded tyre squeal (see public/sounds/CREDITS.md) and its level at a full slide. */
const SQUEAL_FILE = 'tyre_squeal';
const SQUEAL_LEVEL = 0.27;

/**
 * Builds a seamless loop from a recording: drops `skip` seconds at the start
 * (decoder warm-up), then blends the last `fade` seconds back over the head
 * with an equal-power crossfade, and normalises it to a steady loudness.
 */
function crossfadeLoop(ctx: BaseAudioContext, raw: AudioBuffer, skip: number, fade: number): AudioBuffer {
  const sr = raw.sampleRate;
  const x = raw.getChannelData(0);
  const a = Math.round(skip * sr);
  const f = Math.round(fade * sr);
  const len = x.length - a - f;
  const out = ctx.createBuffer(1, len, sr);
  const y = out.getChannelData(0);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    let v = x[a + i];
    if (i < f) {
      const k = (i / f) * Math.PI * 0.5;
      v = v * Math.sin(k) + x[a + len + i] * Math.cos(k);
    }
    y[i] = v;
    sum += v * v;
  }
  const gain = 0.2 / Math.sqrt(sum / len || 1);
  for (let i = 0; i < len; i++) y[i] *= gain;
  return out;
}

/** Depth of the rev-limiter chop: the engine level swings between 1 - 2·depth and 1. */
const LIMITER_DEPTH = 0.42;
/** Time constant (s) of the downshift blip's decay. */
const BLIP_DECAY = 0.12;

type ShotKind = 'crack' | 'pop';

/** Soft pad chords (Hz), slowly cycling. */
const CHORDS = [
  [130.81, 196.0, 246.94, 329.63],
  [110.0, 164.81, 261.63, 329.63],
  [87.31, 174.61, 220.0, 329.63],
  [98.0, 146.83, 246.94, 293.66],
];

/**
 * Engine = looped real recordings pitched to the simulated rpm, with a
 * throttle-dependent low-pass (a synthesised sawtooth/square stack stands
 * in until they load, or if they cannot). Tyres = a looped recorded squeal
 * (filtered noise until it loads), wind = filtered noise, impacts = a short pitched-down sine with a noise burst. The context is
 * created on the first user gesture, as browsers require.
 *
 * Drivetrain events (see EngineEventDetector) add synthesised one-shots:
 * a band-passed noise crack on upshifts with a dip of the engine while the
 * drive is cut, a throttle blip on downshifts, salvos of exhaust pops after
 * a high-rev lift-off, and a square-wave chop of the engine bus on the rev
 * limiter. Their strength comes from the mode's EngineSound.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engGain!: GainNode;
  private engFilter!: BiquadFilterNode;
  private osc: OscillatorNode[] = [];
  private oscGain: GainNode[] = [];
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private tyreGain!: GainNode;
  private tyreFilter!: BiquadFilterNode;
  private musicGain!: GainNode;
  private voices: OscillatorNode[] = [];
  private noise!: AudioBuffer;
  private chord = 0;
  private chordT = 0;
  private volume = 0.7;
  private music = true;
  private samples = new Map<string, AudioBuffer>();
  private smpFilter!: BiquadFilterNode;
  private smpGain!: GainNode;
  private bank = '';
  private layers: { src: AudioBufferSourceNode; gain: GainNode; loop: EngineLoop }[] = [];
  private squeal: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  /** Bright noise for the cracks and pops (the shared noise is too dark). */
  private white!: AudioBuffer;
  /** Engine bus (synth + recordings): the shift dip and the limiter chop act here. */
  private engBus!: GainNode;
  private chopLfo!: OscillatorNode;
  private chopDepth!: GainNode;
  private detector = new EngineEventDetector(1);
  private pops = 0;
  /** Downshift blip envelope (0..1), and whether the shift in progress is an upshift. */
  private blip = 0;
  private upshifting = false;
  /** One-shot sounds still scheduled or playing, with their kind and cleanup. */
  private shots = new Map<AudioBufferSourceNode, { kind: ShotKind; done: () => void }>();

  get ready(): boolean {
    return this.ctx !== null;
  }

  get suspended(): boolean {
    return this.ctx?.state === 'suspended';
  }

  init(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
    } catch {
      this.ctx = null;
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);

    // Noise buffer shared by wind, tyres, impacts.
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) {
      b = 0.97 * b + 0.03 * (Math.random() * 2 - 1);
      data[i] = b * 6;
    }
    this.white = ctx.createBuffer(1, ctx.sampleRate / 2, ctx.sampleRate);
    const w = this.white.getChannelData(0);
    for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1;

    // Engine
    this.engBus = ctx.createGain();
    this.engBus.connect(this.master);
    // Rev limiter: a square LFO added to the bus gain, silent until it gets a depth.
    this.chopLfo = ctx.createOscillator();
    this.chopLfo.type = 'square';
    this.chopLfo.frequency.value = 20;
    this.chopDepth = ctx.createGain();
    this.chopDepth.gain.value = 0;
    this.chopLfo.connect(this.chopDepth).connect(this.engBus.gain);
    this.chopLfo.start();
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.Q.value = 0.8;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engFilter.connect(this.engGain).connect(this.engBus);
    const types: OscillatorType[] = ['sawtooth', 'square', 'sawtooth', 'triangle'];
    const gains = [0.5, 0.28, 0.12, 0.35];
    for (let i = 0; i < types.length; i++) {
      const o = ctx.createOscillator();
      o.type = types[i];
      o.frequency.value = 50;
      o.detune.value = (i - 1.5) * 7;
      const g = ctx.createGain();
      g.gain.value = gains[i];
      o.connect(g).connect(this.engFilter);
      o.start();
      this.osc.push(o);
      this.oscGain.push(g);
    }
    this.smpFilter = ctx.createBiquadFilter();
    this.smpFilter.type = 'lowpass';
    this.smpFilter.Q.value = 0.5;
    this.smpGain = ctx.createGain();
    this.smpGain.gain.value = 0;
    this.smpFilter.connect(this.smpGain).connect(this.engBus);
    void this.loadSamples(ctx);

    const noiseSrc = (filter: BiquadFilterNode, gain: GainNode) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.playbackRate.value = 0.7 + Math.random() * 0.6;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
    };
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    noiseSrc(this.windFilter, this.windGain);
    this.tyreFilter = ctx.createBiquadFilter();
    this.tyreFilter.type = 'bandpass';
    this.tyreFilter.frequency.value = 900;
    this.tyreFilter.Q.value = 3;
    this.tyreGain = ctx.createGain();
    this.tyreGain.gain.value = 0;
    noiseSrc(this.tyreFilter, this.tyreGain);

    // Ambient pad with a soft feedback delay.
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0;
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 900;
    const delay = ctx.createDelay(2);
    delay.delayTime.value = 0.6;
    const fb = ctx.createGain();
    fb.gain.value = 0.35;
    padFilter.connect(this.musicGain);
    padFilter.connect(delay);
    delay.connect(fb).connect(delay);
    delay.connect(this.musicGain);
    this.musicGain.connect(this.master);
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator();
      o.type = i % 2 ? 'triangle' : 'sine';
      o.frequency.value = CHORDS[0][i];
      o.detune.value = (Math.random() - 0.5) * 8;
      const g = ctx.createGain();
      g.gain.value = 0.25;
      o.connect(g).connect(padFilter);
      o.start();
      this.voices.push(o);
    }
  }

  private async loadSamples(ctx: AudioContext): Promise<void> {
    const files = new Set(Object.values(ENGINE_BANKS).flatMap((b) => b.map((l) => l.file)));
    files.add(SQUEAL_FILE);
    await Promise.all(
      [...files].map(async (file) => {
        try {
          const res = await fetch(`${import.meta.env.BASE_URL}sounds/${file}.mp3`);
          if (!res.ok) return;
          this.samples.set(file, await ctx.decodeAudioData(await res.arrayBuffer()));
        } catch {
          // Missing or undecodable: that bank keeps the synth.
        }
      }),
    );
    const raw = this.samples.get(SQUEAL_FILE);
    if (!raw) return;
    const src = ctx.createBufferSource();
    src.buffer = crossfadeLoop(ctx, raw, 0.25, 0.5);
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain).connect(this.master);
    src.start();
    this.squeal = { src, gain };
  }

  /** Starts the loops of a bank (stopping the previous one), or none. */
  private setBank(ctx: AudioContext, bank: string): void {
    for (const l of this.layers) {
      l.src.stop();
      l.src.disconnect();
      l.gain.disconnect();
    }
    this.layers = [];
    this.bank = bank;
    for (const loop of ENGINE_BANKS[bank] ?? []) {
      const src = ctx.createBufferSource();
      const buffer = this.samples.get(loop.file)!;
      src.buffer = buffer;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.smpFilter);
      src.start(0, Math.random() * buffer.duration);
      this.layers.push({ src, gain, loop });
    }
  }

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.1);
  }

  setMusic(on: boolean): void {
    this.music = on;
  }

  /** Sound events since the last `resetEvents()` (a copy). */
  get eventCounts(): SoundEventCounts {
    return { ...this.detector.counts, pops: this.pops };
  }

  resetEvents(): void {
    this.detector.resetCounts();
    this.pops = 0;
  }

  update(dt: number, f: AudioFrame): void {
    // Events are detected even before the context exists, so the counters stay meaningful.
    let events: EngineEvent[] = [];
    if (f.active) {
      this.detector.setRedline(f.redlineRpm);
      events = this.detector.step({ gear: f.gear, rpm: f.rpm, throttle: f.throttle, shifting: f.shifting });
    } else this.detector.reset();
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const tc = 0.05;
    const on = f.active ? 1 : 0;
    const snd = f.sound;
    const audible = f.active && this.volume > 0 && ctx.state === 'running';
    if (!audible) this.cancelShots();
    for (const e of events) {
      if (e === 'upshift' || e === 'downshift') this.upshifting = e === 'upshift';
      if (!audible) continue;
      if (e === 'upshift') this.shiftCrack(t, snd);
      else if (e === 'downshift') this.blip = snd.blip;
      else if (e === 'overrun') this.popSalvo(t, snd);
    }
    // Back on the throttle: the overrun crackle stops.
    if (f.throttle > 0.5) this.cancelShots('pop');
    this.blip = f.active ? this.blip * Math.exp(-dt / BLIP_DECAY) : 0;
    // Sound throttle: the blip briefly opens the engine up on a downshift.
    const th = Math.max(f.throttle, this.blip);
    const dip = f.shifting && this.upshifting ? snd.shiftDip : 0;
    const chop = f.active && this.detector.atLimiter ? LIMITER_DEPTH : 0;
    this.chopLfo.frequency.setTargetAtTime(snd.limiterHz, t, 0.05);
    this.chopDepth.gain.setTargetAtTime(chop, t, 0.01);
    this.engBus.gain.setTargetAtTime((1 - dip) * (1 - chop), t, 0.012);

    const fire = (f.rpm / 60) * (snd.cylinders / 2);
    const mult = [1, 0.5, 2, 1.01];
    for (let i = 0; i < this.osc.length; i++) this.osc[i].frequency.setTargetAtTime(Math.max(20, fire * mult[i]), t, 0.03);
    this.oscGain[2].gain.setTargetAtTime(0.06 + snd.brightness * 0.16, t, 0.2);
    this.engFilter.frequency.setTargetAtTime(220 + fire * 1.6 + th * (700 + 1600 * snd.brightness), t, tc);

    const loops = ENGINE_BANKS[f.bank];
    const loaded = !!loops && loops.every((l) => this.samples.has(l.file));
    if ((loaded ? f.bank : '') !== this.bank) this.setBank(ctx, loaded ? f.bank : '');
    const sampled = this.layers.length > 0;
    this.engGain.gain.setTargetAtTime(sampled ? 0 : on * (0.045 + th * 0.07), t, tc);
    if (sampled) {
      // Equal-power crossfade between the two loops whose firing frequencies bracket the engine's.
      const x = Math.log(Math.max(f.rpm, 300) * snd.cylinders);
      const pts = this.layers.map((l) => Math.log(l.loop.rpm * l.loop.cyl));
      for (let i = 0; i < this.layers.length; i++) {
        const l = this.layers[i];
        let w: number;
        if (x <= pts[i]) w = i === 0 ? 1 : Math.sin(clamp((x - pts[i - 1]) / (pts[i] - pts[i - 1]), 0, 1) * Math.PI * 0.5);
        else w = i === pts.length - 1 ? 1 : Math.cos(clamp((x - pts[i]) / (pts[i + 1] - pts[i]), 0, 1) * Math.PI * 0.5);
        const rate = clamp((Math.max(f.rpm, 300) * snd.cylinders) / (l.loop.rpm * l.loop.cyl), 0.25, 3);
        l.src.playbackRate.setTargetAtTime(rate, t, 0.03);
        l.gain.gain.setTargetAtTime(w, t, 0.04);
      }
      // Off throttle the engine is muffled and quieter; on load it opens up.
      this.smpFilter.frequency.setTargetAtTime(1200 + th * (5000 + 6000 * snd.brightness), t, tc);
      this.smpGain.gain.setTargetAtTime(on * SAMPLE_LEVEL * (0.4 + 0.6 * th), t, tc);
    }

    const sp = clamp(f.speed / 70, 0, 1.6);
    this.windFilter.frequency.setTargetAtTime(250 + sp * 1400, t, 0.2);
    this.windGain.gain.setTargetAtTime(on * sp * sp * 0.12, t, 0.2);
    const sq = clamp(f.slide, 0, 1) * clamp(f.speed / 8, 0, 1);
    if (this.squeal) {
      // Recorded squeal: louder and a little higher as the slide grows.
      this.tyreGain.gain.setTargetAtTime(0, t, 0.06);
      this.squeal.gain.gain.setTargetAtTime(on * SQUEAL_LEVEL * sq ** 1.3, t, 0.06);
      this.squeal.src.playbackRate.setTargetAtTime(0.88 + sq * 0.2 + clamp(f.speed / 60, 0, 1) * 0.08, t, 0.1);
    } else {
      this.tyreGain.gain.setTargetAtTime(on * sq * 0.07, t, 0.06);
      this.tyreFilter.frequency.setTargetAtTime(700 + sq * 400, t, 0.1);
    }

    this.musicGain.gain.setTargetAtTime(this.music ? 0.05 : 0, t, 1.5);
    this.chordT += dt;
    if (this.chordT > 9) {
      this.chordT = 0;
      this.chord = (this.chord + 1) % CHORDS.length;
      for (let i = 0; i < 4; i++) this.voices[i].frequency.setTargetAtTime(CHORDS[this.chord][i], t, 1.8);
    }
  }

  /**
   * Plays a burst of bright noise through a band-pass at time `at`: a 2 ms
   * attack, then an exponential decay over `len` seconds. Its nodes are
   * disconnected once it ends or is cancelled.
   */
  private burst(kind: ShotKind, at: number, len: number, level: number, freq: number, q: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.white;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(level, 0.0002), at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    src.connect(bp).connect(g).connect(this.master);
    src.start(at, Math.random() * (this.white.duration - len - 0.05));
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
  private shiftCrack(t: number, snd: EngineSound): void {
    if (snd.shiftCrack <= 0) return;
    this.burst('crack', t, 0.02 + 30 / snd.crackTone, 0.5 * snd.shiftCrack, snd.crackTone, snd.crackTone / 600);
  }

  /** Overrun: a random salvo of small detonations over 0.3 to 1 s, thinning out. */
  private popSalvo(t: number, snd: EngineSound): void {
    if (snd.pops <= 0) return;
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
  private cancelShots(kind?: ShotKind): void {
    for (const [src, shot] of [...this.shots]) {
      if (kind && shot.kind !== kind) continue;
      src.stop();
      shot.done();
    }
  }

  /** Soft muffled thump for collisions; intensity 0..1. */
  thud(intensity: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const k = clamp(intensity, 0.05, 1);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 * k, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.55);
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 500;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.25 * k, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    n.connect(f).connect(ng).connect(this.master);
    n.start(t);
    n.stop(t + 0.32);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  resume(): void {
    void this.ctx?.resume();
  }
}
