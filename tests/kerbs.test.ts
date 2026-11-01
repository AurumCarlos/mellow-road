import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { f1 } from '../src/modes/f1';
import { createCarMaterials } from '../src/vehicle/carModel';
import { Player } from '../src/vehicle/player';
import { SURFACE_GRIP } from '../src/vehicle/surfaceGrip';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { KERB_GRIP, KERB_WIDTH, kerbHeight, kerbPitch, ridgeGain, ridgeUnderPatch, tooth, WET_PAINT, type KerbType } from '../src/world/kerbs';
import { DS, RoadPath } from '../src/world/road';
import { buildRoadChunk, CHUNK_SAMPLES } from '../src/world/roadMesh';
import { Terrain } from '../src/world/terrain';
import { loadTrackside, packTrackside, unpackTrackside, type TracksideData } from '../src/world/tracksideData';
import type { World } from '../src/world/world';
import { SurfaceProbe } from './surfaceProbe';

const KMH = 1 / 3.6;
const DT = 1 / 240;
const IDLE = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
const ASSISTS = { abs: true, autoGear: true, help: 0.7 };
const RED = 0xc8392f;
const WHITE = 0xe9e6dc;
const RUNOFF = 0x6a6c6e;
const YELLOW = 0xe8c21e;

const roadOf = (id: string) => {
  const c = CIRCUITS.find((x) => x.id === id)!;
  return new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
};

/** Just what Player.step reads of a World. */
function worldOf(road: RoadPath, trackside: TracksideData | null = null): World {
  return { road, terrain: new Terrain(road, 1), trackside, barriers: null, quality: { viewDist: 700, tileRes: 36, treeScale: 1, shadows: false }, highway: null } as unknown as World;
}

/** First lap sample (from `from`) whose kerb on `side` is `type`, with the same kerb for `run` samples. */
function findKerb(road: RoadPath, side: 1 | -1, type: KerbType | null, run = 12, from = 0): number {
  for (let i = from; i < road.loop!.n; i++) {
    let ok = true;
    for (let d = 0; d < run && ok; d++) ok = road.kerbAt(i + d, side) === type;
    if (ok) return i;
  }
  throw new Error(`no ${type} kerb run`);
}

/** Start of Monza's longest straight (arc length), with a stretch of kerb laid by hand on its left. */
function monzaStraight(type: KerbType): { road: RoadPath; s0: number } {
  const road = roadOf('it-1922');
  const i = findKerb(road, 1, null, 300);
  const s0 = (i + 50) * DS;
  road.setKerbZones([{ s0, s1: s0 + 500, side: 1, type }]);
  return { road, s0 };
}

interface Crossing {
  minLoad: number;
  maxRelief: number;
  /** Time (s) some wheel spent off the ground. */
  air: number;
  finite: boolean;
  kmh: number;
  maxHeave: number;
}

/**
 * An F1 at a steady speed steers off the line onto the left kerb and on
 * across it, reaching `into` m past the asphalt's edge `len` m later (a
 * pure-pursuit driver, as in lapBot.ts).
 */
function cross(type: KerbType, kmh: number, into: number, len: number, seconds = 2.5): Crossing {
  const { road, s0 } = monzaStraight(type);
  const world = worldOf(road);
  const W = road.params.width / 2;
  const startU = W - 1.5;
  const p = new Player(f1, createCarMaterials());
  p.place(world, s0 - 20, startU, kmh * KMH);
  const lineU = (s: number) => startU + Math.min(1, Math.max(0, (s - s0) / len)) * (W + into - startU);
  const out: Crossing = { minLoad: Infinity, maxRelief: 0, air: 0, finite: true, kmh: 0, maxHeave: 0 };
  for (let k = 0; k < seconds / DT; k++) {
    const ph = p.phys;
    const s = p.proj.s;
    const look = 6 + ph.vx * 0.25;
    const tgt = road.toWorld(s + look, lineU(s + look));
    const bearing = Math.atan2(tgt.x - ph.x, tgt.z - ph.z) - ph.heading;
    const alpha = Math.atan2(Math.sin(bearing), Math.cos(bearing));
    const angle = Math.atan((2 * f1.car.wheelbase * Math.sin(alpha)) / look);
    const steer = Math.max(-1, Math.min(1, -angle / Math.max(ph.steerLock(), 0.02)));
    p.step(DT, { ...IDLE, steer, throttle: ph.vx < kmh * KMH ? 1 : 0 }, ASSISTS, world, 1);
    if (s < s0 - 5) continue;
    out.minLoad = Math.min(out.minLoad, ...ph.wheels.map((w) => w.fz));
    out.maxRelief = Math.max(out.maxRelief, ...ph.relief);
    if (ph.wheels.some((w) => w.fz <= 0)) out.air += DT;
    out.maxHeave = Math.max(out.maxHeave, Math.abs(ph.heave));
    out.finite &&= [ph.x, ph.z, ph.vx, ph.vy, ph.r, ph.heave, ph.pitch, ph.roll, ...ph.wheelRise].every(Number.isFinite);
  }
  out.kmh = p.phys.vx / KMH;
  return out;
}

describe('kerb profile', () => {
  it('is a sawtooth along the track: ridges of the pitch, sharp drop, mean half the ridge', () => {
    const pitch = kerbPitch('standard');
    expect(pitch).toBe(0.3);
    expect(tooth(0, pitch)).toBe(0);
    expect(tooth(0.225, pitch)).toBeCloseTo(1, 6);
    expect(tooth(0.3, pitch)).toBeCloseTo(0, 6);
    // Averaging a whole number of pitches gives the mean; a short patch follows the ridge.
    expect(ridgeUnderPatch(1.234, pitch, 0.6)).toBeCloseTo(0.5, 6);
    let sum = 0;
    for (let k = 0; k < 2000; k++) sum += tooth(1 + (k / 2000) * 0.2, pitch);
    expect(ridgeUnderPatch(1.1, pitch, 0.2)).toBeCloseTo(sum / 2000, 3);
  });

  it('rises from the track over 30 cm, rides 3 cm high with 2 cm ridges, and is drawn at its mean', () => {
    const slow = { patch: 0, speed: 1, rate: 240 };
    expect(kerbHeight('standard', 0, 0)).toBe(0);
    expect(kerbHeight('standard', 5, 0, slow)).toBe(0);
    expect(kerbHeight('standard', 0.225, 0.6, slow)).toBeCloseTo(0.05, 6);
    expect(kerbHeight('standard', 0.3, 0.6, slow)).toBeCloseTo(0.03, 6);
    expect(kerbHeight('standard', 0.1, 0.6)).toBeCloseTo(0.04, 6);
    expect(kerbHeight('standard', 0, 0.15)).toBeCloseTo(0.02, 6);
    // Back down over its outer 30 cm: a car running wide rolls off it.
    expect(kerbHeight('standard', 0, KERB_WIDTH)).toBe(0);
    // A sausage stands 12 cm; a flat kerb 1 cm, without ridges.
    expect(kerbHeight('sausage', 0, 0.9)).toBeCloseTo(0.12, 6);
    expect(kerbHeight('flat', 0.1, 0.6, slow)).toBeCloseTo(0.01, 6);
  });

  it('lets the suspension feel the ridges only as fast as the simulation can follow them', () => {
    // 240 Hz steps: full up to 30 Hz (32 km/h on 30 cm ridges), none from 60 Hz (65 km/h) on.
    expect(ridgeGain('standard', 25 * KMH, 240)).toBe(1);
    expect(ridgeGain('standard', 70 * KMH, 240)).toBe(0);
    expect(ridgeGain('standard', 300 * KMH, 240)).toBe(0);
    const fast = { patch: 0.2, speed: 300 * KMH, rate: 240 };
    for (let s = 0; s < 1; s += 0.01) expect(kerbHeight('standard', s, 0.6, fast)).toBeCloseTo(0.04, 9);
  });
});

describe('kerbs on the circuits', () => {
  it('follow the rules: standard at the inside of corners, flat at the outside, none along the straights', () => {
    const road = roadOf('it-1922');
    const n = road.loop!.n;
    let corners = 0;
    for (let i = 0; i < n; i++) {
      const left = road.kerbAt(i, 1);
      const right = road.kerbAt(i, -1);
      if (!road.isCorner(i)) {
        expect(left).toBeNull();
        expect(right).toBeNull();
        continue;
      }
      corners++;
      expect([left, right].sort()).toEqual(['flat', 'standard']);
      // In the corner itself, the standard kerb is on the side it turns to.
      const k = road.curvature(i * DS);
      if (Math.abs(k) > 1 / 100) expect(k > 0 ? left : right).toBe('standard');
    }
    expect(corners).toBeGreaterThan(n * 0.2);
  });

  it('never invent a sausage: none on any circuit, rules and trackside data together', async () => {
    for (const c of CIRCUITS) {
      const road = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
      const data = await loadTrackside(c.id);
      if (data?.kerbs) road.setKerbZones(data.kerbs);
      for (let i = 0; i < road.loop!.n; i++) {
        expect(road.kerbAt(i, 1)).not.toBe('sausage');
        expect(road.kerbAt(i, -1)).not.toBe('sausage');
      }
    }
  }, 60000);

  it('take kerbs laid by hand from the trackside data, packed and unpacked', () => {
    const data: TracksideData = { id: 'x', style: 'classic', length: 1000, zones: [], barriers: [], stands: [], kerbs: [{ s0: 10, s1: 40, side: -1, type: 'sausage' }] };
    expect(unpackTrackside(packTrackside(data)).kerbs).toEqual(data.kerbs);
    // Files without kerbs stay as they are.
    expect(packTrackside({ ...data, kerbs: undefined }).kerbs).toBeUndefined();
    const { road, s0 } = monzaStraight('sausage');
    expect(road.kerbAt(s0 / DS + 3, 1)).toBe('sausage');
    expect(road.kerbAt(s0 / DS + 3, -1)).toBeNull();
    expect(road.kerbDy(s0 + 6, road.params.width / 2 + 0.9)).toBeCloseTo(0.12, 6);
  });

  it('are flat along the straights and nothing on the asphalt', () => {
    const road = roadOf('it-1922');
    const W = road.params.width / 2;
    const i = findKerb(road, 1, null, 50);
    for (let into = 0; into <= KERB_WIDTH; into += 0.1) {
      expect(road.kerbDy((i + 10) * DS + 0.7, W + into)).toBe(0);
      expect(road.kerbDy((i + 10) * DS + 0.7, -W - into)).toBe(0);
    }
    const c = findKerb(road, 1, 'standard');
    for (let u = -W; u <= W; u += 0.5) expect(road.surfaceDy((c + 4) * DS + 0.3, u)).toBe(0);
  });

  it('are drawn exactly where and as high as the wheels feel them', () => {
    const road = roadOf('it-1922');
    const W = road.params.width / 2;
    const mat = new THREE.MeshBasicMaterial();
    const probe = new SurfaceProbe();
    // A corner with its kerbs, and the run-in from the straight before it.
    const c = findKerb(road, 1, 'standard');
    const chunk = Math.floor(c / CHUNK_SAMPLES);
    for (const k of [chunk - 1, chunk, chunk + 1]) probe.add(buildRoadChunk(road, k, { surface: mat, lamp: mat, fence: mat }).group);
    let kerbs = 0, plain = 0;
    for (let s = (chunk - 1) * CHUNK_SAMPLES * DS + 0.37; s < (chunk + 2) * CHUNK_SAMPLES * DS; s += 0.83) {
      for (const side of [1, -1] as const) {
        for (const into of [0.05, 0.2, 0.45, 0.75, 1.05, 1.15]) {
          const u = side * (W + into);
          const q = road.toWorld(s, u);
          const top = probe.hits(q.x, q.z)[0];
          expect(top, `nothing drawn at s ${s.toFixed(1)}, u ${u}`).toBeDefined();
          // A few mm on the ramps only: in the chicane (12 m radius) the mesh's chords and toWorld's offsets differ by ~3 cm sideways.
          expect(Math.abs(top.y - (q.y + road.kerbDy(s, u)))).toBeLessThan(0.005);
          const type = road.kerbAt(Math.floor(s / DS), side);
          if (type) {
            kerbs++;
            expect([RED, WHITE]).toContain(top.color);
          } else {
            plain++;
            expect(top.color).toBe(RUNOFF);
          }
        }
      }
    }
    expect(kerbs).toBeGreaterThan(50);
    expect(plain).toBeGreaterThan(50);
  });

  it('paint a sausage yellow on its hump', () => {
    const { road, s0 } = monzaStraight('sausage');
    const mat = new THREE.MeshBasicMaterial();
    const probe = new SurfaceProbe();
    probe.add(buildRoadChunk(road, Math.floor((s0 + 100) / DS / CHUNK_SAMPLES), { surface: mat, lamp: mat, fence: mat }).group);
    const s = (Math.floor((s0 + 100) / DS / CHUNK_SAMPLES) * CHUNK_SAMPLES + 10) * DS + 0.5;
    const q = road.toWorld(s, road.params.width / 2 + 0.9);
    const top = probe.hits(q.x, q.z)[0];
    expect(top.color).toBe(YELLOW);
    expect(top.y - q.y).toBeCloseTo(0.12, 2);
  });

  it('hold the tyres like paint: 0.95 dry, 0.6 of the rain on top in the wet; the straights are tarmac run-off', () => {
    const road = roadOf('it-1922');
    const world = worldOf(road);
    const W = road.params.width / 2;
    const c = findKerb(road, 1, 'standard');
    for (const wet of [1, 0.85]) {
      const p = new Player(f1, createCarMaterials());
      p.place(world, (c + 4) * DS, W + 0.6 - f1.car.track / 2, 0);
      // (The first steps only find where the wheels are.)
      for (let k = 0; k < 3; k++) p.step(DT, IDLE, ASSISTS, world, wet);
      // Left wheels on the kerb, right wheels on the track.
      expect(p.phys.grip[0]).toBeCloseTo(KERB_GRIP * wet * (wet < 1 ? WET_PAINT : 1));
      expect(p.phys.grip[1]).toBeCloseTo(wet);
    }
    const i = findKerb(road, 1, null, 50);
    const p = new Player(f1, createCarMaterials());
    p.place(world, (i + 20) * DS, W + 0.6 - f1.car.track / 2, 0);
    for (let k = 0; k < 3; k++) p.step(DT, IDLE, ASSISTS, world, 1);
    expect(p.phys.grip[0]).toBeCloseTo(SURFACE_GRIP.tarmacRunoff.grip);
    expect(p.phys.relief[0]).toBe(0);
  });
});

describe('kerbs in the physics', () => {
  for (const kmh of [100, 200, 300]) {
    it(`an F1 rides over a standard kerb at ${kmh} km/h, wheels on the ground, nothing diverging`, () => {
      // Onto the kerb and over it, ~6° across, out onto the shoulder.
      const r = cross('standard', kmh, 2.5, 40);
      expect(r.maxRelief).toBeGreaterThan(0.035);
      expect(r.finite).toBe(true);
      expect(r.air).toBe(0);
      expect(r.minLoad).toBeGreaterThan(300);
      expect(r.maxHeave).toBeLessThan(0.08);
      expect(Math.abs(r.kmh - kmh)).toBeLessThan(kmh * 0.1);
    });
  }

  it('an F1 riding a standard kerb at walking pace feels its ridges, without hopping', () => {
    const { road, s0 } = monzaStraight('standard');
    const world = worldOf(road);
    const W = road.params.width / 2;
    const p = new Player(f1, createCarMaterials());
    // Left wheels on the kerb's top.
    p.place(world, s0 + 20, W + 0.6 - f1.car.track / 2, 20 * KMH);
    let lo = Infinity, hi = -Infinity, minLoad = Infinity;
    for (let k = 0; k < 240; k++) {
      p.step(DT, { ...IDLE, throttle: p.phys.vx < 20 * KMH ? 0.3 : 0 }, ASSISTS, world, 1);
      if (k < 24) continue;
      lo = Math.min(lo, p.phys.relief[0]);
      hi = Math.max(hi, p.phys.relief[0]);
      minLoad = Math.min(minLoad, ...p.phys.wheels.map((w) => w.fz));
    }
    // 2 cm ridges, averaged over a 20 cm contact patch.
    expect(hi - lo).toBeGreaterThan(0.005);
    expect(minLoad).toBeGreaterThan(500);
  });

  it('a sausage kerb launches a wheel off the ground, and the car lands and drives on', () => {
    const r = cross('sausage', 100, 2.5, 25);
    expect(r.maxRelief).toBeGreaterThan(0.1);
    expect(r.air).toBeGreaterThan(0.02);
    expect(r.finite).toBe(true);
    expect(r.kmh).toBeGreaterThan(80);
  });
});
