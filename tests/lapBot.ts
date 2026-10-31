import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { DS, RoadPath, type RoadProjection } from '../src/world/road';
import { computeRacingLine, type RacingLine } from '../src/world/racingLine';
import { f1 } from '../src/modes/f1';
import { CarPhysics } from '../src/vehicle/carPhysics';
import { TyreSet, usefulTemperature } from '../src/vehicle/tyreWear';

/**
 * A tidy racing driver for long-run tests: follows the circuit's ideal line
 * (pure pursuit) at a share of its target speeds, and, like a real driver
 * who feels the car, scales those speeds by √(grip of its tyres): cornering
 * speed goes with the square root of the friction.
 */
export interface LapRecord {
  time: number;
  /** Mean useful temperature of the four tyres at the end of the lap (°C). */
  temperature: number;
  /** Lowest and highest useful temperature of any tyre at the end of the lap. */
  minTemp: number;
  maxTemp: number;
  /** Hottest surface seen during the lap (°C). */
  peakSurface: number;
  /** Most worn tyre at the end of the lap (0..1). */
  wear: number;
  /** Mean grip factor of the four tyres at the end of the lap. */
  grip: number;
  /** Off-track time during the lap (s). */
  off: number;
}

export interface Track {
  road: RoadPath;
  line: RacingLine;
}

const tracks = new Map<string, Track>();

/** Road and racing line of a real circuit (cached: the line takes a moment to compute). */
export function track(id: string): Track {
  let t = tracks.get(id);
  if (!t) {
    const c = CIRCUITS.find((c) => c.id === id)!;
    const road = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
    t = { road, line: computeRacingLine(road, f1.car) };
    tracks.set(id, t);
  }
  return t;
}

export interface StintOptions {
  laps: number;
  /** Share of the line's speeds (default 0.95). */
  pace?: number;
  /** Called every step with the arc length driven, e.g. to measure warm-up (dt: the step). */
  onStep?: (s: number, tyres: TyreSet, car: CarPhysics, dt: number) => void;
}

/** Drives a stint on a set of tyres from a flying start on the line; one record per lap. */
export function stint(trackId: string, tyres: TyreSet, opts: StintOptions): LapRecord[] {
  const { road: r, line } = track(trackId);
  const pace = opts.pace ?? 0.95;
  const n = line.n;
  const at = (a: Float32Array, s: number) => {
    const f = s / DS, i = Math.floor(f), t = f - i;
    return a[((i % n) + n) % n] * (1 - t) + a[(((i + 1) % n) + n) % n] * t;
  };
  const car = new CarPhysics(f1.car);
  car.tyres = tyres;
  const p0 = r.toWorld(0, at(line.u, 0));
  car.reset(p0.x, p0.z, p0.h, at(line.v, 0) * pace);
  car.gearbox.gear = 5;
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  const dt = 1 / 240;
  const L = r.lapLength;
  const laps: LapRecord[] = [];
  let hint = 0, t = 0, lapStart = 0, peak = 0, off = 0;
  while (laps.length < opts.laps && t < opts.laps * 300) {
    r.project(car.x, car.z, hint, proj);
    hint = proj.i;
    if (proj.s >= L * (laps.length + 1)) {
      const temps = tyres.tyres.map(usefulTemperature);
      laps.push({
        time: t - lapStart,
        temperature: temps.reduce((a, b) => a + b, 0) / 4,
        minTemp: Math.min(...temps),
        maxTemp: Math.max(...temps),
        peakSurface: peak,
        wear: tyres.maxWear,
        grip: tyres.grip.reduce((a, b) => a + b, 0) / 4,
        off,
      });
      tyres.recordLap();
      lapStart = t;
      peak = 0;
      off = 0;
    }
    const v = car.speed;
    const grip = (tyres.grip[0] + tyres.grip[1] + tyres.grip[2] + tyres.grip[3]) / 4;
    const scale = pace * Math.sqrt(grip);
    const look = 4 + v * 0.22;
    const tgt = r.toWorld(proj.s + look, at(line.u, proj.s + look));
    const bearing = Math.atan2(tgt.x - car.x, tgt.z - car.z) - car.heading;
    const alpha = Math.atan2(Math.sin(bearing), Math.cos(bearing));
    const angle = Math.atan((2 * f1.car.wheelbase * Math.sin(alpha)) / look);
    const want = at(line.v, proj.s + v * 0.12) * scale;
    car.step(
      dt,
      {
        steer: Math.max(-1, Math.min(1, -angle / Math.max(car.steerLock(), 0.02))),
        throttle: v < want - 0.3 ? 1 : 0,
        brake: v > want + 0.6 ? Math.min(1, (v - want) * 0.5) : 0,
        handbrake: 0,
      },
      { abs: true, autoGear: true, help: 0.7 },
    );
    t += dt;
    opts.onStep?.(proj.s, tyres, car, dt);
    for (const s of tyres.tyres) peak = Math.max(peak, s.surface);
    if (Math.abs(proj.u) > r.params.width / 2 + 1.2) off += dt;
  }
  return laps;
}
