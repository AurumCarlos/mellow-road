import { clamp } from './math';

export interface AudioFrame {
  rpm: number;
  throttle: number;
  speed: number;
  slide: number;
  cylinders: number;
  brightness: number;
  active: boolean;
}

/** Soft pad chords (Hz), slowly cycling. */
const CHORDS = [
  [130.81, 196.0, 246.94, 329.63],
  [110.0, 164.81, 261.63, 329.63],
  [87.31, 174.61, 220.0, 329.63],
  [98.0, 146.83, 246.94, 293.66],
];

/**
 * Everything is synthesised: engine = detuned sawtooth/square stack through
 * a throttle-dependent low-pass, wind and tyres = filtered noise, impacts =
 * a short pitched-down sine with a noise burst. The context is created on
 * the first user gesture, as browsers require.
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

    // Engine
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.Q.value = 0.8;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engFilter.connect(this.engGain).connect(this.master);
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

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.1);
  }

  setMusic(on: boolean): void {
    this.music = on;
  }

  update(dt: number, f: AudioFrame): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const tc = 0.05;
    const on = f.active ? 1 : 0;
    const fire = (f.rpm / 60) * (f.cylinders / 2);
    const mult = [1, 0.5, 2, 1.01];
    for (let i = 0; i < this.osc.length; i++) this.osc[i].frequency.setTargetAtTime(Math.max(20, fire * mult[i]), t, 0.03);
    this.oscGain[2].gain.setTargetAtTime(0.06 + f.brightness * 0.16, t, 0.2);
    this.engFilter.frequency.setTargetAtTime(220 + fire * 1.6 + f.throttle * (700 + 1600 * f.brightness), t, tc);
    this.engGain.gain.setTargetAtTime(on * (0.045 + f.throttle * 0.07), t, tc);

    const sp = clamp(f.speed / 70, 0, 1.6);
    this.windFilter.frequency.setTargetAtTime(250 + sp * 1400, t, 0.2);
    this.windGain.gain.setTargetAtTime(on * sp * sp * 0.12, t, 0.2);
    const sq = clamp(f.slide, 0, 1) * clamp(f.speed / 8, 0, 1);
    this.tyreGain.gain.setTargetAtTime(on * sq * 0.07, t, 0.06);
    this.tyreFilter.frequency.setTargetAtTime(700 + sq * 400, t, 0.1);

    this.musicGain.gain.setTargetAtTime(this.music ? 0.05 : 0, t, 1.5);
    this.chordT += dt;
    if (this.chordT > 9) {
      this.chordT = 0;
      this.chord = (this.chord + 1) % CHORDS.length;
      for (let i = 0; i < 4; i++) this.voices[i].frequency.setTargetAtTime(CHORDS[this.chord][i], t, 1.8);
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
