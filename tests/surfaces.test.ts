import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { f1 } from '../src/modes/f1';
import { CarPhysics, type Assists } from '../src/vehicle/carPhysics';
import { createCarMaterials } from '../src/vehicle/carModel';
import { Player } from '../src/vehicle/player';
import { SURFACE_GRIP } from '../src/vehicle/surfaceGrip';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { RoadPath } from '../src/world/road';
import { Terrain } from '../src/world/terrain';
import { baseSurface, loadTrackside, surfaceAt, type Surface, type TracksideData } from '../src/world/tracksideData';
import { buildTracksideGround } from '../src/world/tracksideGround';
import type { World } from '../src/world/world';

const DT = 1 / 240;
const KMH = 1 / 3.6;
const IDLE = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
const ASSISTS: Assists = { abs: true, autoGear: true, help: 0 };

/** Just what Player.step reads of a World: a circuit's road, terrain and (maybe) trackside data. */
function circuitWorld(id: string, trackside: TracksideData | null): World {
  const c = CIRCUITS.find((x) => x.id === id)!;
  const road = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
  return { road, terrain: new Terrain(road, 1), trackside, quality: { viewDist: 700, tileRes: 36, treeScale: 1, shadows: false }, highway: null } as unknown as World;
}

/** Places an F1 at (s, u) along the track and lets it settle a few steps without input (the wheels find their ground). */
function standAt(world: World, s: number, u: number): Player {
  const p = new Player(f1, createCarMaterials());
  p.place(world, s, u, 0);
  for (let k = 0; k < 3; k++) p.step(1 / 120, IDLE, ASSISTS, world, 1);
  return p;
}

describe('trackside surfaces: physics', () => {
  it('an F1 coasting into gravel at 150 km/h, wheels straight, stops in 60 to 80 m', () => {
    const car = new CarPhysics(f1.car);
    car.reset(0, 0, 0, 150 * KMH);
    for (let k = 0; k < 4; k++) {
      car.grip[k] = SURFACE_GRIP.gravel.grip;
      car.drag[k] = SURFACE_GRIP.gravel.drag;
    }
    let t = 0;
    while (car.vx > 0.5 && t < 30) {
      car.step(DT, IDLE, ASSISTS);
      t += DT;
    }
    const d = Math.hypot(car.x, car.z);
    expect(d).toBeGreaterThan(60);
    expect(d).toBeLessThan(80);
  });

  it('sand holds less and drags more than gravel, gravel more than grass, grass more than the run-offs', () => {
    const order: Surface[] = ['tarmacRunoff', 'paintedStripes', 'grass', 'gravel', 'sand'];
    for (let k = 1; k < order.length; k++) {
      expect(SURFACE_GRIP[order[k]].grip).toBeLessThan(SURFACE_GRIP[order[k - 1]].grip);
      expect(SURFACE_GRIP[order[k]].drag).toBeGreaterThanOrEqual(SURFACE_GRIP[order[k - 1]].drag);
    }
  });

  it("the Player feels Monza's gravel traps where the data puts them (Lesmo 1, Parabolica)", async () => {
    const data = await loadTrackside('it-1922')!;
    const world = circuitWorld('it-1922', data);
    // Outside of Lesmo 1 and of the Parabolica (left of the track), deep in the traps.
    for (const [s, u] of [
      [2582, 20],
      [5021, 22],
    ]) {
      expect(surfaceAt(data, s, u)).toBe('gravel');
      const p = standAt(world, s, u);
      for (let k = 0; k < 4; k++) {
        expect(p.phys.grip[k]).toBeCloseTo(SURFACE_GRIP.gravel.grip);
        expect(p.phys.drag[k]).toBeCloseTo(SURFACE_GRIP.gravel.drag);
      }
      // The wheels settle into the gravel: the car sits below the bare ground.
      const bare = standAt(circuitWorld('it-1922', null), s, u);
      expect(bare.y - p.y).toBeCloseTo(SURFACE_GRIP.gravel.sink, 2);
    }
  });

  it('the track and kerbs keep their grip; unzoned ground is the landscape (grass at Monza)', async () => {
    const data = await loadTrackside('it-1922')!;
    const world = circuitWorld('it-1922', data);
    const onTrack = standAt(world, 2582, 0);
    for (let k = 0; k < 4; k++) expect(onTrack.phys.grip[k]).toBe(1);
    expect(baseSurface(data)).toBe('grass');
    // Somewhere no zone covers (beyond the 120 m of data).
    const far = standAt(world, 2582, 125);
    for (let k = 0; k < 4; k++) expect(far.phys.grip[k]).toBeCloseTo(SURFACE_GRIP.grass.grip);
  });

  it('without trackside data (still loading) the ground is the road profile, as before', () => {
    const world = circuitWorld('it-1922', null);
    // Beyond the shoulder: the old rough ground.
    const p = standAt(world, 2582, 20);
    for (let k = 0; k < 4; k++) {
      expect(p.phys.grip[k]).toBeCloseTo(0.6);
      expect(p.phys.drag[k]).toBeCloseTo(0.05);
    }
  });
});

describe('trackside surfaces: rendering', () => {
  it('draws exactly the zones the physics feels, and leaves the natural ground to the landscape', async () => {
    for (const id of ['it-1922', 'bh-2002', 'gb-1948', 'fr-1969']) {
      const data = await loadTrackside(id)!;
      const world = circuitWorld(id, data);
      const { road, terrain } = world;
      terrain.gridStep = 256 / 36;
      const ground = buildTracksideGround(road, terrain, data, new THREE.MeshBasicMaterial(), false);
      const pos = ground.mesh.geometry.getAttribute('position');
      const tris = pos.count / 3;
      expect(tris, id).toBeGreaterThan(1000);
      // Every 7th triangle: its centre lies in a zone of a drawn (not natural) surface.
      const proj = { s: 0, u: 0, y: 0, h: 0, i: 0 };
      let misses = 0;
      let n = 0;
      for (let t = 0; t < tris; t += 7) {
        const x = (pos.getX(t * 3) + pos.getX(t * 3 + 1) + pos.getX(t * 3 + 2)) / 3;
        const z = (pos.getZ(t * 3) + pos.getZ(t * 3 + 1) + pos.getZ(t * 3 + 2)) / 3;
        road.nearest(x, z, 200, proj);
        const f = surfaceAt(data, proj.s, proj.u);
        n++;
        if (!f || f === baseSurface(data)) misses++;
      }
      // Only slivers along zone edges may project just outside (chords of the lap's 2 m rows).
      expect(misses / n, id).toBeLessThan(0.01);
      ground.dispose();
    }
  });
});
