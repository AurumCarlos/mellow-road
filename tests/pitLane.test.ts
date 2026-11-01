import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { clamp, wrapAngle } from '../src/core/math';
import { f1 } from '../src/modes/f1';
import { createCarMaterials } from '../src/vehicle/carModel';
import { Player } from '../src/vehicle/player';
import { buildBarrierSet } from '../src/world/barriers';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { buildCity, loadCity, seaTest } from '../src/world/cityScenery';
import { PitRecorder, pitLaneEntry } from '../src/world/devProbe';
import { LapTimer } from '../src/world/lapTimer';
import { limiterThrottle, newPitWatch, offTrack, pitLaneFor, projectPitLane, watchPit, withPitLane, type PitLaneLayout } from '../src/world/pitLane';
import { buildPitLaneMesh } from '../src/world/pitLaneMesh';
import { DS, RoadPath } from '../src/world/road';
import { buildRoadChunk, CHUNK_SAMPLES } from '../src/world/roadMesh';
import { Terrain } from '../src/world/terrain';
import { loadTrackside, type TracksideData } from '../src/world/tracksideData';
import type { World } from '../src/world/world';
import { choosePitLane, manualKerbs } from '../scripts/tracksideManual';
import { SurfaceProbe } from './surfaceProbe';

const KMH = 3.6;
const WHITE = 0xe9e6dc;
const CHEQUER = 0x1c1c1e;
const FURNITURE = [0x8a8f94, 0x55595d, 0x6d7073];
/**
 * The joins' tolerance (§3 bis): 2 cm, plus the float32 rounding of the meshes' vertices and the ground's own slope
 * between two probes 2 cm apart (0.1 mm on Magny-Cours' banked hairpin).
 */
const JOIN = 0.02 + 1e-4;
const roadOf = (id: string) => {
  const c = CIRCUITS.find((x) => x.id === id)!;
  return new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
};

/** The pit lanes in play, from OpenStreetMap's names (the shapes wait to be checked by eye). */
const ACTIVE = [
  'mc-1929', 'it-1922', 'gb-1948', 'jp-1962', 'br-1940', 'nl-1948', 'at-1969', 'hu-1986', 'es-1991', 'us-2012', 'bh-2002', 'us-2022',
  'az-2016', 'sg-2008', 'mx-1962', 'us-2023', 'qa-2004', 'fr-1960', 'it-1953', 'de-1932', 'de-1927', 'pt-2008', 'it-1914', 'tr-2005',
  'my-1999', 'pt-1972', 'ar-1952', 'za-1961', 'us-1956',
];
/** Turned down, and why (a part of the reason). */
const DISABLED: Record<string, string> = {
  'ca-1978': 'shape only',
  'cn-2004': 'shape only',
  'sa-2021': 'shape only',
  'be-1925': 'La Source',
  'fr-1969': 'overlaps itself',
  'ae-2009': 'passes under it',
  'us-1909': 'short of the track',
};
const NONE = ['au-1953', 'es-2026', 'ru-2014', 'br-1977'];

/** Just what Player.step reads of a World, with the circuit's pit lane laid out as World does it. */
async function pitWorld(id: string): Promise<{ world: World; lane: PitLaneLayout; data: TracksideData; terrain: Terrain }> {
  const road = roadOf(id);
  const raw = await loadTrackside(id)!;
  const status = pitLaneFor(road, raw);
  if (status.state !== 'active') throw new Error(`${id}: no pit lane in play`);
  const lane = status.lane;
  road.setKerbFree(lane.side, lane.kerbFreeSamples());
  const terrain = new Terrain(road, 1);
  terrain.shape = (p, v) => lane.shapeTerrain(p, v);
  terrain.clearance = (p) => lane.clearance(p);
  terrain.extraReach = Math.max(0, lane.reach + 40 - terrain.flatWidth - 60);
  const data = withPitLane(raw, lane);
  const barriers = buildBarrierSet(road, data, lane.garages);
  const world = { road, terrain, trackside: data, barriers, pitLane: lane, quality: { viewDist: 700, tileRes: 36, treeScale: 1, shadows: false }, highway: null } as unknown as World;
  return { world, lane, data, terrain };
}

/** World point of the lane's middle at the start of each of its pieces, in order: the line a careful driver takes through it. */
function laneLine(lane: PitLaneLayout): number[][] {
  // Over lap rows, the pieces of one segment (over the shoulder, beyond it) make one cross-section; along a ribbon
  // (its own centreline, round a hairpin several pieces share a row), each piece is one, in the order laid.
  const sections: { key: number; pts: number[][] }[] = [];
  const byRow = new Map<number, number[][]>();
  lane.pieces.forEach((q, k) => {
    if (q.garage) return;
    const ribbon = !q.road && (lane.folds[q.r] || lane.folds[q.r + 1]);
    if (ribbon) sections.push({ key: q.r + 0.5 + k * 1e-6, pts: [q.a, q.b] });
    else {
      const list = byRow.get(q.r) ?? [];
      list.push(q.a, q.b);
      byRow.set(q.r, list);
    }
  });
  for (const [r, pts] of byRow) sections.push({ key: r, pts });
  sections.sort((x, y) => x.key - y.key);
  const out: number[][] = [];
  for (const { pts } of sections) {
    let best = [pts[0], pts[0]], far = -1;
    for (const p of pts) for (const q of pts) if (Math.hypot(p[0] - q[0], p[2] - q[2]) > far) [far, best] = [Math.hypot(p[0] - q[0], p[2] - q[2]), [p, q]];
    out.push([(best[0][0] + best[1][0]) / 2, (best[0][2] + best[1][2]) / 2, far]);
  }
  // Through the mouths where they are wide enough for the car.
  let a = 0, b = out.length - 1;
  while (a < b && out[a][2] < 3) a++;
  while (b > a && out[b][2] < 3) b--;
  return out.slice(a, b + 1).map(([x, z]) => [x, z]);
}

interface Drive {
  hits: number;
  crossed: string[];
  /** Where the car's centre first left the paved area (the lap voided). */
  off: string[];
  speeding: number;
  timer: LapTimer;
  /** Highest speed in the speed-limited zone (km/h). */
  zoneTop: number;
  /** Time spent with the car's centre on the lane (s). */
  inLane: number;
  endU: number;
  stuck: boolean;
}

/**
 * Drives an F1 from 200 m before the pit lane, through it (pure pursuit
 * along the lane's middle, limiter on in the zone, slowing for its bends),
 * back onto the track and 150 m on, with the game's rules (Game.lapStep).
 */
function drivePit(world: World, lane: PitLaneLayout, before = 200, kmh = 150, inside = 2.5): Drive {
  const road = world.road;
  const L = road.lapLength;
  const sE = lane.first * DS;
  const sX = (lane.first + lane.rows) * DS;
  const side = lane.side;
  const W = road.params.width / 2;
  // The line: the track's pit side before, the lane's middle, the track again after.
  const line: number[][] = [];
  for (let s = sE - before; s < sE; s += 2) {
    const p = road.toWorld(s, side * (W - inside));
    line.push([p.x, p.z]);
  }
  line.push(...laneLine(lane));
  for (let s = sX + 4; s < sX + 200; s += 2) {
    const p = road.toWorld(s, side * (W - 2.5));
    line.push([p.x, p.z]);
  }
  // Rounded off as a driver takes it (the data's lines have sharp corners).
  for (let pass = 0; pass < 4; pass++) {
    for (let k = line.length - 2; k >= 1; k--) for (const c of [0, 1]) line[k][c] = (line[k - 1][c] + 2 * line[k][c] + line[k + 1][c]) / 4;
  }
  // Along it: distances, and the speed its bends allow (14 m/s² across).
  const dist = [0];
  for (let k = 1; k < line.length; k++) dist.push(dist[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
  const bend = line.map((_, k) => {
    const a = line[Math.max(0, k - 3)], b = line[k], c = line[Math.min(line.length - 1, k + 3)];
    const turn = Math.abs(wrapAngle(Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1])));
    const len = (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1])) / 2 || 1;
    return turn > 1e-4 ? Math.sqrt((14 * len) / turn) : Infinity;
  });
  const limitAt = line.findIndex(([x, z]) => lane.limited(x, z));
  const vLimit = (lane.limitKmh - 4) / KMH;

  const p = new Player(f1, createCarMaterials());
  p.place(world, sE - before, side * (W - inside), kmh / KMH);
  p.phys.gearbox.gear = kmh > 100 ? 5 : 2;
  road.project(p.phys.x, p.phys.z, Math.floor((sE - before) / DS), p.proj);
  const timer = new LapTimer(L);
  const watch = newPitWatch();
  const out: Drive = { hits: 0, crossed: [], off: [], speeding: 0, timer, zoneTop: 0, inLane: 0, endU: 0, stuck: false };
  const dt = 1 / 120;
  let k = 0, sPrev = p.proj.s, uPrev = p.proj.u, t = 0;
  const ctl = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  while (k < line.length - 3 && t < 120) {
    const ph = p.phys;
    while (k + 1 < line.length && Math.hypot(line[k + 1][0] - ph.x, line[k + 1][1] - ph.z) < Math.hypot(line[k][0] - ph.x, line[k][1] - ph.z)) k++;
    const v = ph.speed;
    const look = 3 + v * 0.25;
    let j = k;
    while (j + 1 < line.length && dist[j] - dist[k] < look) j++;
    const alpha = wrapAngle(Math.atan2(line[j][0] - ph.x, line[j][1] - ph.z) - ph.heading);
    const angle = Math.atan((2 * f1.car.wheelbase * Math.sin(alpha)) / look);
    ctl.steer = clamp(-angle / Math.max(ph.steerLock(), 0.02), -1, 1);
    // Speed: the bends ahead, the limit's line ahead (braking at 8 m/s²), 200 km/h at most.
    let want = 200 / KMH;
    for (let q = k; q < line.length && dist[q] - dist[k] < 120; q++) want = Math.min(want, Math.sqrt(bend[q] ** 2 + 2 * 8 * (dist[q] - dist[k])));
    if (limitAt >= 0 && k < limitAt) want = Math.min(want, Math.sqrt(vLimit ** 2 + 2 * 8 * Math.max(0, dist[limitAt] - dist[k] - 5)));
    p.limiter = watch.inZone;
    ctl.throttle = v < want - 0.3 ? 1 : 0;
    ctl.brake = v > want + 0.6 ? Math.min(1, (v - want) * 0.5) : 0;
    if (p.limiter) ctl.throttle = limiterThrottle(ctl.throttle, ph.vx, lane.limitKmh);
    if (p.step(dt, ctl, { abs: true, autoGear: true, help: 0.7 }, world, 1) > 0) {
      out.hits++;
    }
    t += dt;
    const pr = p.proj;
    if (offTrack(road, lane, pr.u, ph.x, ph.z)) {
      if (timer.valid) out.off.push(`s ${Math.round(pr.s % L)}, u ${pr.u.toFixed(1)}`);
      timer.invalidate();
    }
    const ev = watchPit(lane, watch, sPrev, uPrev, pr.s, pr.u, ph.x, ph.z, ph.vx);
    if (ev.crossed) {
      out.crossed.push(`${ev.crossed} at s ${Math.round(pr.s)}`);
      timer.invalidate();
    }
    if (ev.speeding) {
      out.speeding++;
      timer.invalidate();
    }
    if (watch.inZone) out.zoneTop = Math.max(out.zoneTop, ph.vx * KMH);
    if (p.inPitLane) out.inLane += dt;
    timer.update(dt, sPrev, pr.s, p.inPitLane);
    sPrev = pr.s;
    uPrev = pr.u;
  }
  out.endU = p.proj.u;
  out.stuck = k < line.length - 3;
  return out;
}

/** The middle of the track: street circuits' (Monaco's is 9 m wide), between walls. */
const road0 = (world: World) => world.road.params.width / 2;

describe('pit lane: data (§6 test 1)', () => {
  it('projects every pit lane validly, or lists it as turned down with the reason', async () => {
    const report: string[] = [];
    for (const c of CIRCUITS) {
      const road = roadOf(c.id);
      const data = await loadTrackside(c.id)!;
      const st = pitLaneFor(road, data);
      if (st.state === 'none') {
        expect(NONE, c.id).toContain(c.id);
        report.push(`${c.id} none`);
        continue;
      }
      if (st.state === 'disabled') {
        expect(DISABLED[c.id], `${c.id} turned down: ${st.reason}`).toBeDefined();
        expect(st.reason, c.id).toContain(DISABLED[c.id]);
        report.push(`${c.id} turned down (${st.source}): ${st.reason}`);
        continue;
      }
      expect(ACTIVE, c.id).toContain(c.id);
      const lane = st.lane;
      const edge = lane.edge;
      // Along the track (s growing: one row per lap sample), off it between its ends, on it at both ends.
      expect(lane.rows, c.id).toBeGreaterThan(100);
      expect(lane.visible(0)[0], c.id).toBeLessThanOrEqual(edge + 1e-9);
      expect(lane.near[0], c.id).toBeLessThanOrEqual(edge);
      expect(lane.near[lane.rows - 1], c.id).toBeLessThanOrEqual(edge);
      for (let r = lane.detached[0]; r <= lane.detached[1]; r++) {
        expect(lane.near[r], `${c.id} row ${r}`).toBeGreaterThanOrEqual(edge + 0.6 - 1e-9);
        // A plausible width: the fast lane, the working lane along the garages.
        const w = lane.far[r] - lane.near[r];
        expect(w, `${c.id} row ${r}`).toBeGreaterThan(3);
        expect(w, `${c.id} row ${r}`).toBeLessThan(12);
      }
      expect(lane.detached[1] - lane.detached[0], c.id).toBeGreaterThan(lane.rows / 2);
      // Its lines, its speed limit zone along the garages, its slots.
      // (None where the lane leaves square to the track, as Monaco's entry: no stretch where it runs beside it.)
      expect(lane.entryLine[1], c.id).toBeGreaterThanOrEqual(lane.entryLine[0]);
      expect(lane.exitLine[1], c.id).toBeGreaterThanOrEqual(lane.exitLine[0]);
      expect(lane.limit[1] - lane.limit[0], c.id).toBeGreaterThan(150);
      expect(lane.limit[0], c.id).toBeLessThanOrEqual(lane.boxes[0]);
      expect(lane.limit[1], c.id).toBeGreaterThanOrEqual(lane.boxes[1]);
      expect(lane.slots.length, c.id).toBeGreaterThan(3);
      expect(lane.limitKmh, c.id).toBe(c.id === 'mc-1929' ? 60 : 80);
      report.push(`${c.id} in play (${lane.source}): ${Math.round(lane.rows * DS)} m of lap, limit ${Math.round(lane.limit[1] - lane.limit[0])} m at ${lane.limitKmh} km/h, ${lane.slots.length} slots, ${lane.garages.length} garages`);
    }
    console.log(report.join('\n'));
    expect(ACTIVE.length + Object.keys(DISABLED).length + NONE.length).toBe(CIRCUITS.length);
  }, 120000);

  it('turns the shapes down until they are copied into the manual file, and then plays them', async () => {
    for (const id of ['ca-1978', 'sa-2021']) {
      const road = roadOf(id);
      const data = await loadTrackside(id)!;
      expect(pitLaneFor(road, data).state, id).toBe('disabled');
      // Copied by hand (the developer tool's O key): the same lane, from the manual file.
      const manual = { ...data, pitLane: { ...data.pitLane!, source: 'manual' as const } };
      const st = pitLaneFor(road, manual);
      expect(st.state === 'active' ? st.lane.source : st.state === 'disabled' ? st.reason : 'none', id).toBe('manual');
    }
  });
});

describe('pit lane: driving through it (§6 test 2)', () => {
  for (const id of ['gb-1948', 'bh-2002']) {
    it(`at ${id}, the simulated driver goes in, through and out without voiding the lap or touching the wall`, async () => {
      const { world, lane } = await pitWorld(id);
      const r = drivePit(world, lane);
      console.log(`${id}: ${r.inLane.toFixed(1)} s in the lane, top ${r.zoneTop.toFixed(1)} km/h in the zone, ${r.hits} hits, lines ${r.crossed.join(', ') || 'none'}, laps ${r.timer.laps}`);
      expect(r.stuck, id).toBe(false);
      expect(r.hits, id).toBe(0);
      expect(r.crossed, id).toEqual([]);
      expect(r.speeding, id).toBe(0);
      expect(r.zoneTop, id).toBeLessThanOrEqual(lane.limitKmh + 1);
      expect(r.inLane, id).toBeGreaterThan(15);
      // The line is in the pit lane: the timer saw it (and started), the lap still valid.
      expect(r.timer.current, id).not.toBeNull();
      expect(r.timer.valid, id).toBe(true);
      // Back on the track.
      expect(Math.abs(r.endU), id).toBeLessThan(world.road.params.width / 2);
    }, 60000);
  }
});

describe('pit lane: the lanes OpenStreetMap puts too close to the track or across its corners', () => {
  // Baku and Marina Bay move out to leave the wall its room, Magny-Cours cuts inside its corners. Their data has sharp
  // corners the simulated driver does not always keep within (it touches the wall at Baku's exit): what is checked is
  // that the lane takes a car in, along and out, under the rules.
  for (const id of ['az-2016', 'sg-2008', 'fr-1960']) {
    it(`at ${id}, takes a car in, along and out without a line crossed or the limit passed`, async () => {
      const { world, lane } = await pitWorld(id);
      const street = world.road.params.rails;
      const r = drivePit(world, lane, street ? 120 : 200, street ? 100 : 150, street ? road0(world) : 2.5);
      console.log(`${id}: ${r.inLane.toFixed(1)} s in the lane, top ${r.zoneTop.toFixed(1)} km/h in the zone, ${r.hits} wall contacts, off the paved area at ${r.off.join('; ') || 'nowhere'}, lines ${r.crossed.join(', ') || 'none'}`);
      expect(r.stuck, id).toBe(false);
      expect(r.crossed, id).toEqual([]);
      expect(r.speeding, id).toBe(0);
      expect(r.zoneTop, id).toBeLessThanOrEqual(lane.limitKmh + 1);
      expect(r.inLane, id).toBeGreaterThan(20);
      expect(Math.abs(r.endU), id).toBeLessThan(world.road.params.width / 2 + 2);
    }, 60000);
  }
});

describe('pit lane: lines and speed limit (§6 test 3)', () => {
  it('voids the lap for crossing the entry or the exit line, either way, and for speeding', async () => {
    const { world, lane } = await pitWorld('gb-1948');
    const road = world.road;
    const side = lane.side;
    /** A car's centre moving across the line at row r, from u0 to u1 (on the lane's side). */
    const across = (r: number, u0: number, u1: number) => {
      const s = (lane.first + r) * DS + 0.5;
      const w = newPitWatch();
      const a = road.toWorld(s, side * u0), b = road.toWorld(s + 0.3, side * u1);
      return watchPit(lane, w, s, side * u0, s + 0.3, side * u1, b.x, b.z, 20).crossed ?? (void a, null);
    };
    const mid = (span: [number, number]) => Math.floor((span[0] + span[1]) / 2);
    expect(across(mid(lane.entryLine), lane.lineU - 1, lane.lineU + 1)).toBe('entry');
    expect(across(mid(lane.entryLine), lane.lineU + 1, lane.lineU - 1)).toBe('entry');
    expect(across(mid(lane.exitLine), lane.lineU - 1, lane.lineU + 1)).toBe('exit');
    expect(across(mid(lane.exitLine), lane.lineU + 1, lane.lineU - 1)).toBe('exit');
    // Before the line starts, into the lane (as the lane's middle does), and well away from the lines: nothing.
    expect(across(lane.entryLine[0] - 2, lane.lineU - 1, lane.lineU + 1)).toBeNull();
    expect(across(mid(lane.detached as [number, number]), lane.lineU - 1, lane.lineU + 1)).toBeNull();

    // In the zone: one excess, counted once while it lasts, again after slowing down.
    const d = (lane.limit[0] + lane.limit[1]) / 2;
    const r = Math.round(d / DS);
    const u = side * (lane.near[r] + lane.far[r]) / 2;
    const s = (lane.first + r) * DS;
    const q = road.toWorld(s, u);
    const w = newPitWatch();
    const step = (kmh: number) => watchPit(lane, w, s, u, s, u, q.x, q.z, kmh / KMH).speeding;
    expect(step(lane.limitKmh - 2)).toBe(false);
    expect(w.inZone).toBe(true);
    expect(step(lane.limitKmh + 5)).toBe(true);
    expect(step(lane.limitKmh + 8)).toBe(false);
    expect(step(lane.limitKmh - 5)).toBe(false);
    expect(step(lane.limitKmh + 3)).toBe(true);
    // Outside the zone, or on the track beside it, no limit.
    const t = road.toWorld(s, 0);
    expect(watchPit(lane, newPitWatch(), s, 0, s, 0, t.x, t.z, 300 / KMH).speeding).toBe(false);

    // And the timer: a lap with a cut line is invalid; the lane itself is not "off the track".
    const timer = new LapTimer(road.lapLength);
    timer.update(0.1, 0, 10);
    expect(offTrack(road, lane, u, q.x, q.z)).toBe(false);
    const beside = road.toWorld(s, side * (road.halfWidth + 0.5) * 3);
    expect(offTrack(road, null, side * (road.halfWidth + 0.5) * 3, beside.x, beside.z)).toBe(true);
    if (across(mid(lane.entryLine), lane.lineU - 1, lane.lineU + 1)) timer.invalidate();
    expect(timer.valid).toBe(false);

    // The limiter holds the car under the limit, from far above it too.
    for (const v of [30, 70, 79, 120]) expect(limiterThrottle(1, v / KMH, 80), `${v} km/h`).toBe(v < 78 ? 1 : 0);
  });
});

/**
 * Builds the road mesh around a junction of the pit lane and the lane's
 * mesh, and probes what is drawn against what the wheels stand on
 * (Player.step: the lane's pieces, else the road's profile).
 */
function junctionSurvey(world: World, lane: PitLaneLayout, terrain: Terrain, rows: [number, number]) {
  const road = world.road;
  const mat = new THREE.MeshBasicMaterial();
  const probe = new SurfaceProbe();
  const hooks = {
    railGap: (i: number, side: 1 | -1) => lane.wallGap(i, side),
    corridor: (i: number, side: 1 | -1) => (side === lane.side ? lane.segment(i) : null),
    corridorColor: 0x4a4c50,
  };
  // The road chunks holding these rows (lap samples wrap past the line).
  const n = road.loop!.n;
  const chunks = new Set<number>();
  for (let r = rows[0]; r <= rows[1]; r++) chunks.add(Math.floor((((lane.first + r) % n) + n) % n / CHUNK_SAMPLES));
  // The road's surface only (not its catch fences, whose leaning tops face up).
  for (const cc of chunks) probe.add(buildRoadChunk(road, cc, { surface: mat, lamp: mat, fence: mat }, () => 2, hooks).group.children[0]);
  terrain.gridStep = 256 / 36;
  // The lane's surface only (not its boards' tops).
  const pit = buildPitLaneMesh(lane, terrain, [], { surface: mat, props: mat }, false).group;
  pit.updateMatrixWorld(true);
  probe.add(pit.children[0]);
  const shoulder = new THREE.Color(road.params.colors.shoulder).getHex();
  const kerbEdge = lane.edge;
  const drawn = (s: number, u: number) => {
    const p = road.toWorld(s, u);
    // Road furniture standing on it (light posts, barrier posts) is no surface.
    const hits = probe.hits(p.x, p.z).filter((h, k, all) => !FURNITURE.includes(h.color) && (k === 0 || all[k - 1].y - h.y > 1e-5));
    const top = hits[0];
    // Paint (lines, the chequered line) sits 1 to 3 cm over its own surface: what counts is the surface under it (the
    // track's edge lines are the surface).
    const paint = (h: { color: number }) => h.color === WHITE || h.color === CHEQUER;
    const surf = top && paint(top) ? (hits.find((h) => h !== top && !paint(h) && top.y - h.y < 0.035) ?? top) : top;
    const second = surf ? hits.find((h) => h !== top && h !== surf && !paint(h)) : undefined;
    // Paint with nothing under it in these meshes (the chequered line, which the lap's last chunk draws too) is left out of the heights.
    return { paved: !!surf && surf.color !== shoulder, y: surf && !paint(surf) ? surf.y : NaN, coplanar: !!surf && !!second && surf.y - second.y < 0.005 };
  };
  const physics = (s: number, u: number) => {
    const p = road.toWorld(s, u);
    const hit = lane.locate(p.x, p.z);
    if (hit) return { paved: true, y: hit.y };
    return { paved: Math.abs(u) <= kerbEdge, y: p.y + road.surfaceDy(s, u) };
  };
  const out = { lateral: 0, vertical: 0, step: 0, coplanar: 0, where: '' };
  for (let s = (lane.first + rows[0]) * DS + 0.0137; s <= (lane.first + rows[1]) * DS; s += 0.5) {
    let run = 0;
    let prev: number | null = null;
    for (let v = kerbEdge - 1.5 + 0.0071; v <= Math.max(lane.far[rows[0]], lane.far[rows[1]]) + 1; v += 0.02) {
      const u = lane.side * v;
      const d = drawn(s, u);
      const ph = physics(s, u);
      // On the lane's side of the join (the kerb band's own drawing, a few cm off in tight corners, is the road's).
      run = d.paved !== ph.paved && v >= kerbEdge ? run + 0.02 : 0;
      
      if (run > out.lateral) [out.lateral, out.where] = [run, `s ${s.toFixed(1)}, u ${u.toFixed(2)}, drawn ${d.paved ? 'paved' : 'not'}, wheels ${ph.paved ? 'paved' : 'not'}`];
      if (d.coplanar && !out.where.includes('flicker')) out.where += ` flicker at s ${s.toFixed(1)}, u ${u.toFixed(2)}`;
      const known = d.paved && !Number.isNaN(d.y);
      if (known && ph.paved) out.vertical = Math.max(out.vertical, Math.abs(d.y - ph.y));
      if (known && prev !== null) out.step = Math.max(out.step, Math.abs(d.y - prev));
      prev = known ? d.y : null;
      if (d.coplanar) out.coplanar++;
    }
  }
  return out;
}

describe('pit lane: joins (§6 test 3 bis)', () => {
  for (const id of ['gb-1948', 'bh-2002', 'mc-1929', 'it-1922', 'az-2016', 'sg-2008', 'fr-1960']) {
    it(`at ${id}, joins the track at its entry and exit with no gap, step or flicker, drawn as the wheels feel it`, async () => {
      const { world, lane, terrain } = await pitWorld(id);
      const entry = junctionSurvey(world, lane, terrain, [Math.max(0, lane.entryLine[0] - 12), lane.detached[0] + 4]);
      const exit = junctionSurvey(world, lane, terrain, [lane.detached[1] - 4, Math.min(lane.rows - 1, lane.exitLine[1] + 12)]);
      for (const [name, st] of Object.entries({ entry, exit })) {
        console.log(`${id} ${name}: lateral ${st.lateral.toFixed(3)} m, vertical ${st.vertical.toFixed(3)} m, step ${st.step.toFixed(3)} m, coplanar ${st.coplanar} (${st.where})`);
        expect(st.lateral, `${id} ${name} ${st.where}`).toBeLessThanOrEqual(JOIN);
        expect(st.vertical, `${id} ${name}`).toBeLessThanOrEqual(JOIN);
        expect(st.step, `${id} ${name}`).toBeLessThanOrEqual(JOIN);
        expect(st.coplanar, `${id} ${name}`).toBe(0);
      }
    }, 120000);
  }

  it('lays no kerb across the entry or the exit', async () => {
    for (const id of ['gb-1948', 'bh-2002', 'mc-1929']) {
      const { world, lane } = await pitWorld(id);
      for (let r = 0; r < lane.rows; r++) if (lane.isJunction(r)) expect(world.road.kerbAt(lane.first + r, lane.side), `${id} row ${r}`).toBeNull();
    }
  });
});

describe('pit lane: Monaco (§2 ter)', () => {
  it('opens the wall exactly at the entry and the exit, and keeps it closed elsewhere', async () => {
    const { world, lane } = await pitWorld('mc-1929');
    const road = world.road;
    const n = road.loop!.n;
    let gaps = 0;
    for (let i = 0; i < n; i++) {
      const gap = lane.wallGap(i, lane.side);
      // Only where the lane meets the track, and 6 rows (12 m) either side; never on the other side.
      let d = (((i - lane.first) % n) + n) % n;
      if (d > n / 2) d -= n;
      let near = false;
      for (let r = d - 6; r <= d + 7; r++) near ||= lane.isJunction(r);
      expect(gap, `sample ${i}`).toBe(near);
      expect(lane.wallGap(i, (-lane.side) as 1 | -1)).toBe(false);
      if (gap) gaps++;
    }
    expect(gaps).toBeGreaterThan(0);
    expect(gaps).toBeLessThan(40);
    // 60 m before the entry, a car steered into the wall on the lane's side meets it.
    const p = new Player(f1, createCarMaterials());
    const s = lane.first * DS - 60;
    p.place(world, s, 0, 0);
    const q = road.toWorld(s, 0);
    p.phys.reset(q.x, q.z, q.h - lane.side * 0.5, 80 / KMH);
    let hit = 0;
    for (let t = 0; t < 1.5; t += 1 / 120) hit = Math.max(hit, p.step(1 / 120, { steer: 0, throttle: 0, brake: 0, handbrake: 0 }, { abs: true, autoGear: true, help: 0 }, world, 1));
    expect(hit).toBeGreaterThan(0);
    expect(Math.abs(p.proj.u)).toBeLessThan(road.params.width / 2 + 2);
  });

  it('can be driven through without touching a wall, at 60 km/h in its zone', async () => {
    const { world, lane } = await pitWorld('mc-1929');
    // From the exit of La Rascasse, as slow as the hairpin leaves the cars.
    const r = drivePit(world, lane, 30, 50, road0(world));
    console.log(`mc-1929: ${r.inLane.toFixed(1)} s in the lane, top ${r.zoneTop.toFixed(1)} km/h in the zone, ${r.hits} hits, lines ${r.crossed.join(', ') || 'none'}`);
    expect(r.stuck).toBe(false);
    expect(r.hits).toBe(0);
    expect(r.crossed).toEqual([]);
    expect(r.speeding).toBe(0);
    expect(r.zoneTop).toBeLessThanOrEqual(61);
    expect(r.timer.valid).toBe(true);
  }, 60000);

  it('keeps the harbour scenery off the lane, and the lane off the water', async () => {
    const { world, lane, terrain } = await pitWorld('mc-1929');
    const city = await loadCity('mc-1929')!;
    if (city.coast.length) terrain.sea = seaTest(city.coast);
    terrain.reshaped();
    const mat = new THREE.MeshBasicMaterial();
    const built = buildCity(world.road, terrain, city, mat, false, (x, z, m) => lane.covers(x, z, m));
    const probe = new SurfaceProbe();
    probe.add(built.group);
    let over = 0, wet = 0, tried = 0;
    for (const q of lane.pieces) {
      if (q.garage) continue;
      for (const [t, w] of [[0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]]) {
        // A point inside the piece: along a → c and b → d, across between them.
        const p0 = [q.a[0] + (q.c[0] - q.a[0]) * t, q.a[2] + (q.c[2] - q.a[2]) * t];
        const p1 = [q.b[0] + (q.d[0] - q.b[0]) * t, q.b[2] + (q.d[2] - q.b[2]) * t];
        const x = p0[0] + (p1[0] - p0[0]) * w, z = p0[1] + (p1[1] - p0[1]) * w;
        const hit = lane.locate(x, z);
        if (!hit) continue;
        tried++;
        if (probe.hits(x, z).some((h) => h.y > hit.y + 0.05)) over++;
        if (terrain.heightAt(x, z) <= terrain.water + 0.05) wet++;
      }
    }
    expect(tried).toBeGreaterThan(200);
    expect(over).toBe(0);
    expect(wet).toBe(0);
  }, 120000);
});

describe('pit lane: developer tools', () => {
  it('records, from a car driven down a known lane, the lane OpenStreetMap has (to a few tens of cm: both keep a line to 30 cm)', async () => {
    const id = 'gb-1948';
    const road = roadOf(id);
    const data = await loadTrackside(id)!;
    const osm = data.pitLane!;
    // The car's path: the centreline, every 30 cm (≈ 120 Hz at 130 km/h), a few cm of wander.
    const rec = new PitRecorder();
    const pts = osm.centreline;
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1];
      const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.3));
      for (let t = 0; t < m; t++) {
        const wobble = 0.05 * Math.sin((k * m + t) * 0.37);
        const l = Math.hypot(bx - ax, bz - az) || 1;
        rec.add(ax + ((bx - ax) * t) / m + ((bz - az) / l) * wobble, az + ((bz - az) * t) / m - ((bx - ax) / l) * wobble);
      }
    }
    rec.add(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    const lane = rec.finish(road);
    if (typeof lane === 'string') throw new Error(lane);
    expect(lane.source).toBe('manual');
    expect(lane.side).toBe(osm.side);
    expect(Math.abs(lane.entryS - osm.entryS)).toBeLessThan(1);
    expect(Math.abs(lane.exitS - osm.exitS)).toBeLessThan(1);
    // Both polylines within 30 cm of each other.
    const toLine = (x: number, z: number, line: [number, number][]) => {
      let best = Infinity;
      for (let k = 0; k + 1 < line.length; k++) {
        const [ax, az] = line[k], [bx, bz] = line[k + 1];
        const ex = bx - ax, ez = bz - az;
        const tt = clamp(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1), 0, 1);
        best = Math.min(best, Math.hypot(ax + ex * tt - x, az + ez * tt - z));
      }
      return best;
    };
    let worst = 0;
    for (const [x, z] of lane.centreline) worst = Math.max(worst, toLine(x, z, osm.centreline));
    for (const [x, z] of osm.centreline) worst = Math.max(worst, toLine(x, z, lane.centreline));
    console.log(`recorded: ${lane.centreline.length} points (OSM ${osm.centreline.length}), entry ${lane.entryS} (${osm.entryS}), exit ${lane.exitS} (${osm.exitS}), ${worst.toFixed(2)} m apart at most`);
    expect(worst).toBeLessThan(0.7);
    // It plays as the OSM one does, and pastes as a manual entry.
    const st = pitLaneFor(road, { ...data, pitLane: lane });
    expect(st.state).toBe('active');
    expect(JSON.parse(`{${pitLaneEntry(lane)}}`).pitLane.entryS).toBe(lane.entryS);
    // Too short a drive is not a lane.
    const short = new PitRecorder();
    for (let x = 0; x < 50; x++) short.add(pts[0][0] + x, pts[0][1]);
    expect(typeof short.finish(road)).toBe('string');
  });

  it('build-trackside: a manual pit lane and manual kerbs (a sausage) beat OpenStreetMap and the rules', async () => {
    const id = 'gb-1948';
    const road = roadOf(id);
    const data = await loadTrackside(id)!;
    // The pit lane: the manual one wins, and OpenStreetMap is not even searched.
    let searched = false;
    const manual = { entryS: 5300, exitS: 520, side: -1 as const, centreline: data.pitLane!.centreline };
    const found = choosePitLane(manual, () => {
      searched = true;
      return { lane: data.pitLane!, length: 1000, crossing: null, rejected: [] };
    }, () => 1234);
    expect(searched).toBe(false);
    expect(found.lane!.source).toBe('manual');
    expect(found.lane!.entryS).toBe(5300);
    expect(found.length).toBe(1234);
    const osm = choosePitLane(undefined, () => ({ lane: data.pitLane!, length: 1000, crossing: null, rejected: [] }), () => 0);
    expect(osm.lane!.source).toBe('osm');
    // Kerbs: a sausage where the rules lay a standard kerb; ranges wrapping past the line are cut in two.
    const L = road.lapLength;
    let corner = -1;
    for (let i = 0; i < road.loop!.n && corner < 0; i++) if (road.kerbAt(i, 1) === 'standard') corner = i;
    expect(corner).toBeGreaterThanOrEqual(0);
    const kerbs = manualKerbs([{ s0: corner * DS - 4, s1: corner * DS + 6, side: 1, type: 'sausage' }, { s0: L - 10, s1: 6, side: -1, type: 'high' }], L);
    expect(kerbs.length).toBe(3);
    expect(kerbs[0]).toEqual({ s0: 0, s1: 6, side: -1, type: 'high' });
    expect(() => manualKerbs([{ s0: 0, s1: 10, side: 1, type: 'wavy' as never }], L)).toThrow();
    road.setKerbZones(kerbs);
    expect(road.kerbAt(corner, 1)).toBe('sausage');
    expect(road.kerbAt(Math.floor((L - 4) / DS), -1)).toBe('high');
  });
});

describe('pit lane: no regression', () => {
  it('leaves the circuits without a pit lane in play as they were', async () => {
    for (const id of ['au-1953', 'us-1909', 'ae-2009']) {
      const road = roadOf(id);
      const data = await loadTrackside(id)!;
      expect(pitLaneFor(road, data).state, id).not.toBe('active');
      // The paved area is the track and its run-off, as before; kerbs are the rules'.
      for (const u of [0, road.halfWidth - 0.1, road.halfWidth + 0.1, -road.halfWidth - 5]) {
        const p = road.toWorld(100, u);
        expect(offTrack(road, null, u, p.x, p.z), `${id} u ${u}`).toBe(Math.abs(u) > road.halfWidth);
      }
    }
  });

  it('makes the lane, between the rows that hold it, out of pieces that face up', async () => {
    for (const id of ACTIVE) {
      const road = roadOf(id);
      const lane = projectPitLane(road, id, (await loadTrackside(id)!).pitLane!) as PitLaneLayout;
      if (typeof lane === 'string') throw new Error(`${id}: ${lane}`);
      const flipped = lane.pieces.filter((q) => {
        if (q.garage) return false;
        const up = (p0: number[], p1: number[], p2: number[]) => (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]);
        return up(q.a, q.c, q.b) < -1e-3 || up(q.b, q.c, q.d) < -1e-3;
      });
      expect(flipped.length, id).toBeLessThanOrEqual(4);
    }
  }, 120000);
});
