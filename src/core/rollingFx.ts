import { clamp } from './math';
import { rollingLevels, SILENT, type RollingFrame, type RollingLevels } from './rollingLevels';

/** Peak gain of each rolling sound in the car's output (the recorded squeal peaks at 0.27). */
const LEVEL = { kerb: 0.32, gravel: 0.34, grass: 0.22, sand: 0.26, plank: 0.24, lock: 0.24, scrub: 0.07 };
/** How far left and right the kerbs and the loose ground are heard. */
const SPREAD = 0.7;
/** Time constant (s) of the level changes: quick enough for a wheel touching a kerb. */
const TC = 0.03;

interface Nodes {
  sources: AudioScheduledSourceNode[];
  all: AudioNode[];
  /** Kerb rumble: a square tone at the ridge frequency, and dark noise chopped at the same rate. */
  rumbleOsc: OscillatorNode;
  rumbleTone: BiquadFilterNode;
  rumbleNoise: BiquadFilterNode;
  kerbLeft: GainNode;
  kerbRight: GainNode;
  gravel: GainNode;
  grass: GainNode;
  sand: GainNode;
  loosePan: StereoPannerNode | null;
  plank: GainNode;
  lock: GainNode;
  scrub: GainNode;
}

/**
 * Rolling sounds of one car: kerb rumble (its pitch the ridges passing under
 * the tyres, left and right apart), the crunch of gravel, the rustle of
 * grass, the hiss of sand, the floor's plank scraping, locked wheels and the
 * tyres' groan at the limit. All synthesised from the noise buffers the
 * engine already has: nothing to download. One instance per car, fed what
 * is under that car's wheels (RollingFrame), playing into its own output; it
 * does not know which car is the player's. Until `connect()` it only
 * computes the levels (the gamepad's rumble reads them, sound on or off).
 */
export class RollingFx {
  private nodes: Nodes | null = null;
  private ctx: BaseAudioContext | null = null;
  private levels: RollingLevels = { ...SILENT };

  /** The levels of the last frame (silent while idle). */
  get last(): Readonly<RollingLevels> {
    return this.levels;
  }

  /**
   * Builds this car's sound graph into `out`. `white` is bright white
   * noise, `dark` low-passed noise; both buffers are only read.
   */
  connect(ctx: BaseAudioContext, white: AudioBuffer, dark: AudioBuffer, out: AudioNode): void {
    this.dispose();
    this.ctx = ctx;
    const all: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    const node = <T extends AudioNode>(n: T): T => {
      all.push(n);
      return n;
    };
    const noise = (buffer: AudioBuffer) => {
      const src = node(ctx.createBufferSource());
      src.buffer = buffer;
      src.loop = true;
      src.start(0, Math.random() * buffer.duration);
      sources.push(src);
      return src;
    };
    const filter = (type: BiquadFilterType, freq: number, q: number) => {
      const f = node(ctx.createBiquadFilter());
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      return f;
    };
    const gain = (value = 0) => {
      const g = node(ctx.createGain());
      g.gain.value = value;
      return g;
    };
    const pan = (value: number): AudioNode => {
      if (typeof ctx.createStereoPanner !== 'function') return gain(1);
      const p = node(ctx.createStereoPanner());
      p.pan.value = value;
      return p;
    };
    const w = noise(white);
    const d = noise(dark);

    // Kerbs: tone + noise chopped by the same oscillator, into a left and a right channel.
    const osc = node(ctx.createOscillator());
    osc.type = 'square';
    osc.frequency.value = 120;
    osc.start();
    sources.push(osc);
    const rumble = gain(1);
    const tone = filter('lowpass', 400, 1.2);
    osc.connect(tone).connect(gain(0.5)).connect(rumble);
    const chop = gain(0.5);
    osc.connect(gain(0.5)).connect(chop.gain);
    const grit = filter('bandpass', 240, 1.4);
    d.connect(grit).connect(chop).connect(rumble);
    const kerbLeft = gain();
    const kerbRight = gain();
    rumble.connect(kerbLeft).connect(pan(SPREAD)).connect(out);
    rumble.connect(kerbRight).connect(pan(-SPREAD)).connect(out);

    // Loose ground, heard on the side of the wheels in it.
    let loosePan: StereoPannerNode | null = null;
    const loose = typeof ctx.createStereoPanner === 'function' ? (loosePan = node(ctx.createStereoPanner())) : gain(1);
    loose.connect(out);
    const gravel = gain();
    const crackle = gain(0.6);
    d.connect(gain(2.5)).connect(crackle.gain);
    w.connect(filter('bandpass', 2600, 0.8)).connect(crackle).connect(gravel).connect(loose);
    const grass = gain();
    d.connect(filter('lowpass', 520, 0.7)).connect(grass).connect(loose);
    const sand = gain();
    w.connect(filter('bandpass', 1400, 0.5)).connect(filter('lowpass', 3200, 0.7)).connect(sand).connect(loose);

    // The plank: a metallic scrape over a low grind.
    const plank = gain();
    w.connect(filter('bandpass', 3600, 3)).connect(plank);
    d.connect(filter('bandpass', 850, 2)).connect(gain(1.6)).connect(plank);
    plank.connect(out);

    // Locked tyres: a harsh low howl, distinct from the squeal; the groan at the limit, lower and softer.
    const lock = gain();
    d.connect(filter('bandpass', 620, 2.5)).connect(gain(1.5)).connect(lock);
    w.connect(filter('bandpass', 1350, 6)).connect(gain(0.6)).connect(lock);
    lock.connect(out);
    const scrub = gain();
    d.connect(filter('bandpass', 310, 1.2)).connect(scrub).connect(out);

    this.nodes = {
      sources,
      all,
      rumbleOsc: osc,
      rumbleTone: tone,
      rumbleNoise: grit,
      kerbLeft,
      kerbRight,
      gravel,
      grass,
      sand,
      loosePan,
      plank,
      lock,
      scrub,
    };
  }

  /**
   * Advances one frame of this car: computes its levels and, when `audible`
   * (sound on, context running, car driven), plays them.
   */
  update(f: RollingFrame, audible: boolean): RollingLevels {
    this.levels = rollingLevels(f);
    this.apply(audible ? this.levels : SILENT);
    return this.levels;
  }

  /** The car is not being driven (menu, pause): silent. */
  idle(): void {
    this.levels = { ...SILENT };
    this.apply(SILENT);
  }

  /** Stops and disconnects this car's sounds (call when the car leaves). */
  dispose(): void {
    const n = this.nodes;
    if (!n) return;
    for (const s of n.sources) s.stop();
    for (const a of n.all) a.disconnect();
    this.nodes = null;
  }

  private apply(l: RollingLevels): void {
    const n = this.nodes;
    if (!n || !this.ctx) return;
    const t = this.ctx.currentTime;
    const set = (p: AudioParam, v: number) => p.setTargetAtTime(v, t, TC);
    if (l.kerbHz > 0) {
      // Ridges far apart thud, close ones buzz: the tone's filter follows the pitch.
      const hz = clamp(l.kerbHz, 8, 600);
      set(n.rumbleOsc.frequency, hz);
      set(n.rumbleTone.frequency, clamp(hz * 3, 150, 1800));
      set(n.rumbleNoise.frequency, clamp(hz * 2, 120, 1600));
    }
    set(n.kerbLeft.gain, LEVEL.kerb * l.kerbLeft);
    set(n.kerbRight.gain, LEVEL.kerb * l.kerbRight);
    set(n.gravel.gain, LEVEL.gravel * l.gravel);
    set(n.grass.gain, LEVEL.grass * l.grass);
    set(n.sand.gain, LEVEL.sand * l.sand);
    if (n.loosePan) set(n.loosePan.pan, SPREAD * l.loosePan);
    set(n.plank.gain, LEVEL.plank * l.plank);
    set(n.lock.gain, LEVEL.lock * l.lock);
    set(n.scrub.gain, LEVEL.scrub * l.scrub);
  }
}
