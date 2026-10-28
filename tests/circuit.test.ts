import { describe, expect, it } from 'vitest';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { LapTimer, formatLap } from '../src/world/lapTimer';
import { DS, RoadPath } from '../src/world/road';
import { f1 } from '../src/modes/f1';
import { Terrain } from '../src/world/terrain';
import { TILE } from '../src/world/scenery';
import { CarPhysics } from '../src/vehicle/carPhysics';
import { computeRacingLine } from '../src/world/racingLine';

const byId = (id: string) => CIRCUITS.find((c) => c.id === id)!;
const circuitPath = (id: string) => new RoadPath(1, circuitRoad(f1.road, byId(id)), buildLap(byId(id)));

describe('real circuits', () => {
  it('builds every lap close to its official length, closed and smooth', () => {
    for (const c of CIRCUITS) {
      const lap = buildLap(c);
      const L = lap.n * DS;
      // The surveys of Estoril (−4.5 %) and Indianapolis (−3 %) are short; the others are within 1.5 %.
      expect(Math.abs(L - c.length) / c.length, c.id).toBeLessThan(0.05);
      // Closing segment is a regular step.
      const gap = Math.hypot(lap.xs[0] - lap.xs[lap.n - 1], lap.zs[0] - lap.zs[lap.n - 1]);
      expect(gap, c.id).toBeGreaterThan(DS * 0.8);
      expect(gap, c.id).toBeLessThan(DS * 1.2);
      // One full turn, or none for a figure-of-eight.
      expect([0, 2 * Math.PI], c.id).toContain(Math.abs(lap.turn));
      // Smoothed survey: no corner tighter than a ~7 m radius.
      let kMax = 0;
      for (const k of lap.kappa) kMax = Math.max(kMax, Math.abs(k));
      expect(kMax, c.id).toBeLessThan(1 / 7);
    }
  });

  it('turns right at Monaco after the start (Sainte-Dévote)', () => {
    const r = circuitPath('mc-1929');
    // Heading decreases when turning right.
    expect(r.h(200) - r.h(0)).toBeLessThan(-1);
  });

  it('finds the Suzuka crossover and lifts one branch onto a bridge', () => {
    const lap = buildLap(byId('jp-1962'));
    expect(lap.turn).toBe(0);
    expect(lap.crossings.length).toBe(1);
    const [a, b] = lap.crossings[0];
    expect(lap.ys[b] - lap.ys[a]).toBeGreaterThan(7.5);
    expect(Math.hypot(lap.xs[a] - lap.xs[b], lap.zs[a] - lap.zs[b])).toBeLessThan(DS * 2);
  });

  it('follows the real elevation of the land', () => {
    const range = (id: string) => {
      const ys = buildLap(byId(id)).ys;
      return Math.max(...ys) - Math.min(...ys);
    };
    // Reference: published elevation changes per lap.
    expect(range('be-1925')).toBeGreaterThan(80);
    expect(range('be-1925')).toBeLessThan(115);
    expect(range('at-1969')).toBeGreaterThan(50);
    expect(range('at-1969')).toBeLessThan(80);
    expect(range('br-1940')).toBeGreaterThan(30);
    expect(range('br-1940')).toBeLessThan(55);
    expect(range('it-1922')).toBeLessThan(25);
    expect(range('au-1953')).toBeLessThan(10);
  });

  it('keeps every grade drivable and the profile continuous across the line', () => {
    for (const c of CIRCUITS) {
      const { ys, n } = buildLap(c);
      let worst = 0;
      for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(ys[(i + 1) % n] - ys[i]) / DS);
      expect(worst, c.id).toBeLessThan(0.19);
    }
  });

  it('keeps arc length growing across the line, lap after lap', () => {
    const r = circuitPath('it-1922');
    const L = r.lapLength;
    let hint = Math.floor((L - 30) / DS);
    let prev = -Infinity;
    for (let s = L - 30; s < 2 * L + 30; s += 7) {
      const p = r.toWorld(s, 1.5);
      const pr = r.project(p.x, p.z, hint);
      hint = pr.i;
      expect(pr.s).toBeCloseTo(s, 0);
      expect(pr.u).toBeCloseTo(1.5, 1);
      expect(pr.s).toBeGreaterThan(prev);
      prev = pr.s;
    }
    // Same place one lap later, heading continuous across the line.
    expect(r.sample(L + 100).x).toBeCloseTo(r.sample(100).x, 6);
    expect(Math.abs(r.h(r.loop!.n) - r.h(r.loop!.n - 1))).toBeLessThan(0.05);
  });

  it('recovers the right lap when falling back on the spatial grid', () => {
    const r = circuitPath('gb-1948');
    const s = r.lapLength * 3 + 800;
    const p = r.toWorld(s, 0);
    // Stale hint far away: the grid only knows lap 0, the result must come back near the hint's lap.
    const pr = r.project(p.x, p.z, Math.floor((s - 600) / DS));
    expect(pr.s).toBeCloseTo(s, 0);
  });
});

describe('lap timer', () => {
  it('times laps from line to line with sub-step precision', () => {
    const t = new LapTimer(1000);
    const dt = 1 / 120;
    const v = 50;
    let s = -100;
    let laps = 0;
    for (let k = 0; k < 120 * 70; k++) {
      const prev = s;
      s += v * dt;
      if (t.update(dt, prev, s)) laps++;
    }
    expect(laps).toBe(3);
    expect(t.last).toBeCloseTo(20, 3);
    expect(t.best).toBeCloseTo(20, 3);
  });

  it('voids a lap that reverses over the line or cuts the track', () => {
    const t = new LapTimer(1000);
    t.update(0.1, -1, 1);
    t.update(0.1, 1, -1);
    t.update(0.1, -1, 1);
    expect(t.valid).toBe(false);
    for (let s = 1; s < 1000; s += 5) t.update(0.1, s, s + 5);
    expect(t.laps).toBe(1);
    expect(t.lastValid).toBe(false);
    expect(t.best).toBeNull();
    t.update(0.1, 1100, 1300);
    expect(t.valid).toBe(false);
    // Cutting across the infield over the line: the new lap is void from the start.
    t.update(0.1, 1950, 2050);
    expect(t.valid).toBe(false);
    for (let s = 2050; s < 3000; s += 5) t.update(0.1, s, s + 5);
    expect(t.lastValid).toBe(false);
    expect(t.best).toBeNull();
  });

  it('formats lap times', () => {
    expect(formatLap(83.4567)).toBe('1:23.457');
    expect(formatLap(9.5)).toBe('0:09.500');
  });
});

describe('circuit surface', () => {
  it('never lets the ground cover the track, and keeps raised sections closed down to the ground', () => {
    for (const c of CIRCUITS) {
      const lap = buildLap(c);
      const r = new RoadPath(1, circuitRoad(f1.road, c), lap);
      const t = new Terrain(r, 7);
      // As drawn: terrain tiles are triangles on a grid (low quality: 256 / 24 m cells).
      const step = TILE / 24;
      const drawn = (x: number, z: number) => {
        const i = Math.floor(x / step), j = Math.floor(z / step);
        const fx = x / step - i, fz = z / step - j;
        const h = (a: number, b: number) => t.heightAt((i + a) * step, (j + b) * step);
        // Same split as the tile quads: triangles (00, 01, 10) and (10, 01, 11).
        return fx + fz <= 1 ? h(0, 0) + (h(1, 0) - h(0, 0)) * fx + (h(0, 1) - h(0, 0)) * fz : h(1, 1) + (h(0, 1) - h(1, 1)) * (1 - fx) + (h(1, 0) - h(1, 1)) * (1 - fz);
      };
      for (let i = 0; i < lap.n; i += 3) {
        for (const side of [1, -1]) {
          const edge = r.toWorld(i * DS, side * (r.params.width / 2 + 1.2));
          expect(t.heightAt(edge.x, edge.z) - edge.y, `${c.id} @${i}`).toBeLessThan(0.05);
          expect(drawn(edge.x, edge.z) - edge.y, `${c.id} @${i} drawn`).toBeLessThan(0.05);
        }
      }
    }
  }, 60000);

  it('banks Zandvoort and Indianapolis with the high side outside the corner', () => {
    const zandvoort = buildLap(byId('nl-1948'));
    // Hugenholtz is a left-hander: the right side (−u) is the high one.
    const hugenholtz = Math.round(0.215 * zandvoort.n);
    expect(zandvoort.kappa[hugenholtz]).toBeGreaterThan(0);
    expect(Math.atan(-zandvoort.bank[hugenholtz]) * (180 / Math.PI)).toBeCloseTo(19, 0);
    const indy = buildLap(byId('us-1909'));
    const turn = Math.round(0.87 * indy.n);
    expect(Math.atan(indy.bank[turn]) * (180 / Math.PI)).toBeCloseTo(9, 0);
    // Elsewhere the track is flat across.
    expect(zandvoort.bank[0]).toBe(0);
    expect(buildLap(byId('it-1922')).bank.every((b) => b === 0)).toBe(true);
  });

  it('puts the car on the banked surface', () => {
    const r = circuitPath('nl-1948');
    const s = 0.215 * r.lapLength;
    const inside = r.toWorld(s, 5);
    const outside = r.toWorld(s, -5);
    expect(outside.y - inside.y).toBeGreaterThan(10 * Math.tan((17 * Math.PI) / 180));
  });
});

describe('banked physics', () => {
  const DT = 1 / 240;
  const drive = (bank: number, steer: number) => {
    const car = new CarPhysics(f1.car);
    car.reset(0, 0, 0, 40);
    car.bank = bank;
    let maxAy = 0;
    for (let t = 0; t < 4; t += DT) {
      car.step(DT, { steer, throttle: 0.35, brake: 0, handbrake: 0 }, { abs: true, autoGear: true, help: 0 });
      maxAy = Math.max(maxAy, Math.abs(car.ayF));
    }
    return { car, maxAy };
  };

  it('slides towards the low side when going straight', () => {
    // Left side higher: gravity pushes the car to its right (−x when heading along +z).
    const { car } = drive(0.3, 0);
    expect(car.x).toBeLessThan(-2);
    expect(drive(0, 0).car.x).toBeCloseTo(0, 1);
  });

  it('corners harder into a bank than on the flat', () => {
    // Full right lock at 144 km/h: a bank with the left (outside) side high adds grip.
    const flat = drive(0, 1).maxAy;
    const banked = drive(Math.tan((19 * Math.PI) / 180), 1).maxAy;
    expect(banked).toBeGreaterThan(flat * 1.1);
  });
});

describe('racing line', () => {
  it.each(['mc-1929', 'it-1922', 'gb-1948'])('keeps to the track and gives speeds the car can really hold (%s)', (id) => {
    // A bot steering onto the line (pure pursuit) at the line's target speeds, with the game's car physics.
    const c = byId(id);
    const r = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
    const line = computeRacingLine(r, f1.car);
    const n = line.n;
    const at = (a: Float32Array, s: number) => {
      const f = s / DS, i = Math.floor(f), t = f - i;
      return a[((i % n) + n) % n] * (1 - t) + a[(((i + 1) % n) + n) % n] * t;
    };
    for (let i = 0; i < n; i++) expect(Math.abs(line.u[i])).toBeLessThanOrEqual(r.params.width / 2 - f1.car.body.width / 2);
    const car = new CarPhysics(f1.car);
    const p0 = r.toWorld(0, at(line.u, 0));
    car.reset(p0.x, p0.z, p0.h, at(line.v, 0));
    car.gearbox.gear = 5;
    const proj = { s: 0, u: 0, y: 0, h: 0, i: 0 };
    let hint = 0, t = 0, off = 0, maxU = 0;
    const dt = 1 / 240;
    while (t < 200) {
      r.project(car.x, car.z, hint, proj);
      hint = proj.i;
      if (proj.s >= r.lapLength) break;
      const v = car.speed;
      const look = 4 + v * 0.22;
      const tgt = r.toWorld(proj.s + look, at(line.u, proj.s + look));
      const alpha = Math.atan2(Math.sin(Math.atan2(tgt.x - car.x, tgt.z - car.z) - car.heading), Math.cos(Math.atan2(tgt.x - car.x, tgt.z - car.z) - car.heading));
      const angle = Math.atan((2 * f1.car.wheelbase * Math.sin(alpha)) / look);
      const want = at(line.v, proj.s + v * 0.12);
      car.step(dt, { steer: Math.max(-1, Math.min(1, -angle / Math.max(car.steerLock(), 0.02))), throttle: v < want - 0.3 ? 1 : 0, brake: v > want + 0.6 ? Math.min(1, (v - want) * 0.5) : 0, handbrake: 0 }, { abs: true, autoGear: true, help: 0.7 });
      t += dt;
      // Off = the car's centre beyond the kerbs (the barriers stand just behind them at Monaco).
      if (Math.abs(proj.u) > r.params.width / 2 + 1.2) off += dt;
      maxU = Math.max(maxU, Math.abs(proj.u));
    }
    expect(maxU).toBeLessThan(r.params.width / 2 + 1.2);
    let profile = 0;
    for (let i = 0; i < n; i++) profile += DS / line.v[i];
    expect(off).toBe(0);
    // The bot loses a little to its own lag; much more would mean the line asks for the impossible.
    expect(t / profile).toBeLessThan(1.06);
    // Slowest corner and top speed are in the right range for an F1.
    expect(Math.min(...line.v) * 3.6).toBeGreaterThan(35);
    expect(Math.max(...line.v) * 3.6).toBeGreaterThan(280);
  }, 120000);

  it('swings wide before a hairpin, clips the apex, and runs wide again (Monaco, Loews)', () => {
    const lap = buildLap(byId('mc-1929'));
    const r = new RoadPath(1, circuitRoad(f1.road, byId('mc-1929')), lap);
    const line = computeRacingLine(r, f1.car);
    // Tightest left-hander: the hairpin (κ > 0 turns left, +u is the left side).
    let apex = 0;
    for (let i = 0; i < lap.n; i++) if (lap.kappa[i] > lap.kappa[apex]) apex = i;
    const half = r.params.width / 2 - f1.car.body.width / 2;
    expect(line.u[apex]).toBeGreaterThan(half * 0.6);
    expect(line.u[apex - 15]).toBeLessThan(line.u[apex] - 2);
    // Taken slowly, as in reality (about 48 km/h).
    expect(line.v[apex] * 3.6).toBeGreaterThan(30);
    expect(line.v[apex] * 3.6).toBeLessThan(60);
  });
});
