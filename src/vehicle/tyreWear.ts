/**
 * Living tyres: temperature, wear and compounds.
 *
 * Plain simulation code shared by every car (and, later, by a server): no
 * rendering, no DOM, no randomness, no global state. It advances at the
 * physics step, so the same inputs always give the same tyres whatever the
 * frame rate.
 *
 * Each tyre has two temperatures, a thin surface layer that reacts in tenths
 * of a second and a heavy carcass that takes tens of seconds, plus a wear
 * level from 0 (new) to 1 (worn to the canvas):
 *
 *   C_s·dT_s/dt = a·P − c·(T_s − T_c) − h(v)·(T_s − T_air) − h_track·(T_s − T_track)
 *   C_c·dT_c/dt = b·Fz·v + c·(T_s − T_c)
 *   du/dt       = k·P·f(T)
 *
 * P = |Fx·v_slip,x| + |Fy·v_slip,y| is the power the contact patch dissipates
 * by sliding, the real source of heat (and of wear); b·Fz·v is the carcass
 * flexing as it rolls under load; h(v) = h0 + h1·v^0.8 is the air cooling,
 * stronger at speed, which is why tyres lose temperature on long straights.
 * f(T) = 1 inside the compound's window and doubles 20 °C above it.
 *
 * Grip = compound grip × temperature factor × wear factor, applied by the car
 * physics to the friction coefficient of each tyre.
 */

export type CompoundId = 'soft' | 'medium' | 'hard' | 'road';

/** A tyre compound, as data (like the modes). */
export interface TyreCompound {
  id: CompoundId;
  name: string;
  /** Letter shown on the HUD (S, M, H). */
  letter: string;
  /** CSS colour of the sidewall band. */
  color: string;
  /** Peak grip relative to the softest compound. */
  grip: number;
  /** Operating window (°C) of the useful temperature, where grip is full. */
  window: [number, number];
  /**
   * Heat generation: scales the share of sliding power and flexing that heats
   * the rubber. Set so that, driven the same way, each compound settles in
   * its own window (harder compounds are built to run hotter).
   */
  heat: number;
  /** Thermal inertia: scales the heat capacities (a soft compound comes up to temperature faster). */
  inertia: number;
  /** Wear per joule of sliding energy, at the medium wear level (1/J). */
  wear: number;
  /** Wear (0..1) at which grip starts to fall off a cliff. */
  cliff: number;
}

/**
 * Thermal constants shared by every compound, for a tyre of the reference
 * width (SI units). A wider tyre has proportionally more rubber, more
 * contact with the carcass and more surface in the air: capacities and
 * conductances scale with its width.
 */
export const TYRE_THERMAL = {
  /** Tread width (m) the constants below are given for. */
  refWidth: 0.3,
  /** Heat capacity of the surface layer and of the carcass (J/K). */
  surfaceCapacity: 320,
  carcassCapacity: 6000,
  /** Surface ↔ carcass conductance (W/K). */
  conduction: 1400,
  /** Air cooling of the surface: h0 + h1·v^0.8 (W/K, v in m/s). */
  airH0: 6,
  airH1: 2,
  /** Contact with the track surface (W/K). */
  trackH: 12,
  /** Share of the sliding power that goes into the surface (the rest leaves with the track and the air). */
  surfaceShare: 0.52,
  /** Carcass heating by flexing: b in b·Fz·v (dimensionless, like a rolling resistance coefficient). */
  flex: 0.0112,
  /** Temperature of tyres taken out of their blankets (°C). */
  blanket: 70,
};

/** Air and track temperatures (°C): fixed for now, per circuit and time of day later. */
export interface TyreAmbient {
  air: number;
  track: number;
}
export const DEFAULT_AMBIENT: Readonly<TyreAmbient> = { air: 25, track: 35 };

export const TYRE_COMPOUNDS: Readonly<Record<CompoundId, TyreCompound>> = {
  soft: { id: 'soft', name: 'Soft', letter: 'S', color: '#e8443a', grip: 1, window: [90, 110], heat: 0.96, inertia: 0.9, wear: 3.4e-8, cliff: 0.7 },
  medium: { id: 'medium', name: 'Medium', letter: 'M', color: '#f2c84b', grip: 0.988, window: [95, 115], heat: 1, inertia: 1, wear: 2.3e-8, cliff: 0.7 },
  hard: { id: 'hard', name: 'Hard', letter: 'H', color: '#f2f2f2', grip: 0.98, window: [100, 120], heat: 1.04, inertia: 1.5, wear: 1.6e-8, cliff: 0.7 },
  // Highway and drift cars: a window wide enough never to leave it, and no wear, so they drive exactly as before.
  road: { id: 'road', name: 'Road', letter: 'R', color: '#9aa0a6', grip: 1, window: [-100, 400], heat: 1, inertia: 1, wear: 0, cliff: 0.7 },
};

/** The compounds of a Formula 1 weekend, softest first. */
export const F1_COMPOUNDS: readonly CompoundId[] = ['soft', 'medium', 'hard'];

/** State of one tyre: everything the network needs to send. */
export interface TyreState {
  /** Surface and carcass temperatures (°C). */
  surface: number;
  carcass: number;
  /** 0 = new, 1 = worn out. */
  wear: number;
}

/** What the car physics hands each tyre after computing its forces (no allocation: reuse one object). */
export interface TyreWorkload {
  /** Longitudinal and lateral tyre forces (N). */
  fx: number;
  fy: number;
  /** Slip velocities of the contact patch (m/s): ω·R − v_long, and the lateral velocity. */
  slipX: number;
  slipY: number;
  /** Vertical load (N) and rolling speed (m/s). */
  load: number;
  speed: number;
  /** Tread width (m). */
  width: number;
}

/** Temperature that sets the grip: mostly the surface, a little the carcass. */
export function usefulTemperature(s: TyreState): number {
  return 0.6 * s.surface + 0.4 * s.carcass;
}

/**
 * Grip factor from the useful temperature: 1 inside the window, falling
 * smoothly outside (−10 % at 40 °C below, −8 % at 25 °C above, never more
 * than −25 %). Gaussian shoulders, so there is no kink at the window edges.
 */
export function temperatureFactor(t: number, c: TyreCompound): number {
  const [lo, hi] = c.window;
  if (t >= lo && t <= hi) return 1;
  const d = t < lo ? lo - t : t - hi;
  const sigma = t < lo ? 39.6 : 28.5;
  return 1 - 0.25 * (1 - Math.exp(-(d * d) / (2 * sigma * sigma)));
}

/** Grip factor from wear: a gentle linear loss (−4 % at the cliff), then a sharp drop (−20 % at 100 %). */
export function wearFactor(u: number, c: TyreCompound): number {
  const w = Math.min(1, Math.max(0, u));
  if (w <= c.cliff) return 1 - (0.04 * w) / c.cliff;
  return 0.96 - (0.16 * (w - c.cliff)) / (1 - c.cliff);
}

/** Grip of a tyre relative to a new soft in its window. */
export function tyreGrip(s: TyreState, c: TyreCompound): number {
  return c.grip * temperatureFactor(usefulTemperature(s), c) * wearFactor(s.wear, c);
}

/** Wear speed-up from overheating: ×1 up to the top of the window, ×2 at 20 °C above. */
export function overheatWear(t: number, c: TyreCompound): number {
  return 1 + Math.max(0, t - c.window[1]) / 20;
}

/** Sliding power dissipated in the contact patch (W). */
export function slidingPower(w: TyreWorkload): number {
  return Math.abs(w.fx * w.slipX) + Math.abs(w.fy * w.slipY);
}

/**
 * Advances one tyre by dt (s), in place. `wearScale` is the race's wear
 * level (0 = off, 1 = medium).
 */
export function stepTyre(s: TyreState, w: TyreWorkload, c: TyreCompound, ambient: TyreAmbient, wearScale: number, dt: number): void {
  const k = TYRE_THERMAL;
  const size = w.width / k.refWidth;
  const p = slidingPower(w);
  const v = Math.abs(w.speed);
  const air = k.airH0 + k.airH1 * Math.pow(v, 0.8);
  const toCarcass = k.conduction * (s.surface - s.carcass);
  const dSurface = c.heat * k.surfaceShare * p - size * (toCarcass + air * (s.surface - ambient.air) + k.trackH * (s.surface - ambient.track));
  const dCarcass = c.heat * k.flex * w.load * v + size * toCarcass;
  const t = usefulTemperature(s);
  // The same energy spread over more rubber wears a wider tyre less.
  s.wear = Math.min(1, s.wear + (c.wear * wearScale * p * overheatWear(t, c) * dt) / size);
  const mass = size * c.inertia;
  s.surface += (dSurface / (mass * k.surfaceCapacity)) * dt;
  s.carcass += (dCarcass / (mass * k.carcassCapacity)) * dt;
}

/** One lap of a stint, for the radio and the HUD. */
export interface TyreLapRecord {
  /** Mean useful temperature of the four tyres over the lap (°C). */
  temperature: number;
  /** Wear of each tyre at the end of the lap (FL, FR, RL, RR). */
  wear: [number, number, number, number];
}

/** Compact, network-friendly state of a set: compound and 4 × (surface, carcass, wear). */
export interface TyreSetData {
  compound: CompoundId;
  /** Race wear level the set runs under. */
  wearScale: number;
  /** [surface, carcass, wear] × 4, in wheel order FL, FR, RL, RR. */
  tyres: number[];
}

/**
 * A set of four tyres of one compound: owned by a car, given to its physics.
 * Changing tyres in the pit lane means replacing the set, not touching the
 * physics. Wheel order is the physics' own: FL, FR, RL, RR.
 */
export class TyreSet {
  readonly tyres: TyreState[];
  /** Current grip factor of each tyre, read by the physics. */
  readonly grip = [1, 1, 1, 1];
  /** Laps completed on this set. */
  readonly history: TyreLapRecord[] = [];
  ambient: TyreAmbient = { ...DEFAULT_AMBIENT };
  private lapTempSum = 0;
  private lapTime = 0;

  constructor(
    readonly compound: TyreCompound,
    /** The race's wear level (0 = off, 1 = medium); see RaceRules. */
    readonly wearScale = 1,
    temperature = TYRE_THERMAL.blanket,
  ) {
    this.tyres = [0, 1, 2, 3].map(() => ({ surface: temperature, carcass: temperature, wear: 0 }));
    this.refreshGrip();
  }

  /** Advances tyre k by dt with the forces and slips the physics just computed. */
  step(k: number, w: TyreWorkload, dt: number): void {
    const s = this.tyres[k];
    stepTyre(s, w, this.compound, this.ambient, this.wearScale, dt);
    this.grip[k] = tyreGrip(s, this.compound);
    // Lap average, weighted by time (the four tyres step once each per physics step).
    this.lapTempSum += usefulTemperature(s) * dt;
    this.lapTime += dt;
  }

  /** Mean useful temperature of the four tyres (°C). */
  get temperature(): number {
    let t = 0;
    for (const s of this.tyres) t += usefulTemperature(s);
    return t / 4;
  }

  /** Wear of the most worn tyre. */
  get maxWear(): number {
    return Math.max(...this.tyres.map((s) => s.wear));
  }

  /** Closes a lap of the stint's history (call on crossing the line). */
  recordLap(): TyreLapRecord {
    const rec: TyreLapRecord = {
      temperature: this.lapTime > 0 ? this.lapTempSum / this.lapTime : this.temperature,
      wear: [this.tyres[0].wear, this.tyres[1].wear, this.tyres[2].wear, this.tyres[3].wear],
    };
    this.history.push(rec);
    this.lapTempSum = 0;
    this.lapTime = 0;
    return rec;
  }

  serialize(): TyreSetData {
    const tyres: number[] = [];
    for (const s of this.tyres) tyres.push(s.surface, s.carcass, s.wear);
    return { compound: this.compound.id, wearScale: this.wearScale, tyres };
  }

  /** Rebuilds a set from serialize()'s output; throws on malformed data. */
  static deserialize(data: TyreSetData): TyreSet {
    const compound = TYRE_COMPOUNDS[data.compound];
    if (!compound || !Array.isArray(data.tyres) || data.tyres.length !== 12 || !data.tyres.every(Number.isFinite) || !Number.isFinite(data.wearScale)) {
      throw new Error('Invalid tyre set data');
    }
    const set = new TyreSet(compound, data.wearScale);
    set.tyres.forEach((s, k) => {
      s.surface = data.tyres[k * 3];
      s.carcass = data.tyres[k * 3 + 1];
      s.wear = data.tyres[k * 3 + 2];
    });
    set.refreshGrip();
    return set;
  }

  private refreshGrip(): void {
    for (let k = 0; k < 4; k++) this.grip[k] = tyreGrip(this.tyres[k], this.compound);
  }
}
