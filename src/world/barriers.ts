import { DS, type RoadPath } from './road';
import type { Barrier, BarrierKind, Footprint, Side, TracksideData } from './tracksideData';

/**
 * What the cars hit beside a real circuit: the barriers and grandstands of
 * its trackside data, laid out in world space once per circuit. The renderer
 * draws exactly these bodies (barrierMesh.ts, standMesh.ts) and the physics
 * collides with them (Player), so a wall stops a car where it shows.
 *
 * Pure simulation (no three): a game server can use it as it is.
 */

/** Depth of each kind of barrier across its line (m): the body that is drawn and hit, centred on the line. */
export const BARRIER_DEPTH: Record<BarrierKind, number> = { wall: 0.5, guardRail: 0.3, tyres: 0.7, tecpro: 1, fence: 0.15 };

/** Consecutive pieces of one barrier join into a run when they are this close along the lap (m)... */
const JOIN_GAP = 3;
/** ...and this close across it (m): OpenStreetMap lines that leave the track at an angle come as steps of about 2 m. */
const JOIN_STEP = 3;
/** Pieces shorter than this (m) stand for one point of their run (the middle): a staircase of steps reads as one slanted line. */
const SHORT = 8;
/** A grandstand keeps this far (m) from the drivable surface (track and kerbs) of every part of the lap. */
const STAND_CLEARANCE = 1;
/** Barriers more than this above or below the car's own part of the track (m) are on another level (a bridge). */
const LEVEL = 5;
/** A body corner this far past a barrier's face (m) is not in it: the car is somewhere else. */
const REACH = 3;
/** Size of the lookup grid's cells (m). */
const CELL = 16;

/** One barrier as drawn: a line along the track, through these points. */
export interface BarrierRun {
  kind: BarrierKind;
  side: Side;
  /** Track coordinates of the points: arc length and distance from the centreline (≥ 0, on `side`). */
  s: number[];
  u: number[];
  /** World positions of the same points, [x0, z0, x1, z1, …]. */
  pts: number[];
}

/** A straight piece of a run, as the physics sees it. */
interface Segment {
  ax: number;
  az: number;
  /** Unit direction a → b, a unit normal to it, length. */
  dx: number;
  dz: number;
  nx: number;
  nz: number;
  len: number;
  /** Half the barrier's depth: its faces stand this far either side of the line. */
  half: number;
  /** Track elevation there. */
  y: number;
}

/** A grandstand as the physics sees it: its footprint, a solid block. */
interface Solid {
  /** [x0, z0, x1, z1, …], not closed. */
  pts: number[];
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  y: number;
}

/** A point a car's body can hit side-on: the ends of the runs, the corners of the stands. */
interface Tip {
  x: number;
  z: number;
  y: number;
}

export interface BarrierSet {
  /** The barriers, for drawing (none on street circuits: their walls come with the road). */
  runs: BarrierRun[];
  /** The grandstands kept (clear of every part of the track), for drawing. */
  stands: Footprint[];
  segments: Segment[];
  solids: Solid[];
  tips: Tip[];
  /** Cell key → indices into segments (≥ 0), solids (−1 − k) and tips (stored after the solids: −1 − solids.length − k). */
  grid: Map<number, number[]>;
}

/** The deepest contact of a car's body with the barriers: where, along which normal (from the car to the barrier), how deep. */
export interface BarrierContact {
  x: number;
  z: number;
  nx: number;
  nz: number;
  depth: number;
}

/** The car's body as a box: centre, half length and width, heading (forward = (sin h, cos h)). */
export interface BodyBox {
  x: number;
  z: number;
  heading: number;
  hl: number;
  hw: number;
}

const cellKey = (gx: number, gz: number): number => gx * 73856093 + gz;

/**
 * Lays out a circuit's barriers and grandstands in world space, plus other
 * solid `buildings` the cars hit but the stands' mesh does not draw (the
 * pit garages, drawn with the pit lane). Street
 * circuits keep the walls drawn and enforced along the road's own profile
 * (Player.rails): OpenStreetMap only knows a small part of them, so their
 * data barriers are left out and only their grandstands come from the data.
 */
export function buildBarrierSet(road: RoadPath, data: TracksideData, buildings: readonly Footprint[] = []): BarrierSet {
  const runs = data.style === 'street' ? [] : joinRuns(road, data.barriers);
  const stands = data.stands.filter((f) => standClear(road, f));
  const set: BarrierSet = { runs, stands, segments: [], solids: [], tips: [], grid: new Map() };
  const pt = { x: 0, z: 0, y: 0, h: 0 };

  const pending: { kind: 'seg' | 'tip'; k: number; minX: number; minZ: number; maxX: number; maxZ: number }[] = [];
  for (const run of runs) {
    const half = BARRIER_DEPTH[run.kind] / 2;
    const p = run.pts;
    const last = p.length / 2 - 1;
    for (let k = 0; k < last; k++) {
      const ax = p[k * 2], az = p[k * 2 + 1], bx = p[k * 2 + 2], bz = p[k * 2 + 3];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-3) continue;
      const dx = (bx - ax) / len, dz = (bz - az) / len;
      const y = road.sample((run.s[k] + run.s[k + 1]) / 2, pt).y;
      set.segments.push({ ax, az, dx, dz, nx: -dz, nz: dx, len, half, y });
      pending.push({ kind: 'seg', k: set.segments.length - 1, minX: Math.min(ax, bx) - half, minZ: Math.min(az, bz) - half, maxX: Math.max(ax, bx) + half, maxZ: Math.max(az, bz) + half });
    }
    // Both ends, across the whole depth: a car can run into a barrier end-on.
    for (const end of [0, last]) {
      const nb = end === 0 ? 1 : last - 1;
      const x = p[end * 2], z = p[end * 2 + 1];
      const len = Math.hypot(p[nb * 2] - x, p[nb * 2 + 1] - z) || 1;
      const nx = -(p[nb * 2 + 1] - z) / len, nz = (p[nb * 2] - x) / len;
      const y = road.sample(run.s[end], pt).y;
      for (const off of [-half, 0, half]) {
        set.tips.push({ x: x + nx * off, z: z + nz * off, y });
        const t = set.tips[set.tips.length - 1];
        pending.push({ kind: 'tip', k: set.tips.length - 1, minX: t.x, minZ: t.z, maxX: t.x, maxZ: t.z });
      }
    }
  }
  for (const f of [...stands, ...buildings]) {
    const pts = openRing(f.pts);
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, cx = 0, cz = 0;
    for (let k = 0; k < pts.length; k += 2) {
      minX = Math.min(minX, pts[k]);
      maxX = Math.max(maxX, pts[k]);
      minZ = Math.min(minZ, pts[k + 1]);
      maxZ = Math.max(maxZ, pts[k + 1]);
      cx += (pts[k] * 2) / pts.length;
      cz += (pts[k + 1] * 2) / pts.length;
    }
    const y = road.nearest(cx, cz, 400)?.y ?? 0;
    set.solids.push({ pts, minX, minZ, maxX, maxZ, y });
    pending.push({ kind: 'seg', k: -set.solids.length, minX, minZ, maxX, maxZ });
    for (let k = 0; k < pts.length; k += 2) {
      set.tips.push({ x: pts[k], z: pts[k + 1], y });
      pending.push({ kind: 'tip', k: set.tips.length - 1, minX: pts[k], minZ: pts[k + 1], maxX: pts[k], maxZ: pts[k + 1] });
    }
  }
  const nSolids = set.solids.length;
  for (const it of pending) {
    const id = it.kind === 'tip' ? -1 - nSolids - it.k : it.k;
    for (let gx = Math.floor(it.minX / CELL); gx <= Math.floor(it.maxX / CELL); gx++) {
      for (let gz = Math.floor(it.minZ / CELL); gz <= Math.floor(it.maxZ / CELL); gz++) {
        const key = cellKey(gx, gz);
        let cell = set.grid.get(key);
        if (!cell) set.grid.set(key, (cell = []));
        cell.push(id);
      }
    }
  }
  return set;
}

/**
 * Chains the barrier pieces of the data into runs: same kind, same side,
 * one starting where the other ends. Long pieces keep their distance from
 * the track over their whole length; short ones (OpenStreetMap lines
 * leaving the track at an angle, cut into steps) become one point each, so
 * the run slants smoothly. The points are then spread every 2 m along the
 * lap (or closer), so that the run follows the curves.
 */
function joinRuns(road: RoadPath, barriers: Barrier[]): BarrierRun[] {
  const chains: Barrier[][] = [];
  const open: Barrier[][] = [];
  for (const b of [...barriers].sort((a, c) => a.s0 - c.s0)) {
    let best: Barrier[] | null = null;
    for (const ch of open) {
      const last = ch[ch.length - 1];
      if (last.kind !== b.kind || last.side !== b.side) continue;
      const gap = b.s0 - last.s1;
      if (gap > JOIN_GAP || gap < -SHORT || Math.abs(b.u - last.u) > JOIN_STEP) continue;
      if (!best || Math.abs(b.u - last.u) < Math.abs(b.u - best[best.length - 1].u)) best = ch;
    }
    if (best) best.push(b);
    else {
      const ch = [b];
      chains.push(ch);
      open.push(ch);
    }
    // Chains that can no longer grow.
    for (let k = open.length - 1; k >= 0; k--) if (open[k][open[k].length - 1].s1 < b.s0 - JOIN_GAP) open.splice(k, 1);
  }

  const pt = { x: 0, z: 0, y: 0, h: 0 };
  return chains.map((ch) => {
    // Key points (s, u) of the chain.
    const ks: number[] = [];
    const ku: number[] = [];
    for (let k = 0; k < ch.length; k++) {
      const b = ch[k];
      const prev = ch[k - 1], next = ch[k + 1];
      // Overlapping pieces meet halfway through the overlap.
      const start = prev && prev.s1 > b.s0 ? (prev.s1 + b.s0) / 2 : b.s0;
      const end = next && next.s0 < b.s1 ? (next.s0 + b.s1) / 2 : b.s1;
      if (b.s1 - b.s0 >= SHORT || ch.length === 1) {
        ks.push(start, end);
        ku.push(b.u, b.u);
      } else {
        const at = [...(prev ? [] : [start]), (start + end) / 2, ...(next ? [] : [end])];
        for (const v of at) {
          ks.push(v);
          ku.push(b.u);
        }
      }
    }
    // Every 2 m at most along the lap.
    const s: number[] = [ks[0]];
    const u: number[] = [ku[0]];
    for (let k = 1; k < ks.length; k++) {
      const n = Math.max(1, Math.ceil(Math.abs(ks[k] - ks[k - 1]) / DS));
      for (let j = 1; j <= n; j++) {
        s.push(ks[k - 1] + ((ks[k] - ks[k - 1]) * j) / n);
        u.push(ku[k - 1] + ((ku[k] - ku[k - 1]) * j) / n);
      }
    }
    const pts: number[] = [];
    for (let k = 0; k < s.length; k++) {
      road.toWorld(s[k], ch[0].side * u[k], pt);
      pts.push(pt.x, pt.z);
    }
    return { kind: ch[0].kind, side: ch[0].side, s, u, pts };
  });
}

/** Footprint points without the closing duplicate. */
function openRing(pts: number[]): number[] {
  const n = pts.length;
  return n >= 4 && pts[0] === pts[n - 2] && pts[1] === pts[n - 1] ? pts.slice(0, n - 2) : pts;
}

/** Distance (m) from (x, z) to the nearest centreline sample of any part of the lap, up to `reach` (else Infinity). */
function trackDistance(road: RoadPath, x: number, z: number, reach: number, tmp: number[]): number {
  let best = Infinity;
  for (const i of road.samplesInBox(x - reach, z - reach, x + reach, z + reach, tmp)) best = Math.min(best, Math.hypot(road.x(i) - x, road.z(i) - z));
  return best;
}

/** Point in polygon ([x0, z0, x1, z1, …], not closed). */
function inside(pts: number[], x: number, z: number): boolean {
  let k = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], zi = pts[i + 1], xj = pts[j], zj = pts[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) k = !k;
  }
  return k;
}

/**
 * Whether a grandstand stays off the drivable surface (track and kerbs) of
 * every part of the lap, with a margin: its outline walked every metre, and
 * no centreline sample inside it.
 */
export function standClear(road: RoadPath, f: Footprint): boolean {
  const p = road.params;
  const edge = p.width / 2 + (p.kerbs ? 1.2 : 0) + STAND_CLEARANCE;
  const pts = openRing(f.pts);
  const tmp: number[] = [];
  for (let k = 0; k < pts.length; k += 2) {
    const ax = pts[k], az = pts[k + 1], bx = pts[(k + 2) % pts.length], bz = pts[(k + 3) % pts.length];
    const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
    for (let t = 0; t < m; t++) if (trackDistance(road, ax + ((bx - ax) * t) / m, az + ((bz - az) * t) / m, edge, tmp) < edge) return false;
  }
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let k = 0; k < pts.length; k += 2) {
    minX = Math.min(minX, pts[k]);
    maxX = Math.max(maxX, pts[k]);
    minZ = Math.min(minZ, pts[k + 1]);
    maxZ = Math.max(maxZ, pts[k + 1]);
  }
  for (const i of road.samplesInBox(minX, minZ, maxX, maxZ, tmp)) if (inside(pts, road.x(i), road.z(i))) return false;
  return true;
}

/** Signed distance from the centreline of the run's line at arc length s, or null where the run does not reach. */
export function runOffsetAt(run: BarrierRun, s: number): number | null {
  const { s: rs, u } = run;
  if (s < rs[0] || s > rs[rs.length - 1]) return null;
  let k = 1;
  while (k < rs.length - 1 && rs[k] < s) k++;
  const t = rs[k] > rs[k - 1] ? (s - rs[k - 1]) / (rs[k] - rs[k - 1]) : 1;
  return run.side * (u[k - 1] + (u[k] - u[k - 1]) * t);
}

const stamp: number[] = [];
let stampId = 0;
const candidates: number[] = [];

/**
 * Finds the deepest contact between a car's body and the barriers around it,
 * for the physics to resolve; false when there is none.
 *
 * - A body corner past the face of a barrier line. Which side of the line
 *   the car is on comes from where its centre was the step before, so even
 *   at 300 km/h (0.7 m per 120 Hz step) a corner can never go through a thin
 *   barrier unnoticed: walls hold from both sides.
 * - A body corner inside a grandstand's footprint: pushed out by its
 *   nearest edge.
 * - A barrier end or a stand's corner inside the body (hit side-on): pushed
 *   out along the body's shallowest axis.
 *
 * @param prevX, prevZ the car's centre at the previous step
 * @param y the elevation of the car's part of the track (barriers on another level are ignored)
 */
export function deepestContact(set: BarrierSet, body: BodyBox, cs: readonly number[], prevX: number, prevZ: number, y: number, out: BarrierContact): boolean {
  const r = body.hl + body.hw + 1;
  candidates.length = 0;
  stampId++;
  for (let gx = Math.floor((body.x - r) / CELL); gx <= Math.floor((body.x + r) / CELL); gx++) {
    for (let gz = Math.floor((body.z - r) / CELL); gz <= Math.floor((body.z + r) / CELL); gz++) {
      const cell = set.grid.get(cellKey(gx, gz));
      if (!cell) continue;
      for (const id of cell) {
        const slot = id + set.solids.length + set.tips.length;
        if (stamp[slot] === stampId) continue;
        stamp[slot] = stampId;
        candidates.push(id);
      }
    }
  }

  let best = 0;
  const hit = (x: number, z: number, nx: number, nz: number, depth: number) => {
    if (depth <= best) return;
    best = depth;
    out.x = x;
    out.z = z;
    out.nx = nx;
    out.nz = nz;
    out.depth = depth;
  };
  const fx = Math.sin(body.heading), fz = Math.cos(body.heading);
  const lx = Math.cos(body.heading), lz = -Math.sin(body.heading);
  const nSolids = set.solids.length;

  for (const id of candidates) {
    if (id >= 0) {
      const g = set.segments[id];
      if (Math.abs(g.y - y) > LEVEL) continue;
      const side = (prevX - g.ax) * g.nx + (prevZ - g.az) * g.nz >= 0 ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        const cx = cs[k * 2] - g.ax, cz = cs[k * 2 + 1] - g.az;
        const t = cx * g.dx + cz * g.dz;
        if (t < 0 || t > g.len) continue;
        const pen = g.half - side * (cx * g.nx + cz * g.nz);
        if (pen > 0 && pen < g.half + REACH) hit(cs[k * 2], cs[k * 2 + 1], -side * g.nx, -side * g.nz, pen);
      }
    } else if (id >= -nSolids) {
      const sd = set.solids[-1 - id];
      if (Math.abs(sd.y - y) > LEVEL) continue;
      for (let k = 0; k < 4; k++) {
        const x = cs[k * 2], z = cs[k * 2 + 1];
        if (x < sd.minX || x > sd.maxX || z < sd.minZ || z > sd.maxZ || !inside(sd.pts, x, z)) continue;
        // Out through the nearest edge.
        const p = sd.pts;
        let dMin = Infinity, nx = 0, nz = 0;
        for (let i = 0; i < p.length; i += 2) {
          const ax = p[i], az = p[i + 1], bx = p[(i + 2) % p.length], bz = p[(i + 3) % p.length];
          const ex = bx - ax, ez = bz - az;
          const l2 = ex * ex + ez * ez || 1;
          const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
          const qx = ax + ex * t - x, qz = az + ez * t - z;
          const d = Math.hypot(qx, qz);
          if (d < dMin && d > 1e-6) {
            dMin = d;
            nx = qx / d;
            nz = qz / d;
          }
        }
        // Out through that edge: the normal from the car to the stand points the other way.
        if (dMin < Infinity) hit(x, z, -nx, -nz, dMin);
      }
    } else {
      const tp = set.tips[-1 - nSolids - id];
      if (Math.abs(tp.y - y) > LEVEL) continue;
      const ox = tp.x - body.x, oz = tp.z - body.z;
      const a = ox * fx + oz * fz, b = ox * lx + oz * lz;
      const pa = body.hl - Math.abs(a), pb = body.hw - Math.abs(b);
      if (pa <= 0 || pb <= 0) continue;
      if (pa < pb) hit(tp.x, tp.z, Math.sign(a) * fx, Math.sign(a) * fz, pa);
      else hit(tp.x, tp.z, Math.sign(b) * lx, Math.sign(b) * lz, pb);
    }
  }
  return best > 0;
}
