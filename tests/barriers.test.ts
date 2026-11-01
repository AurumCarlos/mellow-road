import { describe, expect, it } from 'vitest';
import { f1 } from '../src/modes/f1';
import type { Assists } from '../src/vehicle/carPhysics';
import { createCarMaterials } from '../src/vehicle/carModel';
import { Player } from '../src/vehicle/player';
import { corners } from '../src/traffic/sat';
import { BARRIER_DEPTH, buildBarrierSet, runOffsetAt, type BarrierRun, type BarrierSet } from '../src/world/barriers';
import { BOARD_WIDTH, behindBarriers, brakeBoards, boardOffset } from '../src/world/brakeBoards';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { computeRacingLine } from '../src/world/racingLine';
import { RoadPath } from '../src/world/road';
import { Terrain } from '../src/world/terrain';
import { loadTrackside, type BarrierKind, type TracksideData } from '../src/world/tracksideData';
import type { World } from '../src/world/world';

const KMH = 1 / 3.6;
const DT = 1 / 120;
const COAST = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
const ASSISTS: Assists = { abs: true, autoGear: true, help: 0 };

const roadOf = (id: string) => {
  const c = CIRCUITS.find((x) => x.id === id)!;
  return new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
};

/** Just what Player.step reads of a World, with the circuit's barriers. */
function circuitWorld(id: string, data: TracksideData | null): World {
  const road = roadOf(id);
  const barriers = data ? buildBarrierSet(road, data) : null;
  return { road, terrain: new Terrain(road, 1), trackside: data, barriers, quality: { viewDist: 700, tileRes: 36, treeScale: 1, shadows: false }, highway: null } as unknown as World;
}

/** The longest run of a kind, its middle away from the ends. */
function longest(set: BarrierSet, kind: BarrierKind): BarrierRun {
  const len = (r: BarrierRun) => r.s[r.s.length - 1] - r.s[0];
  return set.runs.filter((r) => r.kind === kind).sort((a, b) => len(b) - len(a))[0];
}

/**
 * Signed distance (m) from (x, z) to the run's line in the world, > 0 beyond
 * it (away from the track); −Infinity past either end of the run.
 */
function pastLine(run: BarrierRun, x: number, z: number): number {
  const p = run.pts;
  const last = p.length / 2 - 2;
  let best = Infinity, signed = 0;
  for (let k = 0; k + 1 < p.length / 2; k++) {
    const ax = p[k * 2], az = p[k * 2 + 1], ex = p[k * 2 + 2] - ax, ez = p[k * 2 + 3] - az;
    const l2 = ex * ex + ez * ez;
    if (l2 < 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
    const d = Math.hypot(ax + ex * t - x, az + ez * t - z);
    if (d < best) {
      best = d;
      // +u (left of the track) is (ez, −ex) along the run's direction (forward (sin h, cos h), left (cos h, −sin h)).
      const l = Math.sqrt(l2);
      if ((k === 0 && t === 0) || (k === last && t === 1)) {
        signed = -Infinity;
        continue;
      }
      signed = run.side * ((x - ax) * (ez / l) - (z - az) * (ex / l));
    }
  }
  return signed;
}

/**
 * Sends an F1 at `kmh` into a run, `angle` off the direction of the track,
 * from 6 m in front of it, coasting. Returns how far any body corner ever
 * got past the barrier's line (m, < 0: never reached it), and the car at the end.
 */
function hit(world: World, run: BarrierRun, kmh: number, angle: number, seconds = 1.2): { past: number; player: Player } {
  const s = (run.s[0] + run.s[run.s.length - 1]) / 2;
  const line = runOffsetAt(run, s)!;
  const p = new Player(f1, createCarMaterials());
  p.place(world, s, line - run.side * 6, 0);
  const q = world.road.toWorld(s, line - run.side * 6);
  p.phys.reset(q.x, q.z, q.h + run.side * angle, kmh * KMH);
  let past = -Infinity;
  const cs: number[] = [];
  for (let t = 0; t < seconds; t += DT) {
    p.step(DT, COAST, ASSISTS, world, 1);
    corners(p.obb, cs);
    for (let k = 0; k < 4; k++) past = Math.max(past, pastLine(run, cs[k * 2], cs[k * 2 + 1]));
  }
  return { past, player: p };
}

describe('trackside barriers: collisions', () => {
  it("at Monza, an F1 at 300 km/h never goes through a barrier, whatever the angle and the kind", async () => {
    const data = await loadTrackside('it-1922')!;
    const world = circuitWorld('it-1922', data);
    const set = world.barriers!;
    for (const kind of ['wall', 'guardRail', 'tyres', 'tecpro', 'fence'] as const) {
      const run = longest(set, kind);
      expect(run, kind).toBeDefined();
      for (const deg of [10, 30, 60, 90]) {
        const { past, player } = hit(world, run, 300, (deg * Math.PI) / 180);
        // Touched it, and no further than through its own depth.
        expect(past, `${kind} at ${deg}°`).toBeGreaterThan(-BARRIER_DEPTH[kind] / 2 - 0.05);
        expect(past, `${kind} at ${deg}°`).toBeLessThan(BARRIER_DEPTH[kind] / 2 + 0.05);
        // Still on the track side of it.
        expect(pastLine(run, player.phys.x, player.phys.z), `${kind} at ${deg}°`).toBeLessThan(0);
      }
    }
  });

  it('at Monza, an F1 at 100 km/h hitting a wall at a shallow angle is turned along it', async () => {
    const data = await loadTrackside('it-1922')!;
    const world = circuitWorld('it-1922', data);
    for (const kind of ['wall', 'tyres'] as const) {
      const run = longest(world.barriers!, kind);
      const { past, player } = hit(world, run, 100, (15 * Math.PI) / 180, 1);
      expect(past, kind).toBeGreaterThan(-0.5);
      expect(past, kind).toBeLessThan(BARRIER_DEPTH[kind] / 2);
      const ph = player.phys;
      const pr = world.road.project(ph.x, ph.z, Math.floor(run.s[0] / 2));
      // Moving along the wall (the track's direction), not into it, and still going.
      const along = ph.velX * Math.sin(pr.h) + ph.velZ * Math.cos(pr.h);
      const across = run.side * (ph.velX * Math.cos(pr.h) - ph.velZ * Math.sin(pr.h));
      expect(along, kind).toBeGreaterThan(50 * KMH);
      expect(across, kind).toBeLessThan(1);
    }
  });

  it('street circuits keep their walls on the road profile; the data adds only their stands', async () => {
    for (const id of ['mc-1929', 'sg-2008', 'sa-2021']) {
      const set = buildBarrierSet(roadOf(id), await loadTrackside(id)!);
      expect(set.runs, id).toHaveLength(0);
    }
    // And without data the car meets no barrier at all off the track.
    const world = circuitWorld('it-1922', null);
    expect(world.barriers).toBeNull();
  });
});

describe('trackside barriers and stands: layout', () => {
  it('grandstands never cover any part of the track, on all the circuits', async () => {
    let kept = 0, total = 0;
    const tmp: number[] = [];
    for (const c of CIRCUITS) {
      const r = roadOf(c.id);
      const data = await loadTrackside(c.id)!;
      const set = buildBarrierSet(r, data);
      kept += set.stands.length;
      total += data.stands.length;
      const edge = r.params.width / 2 + 1.2;
      for (const f of set.stands) {
        const pts = f.pts;
        const n = pts.length / 2;
        // The outline every 0.5 m, and a 1 m grid inside.
        const near = (x: number, z: number) => {
          for (const i of r.samplesInBox(x - edge, z - edge, x + edge, z + edge, tmp)) if (Math.hypot(r.x(i) - x, r.z(i) - z) < edge) return true;
          return false;
        };
        for (let k = 0; k < n; k++) {
          const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[((k + 1) % n) * 2], bz = pts[((k + 1) % n) * 2 + 1];
          const m = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5) || 1;
          for (let t = 0; t <= m; t++) expect(near(ax + ((bx - ax) * t) / m, az + ((bz - az) * t) / m), `${c.id} stand at ${ax.toFixed(0)}, ${az.toFixed(0)}`).toBe(false);
        }
        const xs = pts.filter((_, k) => k % 2 === 0), zs = pts.filter((_, k) => k % 2 === 1);
        for (let x = Math.min(...xs); x <= Math.max(...xs); x += 1) {
          for (let z = Math.min(...zs); z <= Math.max(...zs); z += 1) {
            let inside = false;
            for (let i = 0, j = n - 1; i < n; j = i++) {
              const xi = pts[i * 2], zi = pts[i * 2 + 1], xj = pts[j * 2], zj = pts[j * 2 + 1];
              if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
            }
            if (inside) expect(near(x, z), `${c.id} stand inside at ${x.toFixed(0)}, ${z.toFixed(0)}`).toBe(false);
          }
        }
      }
    }
    expect(kept).toBeGreaterThan(total * 0.9);
  }, 120000);

  it('brake boards stand clear of the barriers of the data', async () => {
    for (const id of ['it-1922', 'gb-1948', 'bh-2002', 'be-1925', 'jp-1962']) {
      const r = roadOf(id);
      const set = buildBarrierSet(r, await loadTrackside(id)!);
      const boards = behindBarriers(r, brakeBoards(r, computeRacingLine(r, f1.car)), set);
      for (const b of boards) {
        const u = Math.abs(b.u ?? boardOffset(r, b.side));
        for (const run of set.runs) {
          if (run.side !== b.side) continue;
          const at = runOffsetAt(run, b.s);
          if (at === null) continue;
          const half = BARRIER_DEPTH[run.kind] / 2;
          const a = Math.abs(at);
          expect(a + half <= u - BOARD_WIDTH / 2 + 1e-6 || a - half >= u + BOARD_WIDTH / 2 - 1e-6, `${id} board @${b.s.toFixed(0)} in a ${run.kind} at u ${a}`).toBe(true);
        }
      }
    }
  }, 60000);
});
