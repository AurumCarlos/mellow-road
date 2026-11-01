import { clamp, KMH, lerp, smoothstep, wrapAngle } from '../core/math';
import { KERB_WIDTH } from './kerbs';
import { DS, SHOULDER_DY, type RoadPath, type RoadProjection } from './road';
import { rowPoint } from './roadMesh';
import { CorridorJoin } from './sideCorridor';
import type { Barrier, Footprint, PitLane, PitLaneSource, Side, SurfaceZone, TracksideData } from './tracksideData';

/**
 * The pit lane as the game drives it: a side corridor of the track
 * (sideCorridor.ts) described in the lap's coordinates, projected once from
 * the trackside data's centreline (OpenStreetMap or manual). Physics, timing
 * and the rules keep locating everything on the track: the lane's band at
 * each lap sample, the pit wall, the white lines at its entry and exit, the
 * speed-limited zone and the stopping slots along the garages.
 *
 * The lane is one row per lap sample (every 2 m) and linear in between, the
 * very rows the road and pit lane meshes are built on, so the wheels feel
 * exactly the band that is drawn. Where it meets the track it is clipped to
 * the kerbs' outer edge (CorridorJoin) and flush with the shoulder it
 * replaces, 2 cm under the kerb band like every shoulder.
 *
 * Nothing is invented: a lane that does not project cleanly (goes backwards
 * along the track, runs on it, crosses under it, never reaches it, lies over
 * another part of the lap) is turned down with the reason, and the circuit
 * plays as if it had none. Pure simulation: no three, no DOM, nothing random.
 */

/**
 * OpenStreetMap lanes that project but do not drive: kept out until one is
 * recorded by hand (developer mode, P), which takes their place.
 */
const HELD: Record<string, string> = {
  // Its exit turns back round the inside of La Source: a car following it leaves the lane there (tests/pitLane.test.ts).
  'be-1925': 'its exit round the inside of La Source does not hold a car yet (record it by hand)',
  // Its entry cuts inside the corner so sharply that the lane overlaps itself there (it would flicker, 8 cm off the wheels).
  'fr-1969': 'its entry overlaps itself inside the corner (record it by hand)',
};

/** Pit lane speed limit (km/h), as at most Grands Prix. */
export const PIT_LIMIT_KMH = 80;
/** Circuits where the limit is lower, each with its source. */
const LIMIT_KMH: Record<string, number> = {
  // Monaco Grand Prix, FIA event notes: 60 km/h in its narrow pit lane (docs/specs/voie-des-stands.md §2 ter).
  'mc-1929': 60,
};

/** Speed limit in a circuit's pit lane (km/h). */
export function pitLimitKmh(id: string): number {
  return LIMIT_KMH[id] ?? PIT_LIMIT_KMH;
}

/** Widths across the lane (m): the fast lane on the data's centreline, then the working lane along the garages. */
interface LaneSize {
  fast: number;
  work: number;
}
const SIZE: LaneSize = { fast: 6, work: 5 };
const SIZE_BY_ID: Record<string, LaneSize> = {
  // Monaco's pit lane squeezes along the quay (§2 ter of docs/specs/voie-des-stands.md).
  'mc-1929': { fast: 5, work: 3.5 },
};

/** The lane is clear of the track (the pit wall stands between) once its near edge is this far past the kerbs, or the street wall (m). */
const WALL_ROOM = 0.6;
/** The pit wall's line lies this far inside the lane's near edge (m): its 0.5 m body stops 10 cm short of the lane. */
const WALL_INSET = 0.35;
/** Width of the white entry and exit lines (m), painted from the kerbs' outer edge outwards. */
export const LINE_WIDTH = 0.3;
/** A line starts where the lane's centre is this far past it (m): the whole fast lane is across, and a car following the lane too. */
const LINE_CLEAR = SIZE.fast / 2;
/** The pit wall starts and ends this many rows inside the walled part (10 m). */
const WALL_SHORT = 5;
/** Street circuits: rows the road's wall opens before and after the lane's mouth. */
const WALL_TAPER = 6;
/** Along the walled part, the data's centreline may come this close to the kerbs' edge, or over it (m): the lane then gives way. */
const BRIDGE_TOL = 1;
/** Along the track, the lane may go back this much (m) where it leaves at an angle (round a hairpin, Spa's La Source, it is turned down). */
const BACK_TOL = 15;
/** Beside the track, a lane moves out by this much at most (m) to leave the pit wall its room. */
const SHIFT = 5;
/** The lane eases back onto the data at this rate towards its junctions (m per m along the track, ≈ 27°). */
const FAN = 0.5;
/** The lane's centre stays within this distance of the track (m). */
const MAX_OFFSET = 150;
/**
 * Inside a corner, lap coordinates hold the lane up to this share of the
 * corner's radius from the centreline (they fold over at 1, the road mesh
 * clamps its rows at 0.85); beyond, it follows its own centreline.
 */
const FOLD = 0.8;
/** Where a row's centre and the data's centreline drift further apart than this (m), lap coordinates do not hold the lane either. */
const ADRIFT = 0.3;
/** A ribbon along the data's centreline eases from the rows' lap coordinates onto it over this distance at each end (m). */
const EASE = 15;
/**
 * A piece may fold over by this much (m², twice its area) where the lane
 * turns sharply off the track (Monaco's entry, Barcelona's exit): a sliver
 * the eye does not catch, and the wheels feel it all the same.
 */
const FLIP = 1;
/** Over the shoulder, a lane narrowed inside a corner keeps this width at least (m). */
const SQUEEZED = 3.5;
/** A lane going from clear of one side of the track to clear of the other within this distance along it passes under it (m). */
const UNDER = 60;
/** Ends of the lane where its centre may still lie on the track (rows). */
const END_ROWS = 12;
/** The garages line the longest stretch where the lane's centre keeps within this band (m)… */
const PARALLEL_TOL = 3;
/** …which must be this long at least (m). */
const MIN_BOXES = 80;
/** The speed limit starts this far before the garages and ends this far after them, within the walled part (m). */
const LIMIT_MARGIN = 60;
/** The working lane narrows to nothing over this distance beyond the garages (m). */
const WORK_RAMP = 20;
/** Length of a garage and of its stopping slot along the lane (m). */
export const SLOT = 14;
/** Depth of the garages behind the working lane (m). */
export const GARAGE_DEPTH = 12;
/** The ground around the lane lies this far under its surface (m): out of sight under it, a small step at its edges. */
const BED = 0.08;
/** Speeding counts above the limit plus this (km/h). */
const SPEED_TOL = 1;

/** A range of distances along the lane from its first row (m), d0 ≤ d1. */
export type Span = [number, number];

/** A place to stop along the garages: arc length of the lap (wrapped) and signed offset, in the working lane. */
export interface PitSlot {
  s: number;
  u: number;
}

/**
 * A piece of the lane's surface exactly as drawn: the corners GeomBuilder.quad
 * takes (row r: a, b; row r + 1: c, d; world metres), split into triangles
 * (a, c, b) and (b, c, d). The road mesh draws the pieces over its shoulder
 * (`road`), the pit lane mesh the others; garages' footprints come along for
 * the ground under them (`garage`), never driven on.
 */
export interface LanePiece {
  r: number;
  a: number[];
  b: number[];
  c: number[];
  d: number[];
  road: boolean;
  garage: boolean;
  /** Its inner edge lies clear of the road mesh (beyond the shoulder's edge): it needs a skirt there. */
  free: boolean;
}

/** Where a point lies on the lane: the drawn height, and the row of the piece. */
export interface LaneHit {
  y: number;
  r: number;
}

/** Size of the lookup grid's cells (m). */
const CELL = 16;
const cellKey = (gx: number, gz: number): number => gx * 73856093 + gz;

/** Height of triangle (a, b, c) over (x, z), or null outside it (a hair of tolerance on its edges). */
function triHeight(x: number, z: number, a: number[], b: number[], c: number[]): number | null {
  const det = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
  if (Math.abs(det) < 1e-12) return null;
  const wa = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / det;
  const wb = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / det;
  const wc = 1 - wa - wb;
  if (wa < -1e-7 || wb < -1e-7 || wc < -1e-7) return null;
  return wa * a[1] + wb * b[1] + wc * c[1];
}

/** Distance in x–z from (x, z) to the segment p → q. */
function segDist(x: number, z: number, p: number[], q: number[]): number {
  const ex = q[0] - p[0], ez = q[2] - p[2];
  const l2 = ex * ex + ez * ez;
  const t = l2 > 1e-12 ? clamp(((x - p[0]) * ex + (z - p[2]) * ez) / l2, 0, 1) : 0;
  return Math.hypot(p[0] + ex * t - x, p[2] + ez * t - z);
}

/** What a circuit's pit lane is in game: active, turned down (with why), or absent from the data. */
export type PitStatus = { state: 'active'; lane: PitLaneLayout } | { state: 'disabled'; reason: string; source: PitLaneSource } | { state: 'none' };

const EPS = 1e-6;

export class PitLaneLayout {
  readonly join: CorridorJoin;
  /** Height of the lane above the track's banked plane: flush with the shoulder. */
  readonly surfaceDy: number;
  /** Lap sample of row 0; row r is sample first + r (wrapped). */
  readonly first: number;
  readonly rows: number;
  /** Street circuits: the road's own wall is the pit wall (it opens where the lane joins). */
  readonly street: boolean;
  /** Distance of the kerbs' outer edge from the centreline: where the lane joins the track. */
  readonly edge: number;
  /** Line of the street wall (m from the centreline), as the physics meets it. */
  readonly wallLine: number;
  readonly limitKmh: number;
  readonly size: LaneSize;
  /** Per row, on the lane's side (u × side): its centre (the fast lane's), and its band, not clipped to the track. */
  readonly centre: Float64Array;
  readonly near: Float64Array;
  readonly far: Float64Array;
  /** Rows of the walled part, off the track. */
  readonly detached: [number, number];
  /** Rows the white lines run along, at the kerbs' outer edge (inclusive). */
  readonly entryLine: [number, number];
  readonly exitLine: [number, number];
  /** Where the lines are crossed: the middle of the paint (m from the centreline, on the lane's side). */
  readonly lineU: number;
  readonly limit: Span;
  readonly boxes: Span;
  readonly slots: PitSlot[];
  /** Rows where lap coordinates do not hold (inside a tight corner, past FOLD): the lane runs straight across them. */
  readonly folds: Uint8Array;
  /** The lane's surface as drawn, and the garages' footprints. */
  readonly pieces: LanePiece[] = [];
  /** The garages, behind their slots. */
  readonly garages: Footprint[];
  private L: number;
  private grid = new Map<number, number[]>();
  /** Narrowest the lane gets where it follows its own centreline (m), Infinity where it never does. */
  narrowest = Infinity;
  /**
   * The data's centreline (world), every metre, with the lap distance from
   * row 0 it projects to (growing): the lane follows it where lap
   * coordinates do not hold.
   */
  private path: { d: number[]; x: number[]; z: number[] };

  constructor(
    readonly road: RoadPath,
    readonly id: string,
    readonly side: Side,
    readonly source: PitLaneSource,
    plan: { first: number; centre: Float64Array; detached: [number, number]; boxes: Span; size: LaneSize; path: { d: number[]; x: number[]; z: number[] } },
  ) {
    const p = road.params;
    this.L = road.lapLength;
    this.first = plan.first;
    this.centre = plan.centre;
    this.rows = plan.centre.length;
    this.size = plan.size;
    this.street = p.rails;
    this.edge = p.width / 2 + (p.kerbs ? KERB_WIDTH : 0);
    this.wallLine = p.width / 2 + (side > 0 ? (p.shoulderLeft ?? p.shoulder) : p.shoulder) - 0.45;
    this.join = new CorridorJoin(side, this.edge, SHOULDER_DY);
    this.surfaceDy = this.join.surfaceY({ u0: 0, u1: 0, y: 0 });
    this.limitKmh = pitLimitKmh(id);
    this.detached = plan.detached;
    this.boxes = plan.boxes;
    const n = this.rows;
    this.near = new Float64Array(n);
    this.far = new Float64Array(n);
    const clearOf = (this.street ? this.wallLine : this.edge) + WALL_ROOM;
    for (let r = 0; r < n; r++) {
      const d = r * DS;
      const out = Math.max(0, this.boxes[0] - d, d - this.boxes[1]);
      const work = this.size.work * clamp(1 - out / WORK_RAMP, 0, 1);
      this.near[r] = this.centre[r] - this.size.fast / 2;
      // Along the walled part the wall always has its room, if need be on the lane's inner edge.
      if (this.isDetached(r)) this.near[r] = Math.max(this.near[r], clearOf);
      this.far[r] = this.centre[r] + this.size.fast / 2 + work;
    }
    this.lineU = this.edge + LINE_WIDTH / 2;
    const [dA, dB] = this.detached;
    let e0 = dA;
    while (e0 > 0 && this.centre[e0 - 1] >= this.lineU + LINE_CLEAR) e0--;
    let x1 = dB;
    while (x1 < n - 1 && this.centre[x1 + 1] >= this.lineU + LINE_CLEAR) x1++;
    this.entryLine = [e0, dA];
    this.exitLine = [dB, x1];
    this.path = plan.path;
    this.folds = this.findFolds();
    // The speed limit: from before the garages to after them, within the walled part, and not across a fold (it
    // ends before a pit exit that runs round the inside of the first corner).
    const limit: Span = [Math.max(dA * DS, this.boxes[0] - LIMIT_MARGIN), Math.min(dB * DS, this.boxes[1] + LIMIT_MARGIN)];
    for (let r = 0; r < n; r++) {
      if (!this.folds[r]) continue;
      if (r * DS < this.boxes[0]) limit[0] = Math.max(limit[0], (r + 2) * DS);
      else if (r * DS > this.boxes[1]) limit[1] = Math.min(limit[1], (r - 2) * DS);
    }
    this.limit = limit;
    const count = Math.max(1, Math.floor((this.boxes[1] - this.boxes[0]) / SLOT));
    const mid = (this.boxes[0] + this.boxes[1]) / 2;
    this.slots = [];
    for (let k = 0; k < count; k++) {
      const d = mid + (k - (count - 1) / 2) * SLOT;
      this.slots.push({ s: this.sAt(d), u: side * (this.centreAt(d) + this.size.fast / 2 + this.size.work / 2) });
    }
    this.garages = this.layGarages();
    this.layPieces();
  }

  /**
   * How sharply the track turns towards the lane at row r (1/m): its heading
   * between the samples either side, the larger, as the rows are drawn.
   */
  private inside(r: number): number {
    const i = this.first + r;
    const road = this.road;
    return this.side * Math.max(wrapAngle(road.h(i + 1) - road.h(i)), wrapAngle(road.h(i) - road.h(i - 1))) / DS;
  }

  /** The data's centreline at a distance d along the lane (its lap distance from row 0, the projection's). */
  private onPath(d: number): [number, number] {
    const path = this.path;
    let lo = 0, hi = path.d.length - 1;
    if (d <= path.d[0]) return [path.x[0], path.z[0]];
    if (d >= path.d[hi]) return [path.x[hi], path.z[hi]];
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (path.d[m] <= d) lo = m;
      else hi = m;
    }
    const t = (d - path.d[lo]) / (path.d[hi] - path.d[lo]);
    return [lerp(path.x[lo], path.x[hi], t), lerp(path.z[lo], path.z[hi], t)];
  }

  /** How far (m) row r's centre, through lap coordinates, lies from the data's centreline at the same distance. */
  private mismatch(r: number): number {
    const q = rowPoint(this.road, this.first + r, this.side * this.centre[r], 0);
    const [x, z] = this.onPath(r * DS);
    return Math.hypot(q[0] - x, q[2] - z);
  }

  /**
   * Rows where lap coordinates do not hold the lane: inside a corner, its
   * outer edge past FOLD of the radius, or its centreline out of step with
   * them (the lane cuts inside the corner while the lap's samples sweep
   * round it). Clear of the road mesh, the lane follows its own centreline
   * across them, between rows where both agree again; over the shoulder,
   * it narrows to what they hold.
   */
  private findFolds(): Uint8Array {
    const n = this.rows;
    const hw = this.road.halfWidth;
    const out = new Uint8Array(n);
    const clear = (r: number) => this.visible(r)[0] > hw + 0.5;
    // How far out lap coordinates hold the lane at each row, and that limit eased so it never changes by more than
    // 0.5 m per row (the lane's edge stays a line, not a saw).
    const cap = new Float64Array(n).fill(Infinity);
    for (let r = 0; r < n; r++) {
      const k = this.inside(r);
      if (k > 0) cap[r] = FOLD / k;
    }
    const eased = cap.map((_, r) => {
      let m = Infinity;
      for (let q = Math.max(0, r - 24); q <= Math.min(n - 1, r + 24); q++) m = Math.min(m, cap[q] + Math.abs(q - r) / 2);
      return m;
    });
    for (let r = 0; r < n; r++) {
      const folds = this.visible(r)[1] > cap[r];
      if (!clear(r)) {
        if (this.visible(r)[1] > eased[r]) this.far[r] = Math.max(this.near[r] + SQUEEZED, eased[r]);
      } else if (folds || this.mismatch(r) > ADRIFT) out[r] = 1;
    }
    // Out to rows that agree closely on both sides, two at least.
    for (let r = 0; r < n; r++) {
      if (!out[r] || (r > 0 && out[r - 1])) continue;
      let r1 = r;
      while (r1 + 1 < n && out[r1 + 1]) r1++;
      let a = r, b = r1;
      for (let k = 0; a > 0 && clear(a - 1) && (k < 2 || this.mismatch(a - 1) > ADRIFT / 2); k++) a--;
      for (let k = 0; b < n - 1 && clear(b + 1) && (k < 2 || this.mismatch(b + 1) > ADRIFT / 2); k++) b++;
      for (let q = a; q <= b; q++) out[q] = 1;
      r = b;
    }
    return out;
  }

  /**
   * How far the lane's inner and outer edges may lie from a centreline
   * (points [x, z, …] with arc lengths) at arc length `at`: FOLD of the
   * radius on the side the centreline bends towards, unlimited on the other.
   */
  private bendLimits(pts: number[][], arc: number[], at: number): [number, number] {
    const point = (a: number) => {
      let k = 1;
      while (k < arc.length - 1 && arc[k] < a) k++;
      const t = clamp((a - arc[k - 1]) / (arc[k] - arc[k - 1] || 1), 0, 1);
      return [lerp(pts[k - 1][0], pts[k][0], t), lerp(pts[k - 1][1], pts[k][1], t)];
    };
    const h = 2;
    const p0 = point(at - h), p1 = point(at), p2 = point(at + h);
    const turn = wrapAngle(Math.atan2(p2[0] - p1[0], p2[1] - p1[1]) - Math.atan2(p1[0] - p0[0], p1[1] - p0[1]));
    const len = (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1])) / 2;
    if (Math.abs(turn) < 1e-6 || len < 1e-6) return [Infinity, Infinity];
    const radius = (FOLD * len) / Math.abs(turn);
    // Heading h grows to the left (dh/ds > 0 turns left): the bend's inside is the left, +1.
    const towards = turn > 0 ? 1 : -1;
    return towards === this.side ? [Infinity, radius] : [radius, Infinity];
  }

  /**
   * The pieces of surface between rows: over the road's shoulder (the road
   * mesh draws it, RoadHooks.corridor: the band clipped to [kerbs, halfWidth])
   * and beyond it; across a fold, a ribbon along the data's centreline, every
   * 2 m of it, from the row before to the row after.
   */
  private layPieces(): void {
    const hw = this.road.halfWidth;
    const n = this.rows;
    const at = (r: number, v: number) => rowPoint(this.road, this.first + r, this.side * v, this.surfaceDy);
    const add = (r: number, a0: number[], b0: number[], a1: number[], b1: number[], road: boolean, free: boolean) => {
      // Signed u increasing across: GeomBuilder.quad faces up.
      const [a, b, c, d] = this.side > 0 ? [a0, b0, a1, b1] : [b0, a0, b1, a1];
      this.pieces.push({ r, a, b, c, d, road, garage: false, free });
    };
    const wide = (p: number, q: number, p1: number, q1: number) => q - p > EPS || q1 - p1 > EPS;
    for (let r = 0; r + 1 < n; r++) {
      const [a0, b0] = this.visible(r);
      const [a1, b1] = this.visible(r + 1);
      if (!wide(a0, b0, a1, b1)) continue;
      const c = (v: number) => clamp(v, this.edge, hw);
      // Over the shoulder, as the road mesh draws it (RoadHooks.corridor), folds or not; beyond it, the ribbon takes over across a fold.
      if (wide(c(a0), c(b0), c(a1), c(b1))) add(r, at(r, c(a0)), at(r, c(b0)), at(r + 1, c(a1)), at(r + 1, c(b1)), true, false);
      if (this.folds[r] || this.folds[r + 1]) continue;
      const o = (v: number) => Math.max(v, hw);
      if (wide(o(a0), o(b0), o(a1), o(b1))) add(r, at(r, o(a0)), at(r, o(b0)), at(r + 1, o(a1)), at(r + 1, o(b1)), false, a0 > hw + EPS && a1 > hw + EPS);
      // The inner edge crossing the shoulder's outer edge between the rows: the corner between the two pieces, beyond it.
      if (a0 < hw && a1 > hw) add(r, at(r, hw), at(r, hw), at(r + 1, hw), at(r + 1, a1), false, false);
      if (a0 > hw && a1 < hw) add(r, at(r, hw), at(r, a0), at(r + 1, hw), at(r + 1, hw), false, false);
    }
    for (let r = 0; r < n; r++) {
      if (!this.folds[r] || (r > 0 && this.folds[r - 1])) continue;
      let r1 = r;
      while (r1 + 1 < n && this.folds[r1 + 1]) r1++;
      const g0 = r - 1, g1 = r1 + 1;
      if (g0 < 0 || g1 >= n) continue;
      // The centreline from row g0's distance to row g1's, every 2 m of its own length.
      const pts: number[][] = [];
      const path = this.path;
      pts.push([...this.onPath(g0 * DS), g0 * DS]);
      for (let k = 0; k < path.d.length; k++) if (path.d[k] > g0 * DS && path.d[k] < g1 * DS) pts.push([path.x[k], path.z[k], path.d[k]]);
      pts.push([...this.onPath(g1 * DS), g1 * DS]);
      // Its corners rounded off (OpenStreetMap's are sharp): offset across a sharp one, the lane would fold.
      for (let pass = 0; pass < 30; pass++) {
        for (let k = pts.length - 2; k >= 1; k--) for (const c of [0, 1]) pts[k][c] = (pts[k - 1][c] + 2 * pts[k][c] + pts[k + 1][c]) / 4;
      }
      let len = 0;
      const arc = [0];
      for (let k = 1; k < pts.length; k++) arc.push((len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])));
      const steps = Math.max(1, Math.round(len / DS));
      const sections: { near: number[]; far: number[]; r: number }[] = [];
      // On a junction row the road mesh draws the lane up to the shoulder's edge: the ribbon starts there.
      const o = (v: number) => Math.max(v, hw);
      const [n0, f0] = [at(g0, o(this.visible(g0)[0])), at(g0, o(this.visible(g0)[1]))];
      const [n1, f1] = [at(g1, o(this.visible(g1)[0])), at(g1, o(this.visible(g1)[1]))];
      // Where the rows' lap coordinates put the lane at both ends, against its centreline: the ribbon eases from one
      // onto the other over EASE, in place and in direction, so it meets the rows exactly.
      const mid0 = [(n0[0] + f0[0]) / 2, (n0[2] + f0[2]) / 2], mid1 = [(n1[0] + f1[0]) / 2, (n1[2] + f1[2]) / 2];
      const off0 = [mid0[0] - pts[0][0], mid0[1] - pts[0][1]];
      const off1 = [mid1[0] - pts[pts.length - 1][0], mid1[1] - pts[pts.length - 1][1]];
      const across = (p: number[], q: number[]) => {
        const l = Math.hypot(q[0] - p[0], q[2] - p[2]) || 1;
        return [(q[0] - p[0]) / l, (q[2] - p[2]) / l];
      };
      const ac0 = across(n0, f0), ac1 = across(n1, f1);
      sections.push({ near: n0, far: f0, r: g0 });
      for (let j = 1; j < steps; j++) {
        const want = (len * j) / steps;
        let k = 1;
        while (k < arc.length - 1 && arc[k] < want) k++;
        const t = (want - arc[k - 1]) / (arc[k] - arc[k - 1] || 1);
        const d = lerp(pts[k - 1][2], pts[k][2], t);
        const ease = Math.min(EASE, len / 2);
        const e0 = 1 - smoothstep(0, ease, want), e1 = 1 - smoothstep(0, ease, len - want);
        const cx = lerp(pts[k - 1][0], pts[k][0], t) + off0[0] * e0 + off1[0] * e1;
        const cz = lerp(pts[k - 1][1], pts[k][1], t) + off0[1] * e0 + off1[1] * e1;
        // Across: away from the track, square to the centreline (left of it is (tz, −tx)), eased from the rows'.
        const tx = pts[k][0] - pts[k - 1][0], tz = pts[k][1] - pts[k - 1][1];
        const l = Math.hypot(tx, tz) || 1;
        let ox = (this.side * tz) / l, oz = (-this.side * tx) / l;
        ox = lerp(lerp(ox, ac0[0], e0), ac1[0], e1);
        oz = lerp(lerp(oz, ac0[1], e0), ac1[1], e1);
        const ol = Math.hypot(ox, oz) || 1;
        ox /= ol;
        oz /= ol;
        const q = clamp(Math.round(d / DS), g0, g1);
        const [a, b] = this.visible(q);
        const c = this.centre[q];
        // Inside a bend of the centreline, an edge stays short of its centre of curvature (the lane narrows there).
        const [inner, outer] = this.bendLimits(pts, arc, want);
        const y = lerp((n0[1] + f0[1]) / 2, (n1[1] + f1[1]) / 2, j / steps);
        const wi = Math.min(c - a, inner), wo = Math.min(b - c, outer);
        this.narrowest = Math.min(this.narrowest, wi + wo);
        sections.push({ near: [cx - ox * wi, y, cz - oz * wi], far: [cx + ox * wo, y, cz + oz * wo], r: q });
      }
      // Every section past the one before on both edges: where the band would turn back on itself (the lane square
      // to the track at Monaco's entry), the sections in the fold are left out.
      const ahead = (p0: { near: number[]; far: number[] }, p1: { near: number[]; far: number[] }) => {
        // The piece between them faces up, both its triangles with some area (GeomBuilder's corners and normals).
        const [a, b, c, d] = this.side > 0 ? [p0.near, p0.far, p1.near, p1.far] : [p0.far, p0.near, p1.far, p1.near];
        const up = (q0: number[], q1: number[], q2: number[]) => (q1[2] - q0[2]) * (q2[0] - q0[0]) - (q1[0] - q0[0]) * (q2[2] - q0[2]);
        return up(a, c, b) > 0.5 && up(b, c, d) > 0.5;
      };
      const kept = [sections[0]];
      for (let k = 1; k < sections.length; k++) if (ahead(kept[kept.length - 1], sections[k])) kept.push(sections[k]);
      const last = { near: n1, far: f1, r: g1 };
      while (kept.length > 1 && !ahead(kept[kept.length - 1], last)) kept.pop();
      kept.push(last);
      sections.length = 0;
      sections.push(...kept);
      for (let k = 0; k + 1 < sections.length; k++) {
        const p0 = sections[k], p1 = sections[k + 1];
        add(Math.min(p0.r, p1.r), p0.near, p0.far, p1.near, p1.far, false, true);
      }
      // Off a junction row, the road mesh's piece of the lane ends on the shoulder's edge at the next row: the
      // corner from there to the ribbon's first section.
      if (this.visible(g0)[0] < hw) add(g0, at(g0, hw), at(g0, hw), at(g0 + 1, hw), sections[1].near, false, false);
      if (this.visible(g1)[0] < hw) add(g1 - 1, at(g1 - 1, hw), sections[sections.length - 2].near, at(g1, hw), at(g1, hw), false, false);
      r = r1;
    }
    // The garages' footprints, at the lane's level: the ground under them is laid out with the lane's.
    for (const f of this.garages) {
      const y = this.road.nearest(f.pts[0], f.pts[1], 200, { s: 0, u: 0, y: 0, h: 0, i: 0 })!.y + this.surfaceDy;
      const q = (k: number) => [f.pts[k * 2], y, f.pts[k * 2 + 1]];
      this.pieces.push({ r: -1, a: q(0), b: q(1), c: q(3), d: q(2), road: false, garage: true, free: false });
    }
    for (let k = 0; k < this.pieces.length; k++) {
      const { a, b, c, d } = this.pieces[k];
      const xs = [a[0], b[0], c[0], d[0]], zs = [a[2], b[2], c[2], d[2]];
      for (let gx = Math.floor(Math.min(...xs) / CELL); gx <= Math.floor(Math.max(...xs) / CELL); gx++) {
        for (let gz = Math.floor(Math.min(...zs) / CELL); gz <= Math.floor(Math.max(...zs) / CELL); gz++) {
          const key = cellKey(gx, gz);
          let cell = this.grid.get(key);
          if (!cell) this.grid.set(key, (cell = []));
          cell.push(k);
        }
      }
    }
  }

  /** The lane's surface at the world point (x, z), as drawn (its height and row), or null off it. */
  locate(x: number, z: number): LaneHit | null {
    const cell = this.grid.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!cell) return null;
    for (const k of cell) {
      const q = this.pieces[k];
      if (q.garage) continue;
      const y = triHeight(x, z, q.a, q.c, q.b) ?? triHeight(x, z, q.b, q.c, q.d);
      if (y !== null) return { y, r: q.r };
    }
    return null;
  }

  /** Whether the world point (x, z) is on the lane's surface. */
  contains(x: number, z: number): boolean {
    return this.locate(x, z) !== null;
  }

  /**
   * Distance in x–z from (x, z) to the lane or its garages (0 on them), up to
   * `reach`, and the lane's height there; null beyond.
   */
  nearest(x: number, z: number, reach: number): { dist: number; y: number } | null {
    let best: { dist: number; y: number } | null = null;
    const seen = new Set<number>();
    for (let gx = Math.floor((x - reach) / CELL); gx <= Math.floor((x + reach) / CELL); gx++) {
      for (let gz = Math.floor((z - reach) / CELL); gz <= Math.floor((z + reach) / CELL); gz++) {
        for (const k of this.grid.get(cellKey(gx, gz)) ?? []) {
          if (seen.has(k)) continue;
          seen.add(k);
          const q = this.pieces[k];
          const inside = triHeight(x, z, q.a, q.c, q.b) ?? triHeight(x, z, q.b, q.c, q.d);
          const dist = inside !== null ? 0 : Math.min(segDist(x, z, q.a, q.b), segDist(x, z, q.b, q.d), segDist(x, z, q.d, q.c), segDist(x, z, q.c, q.a));
          if (dist <= reach && (!best || dist < best.dist)) best = { dist, y: inside ?? (q.a[1] + q.b[1] + q.c[1] + q.d[1]) / 4 };
        }
      }
    }
    return best;
  }

  /** How far from the centreline the lane and its garages reach at most (m). */
  get reach(): number {
    return Math.max(...this.far) + GARAGE_DEPTH;
  }

  /** The slot a car stops in when it is alone: the middle one. */
  get stopSlot(): PitSlot {
    return this.slots[Math.floor((this.slots.length - 1) / 2)];
  }

  private wrap(s: number): number {
    return ((s % this.L) + this.L) % this.L;
  }

  /** Arc length (wrapped) of the point `d` metres along the lane from row 0. */
  sAt(d: number): number {
    return this.wrap(this.first * DS + d);
  }

  /** Distance along the lane from row 0 of arc length s (any lap), or null outside the lane's rows. */
  along(s: number): number | null {
    const d = this.wrap(s - this.first * DS);
    return d <= (this.rows - 1) * DS + EPS ? Math.min(d, (this.rows - 1) * DS) : null;
  }

  /** Row of lap sample i (any lap), or −1. */
  rowOf(i: number): number {
    const n = this.road.loop!.n;
    const r = (((i - this.first) % n) + n) % n;
    return r < this.rows ? r : -1;
  }

  /** Lane centre at d (on the lane's side). */
  centreAt(d: number): number {
    return this.lerpRows(this.centre, d);
  }

  private lerpRows(a: Float64Array, d: number): number {
    const f = clamp(d / DS, 0, this.rows - 1);
    const r = Math.min(Math.floor(f), this.rows - 2);
    return lerp(a[r], a[r + 1], f - r);
  }

  /** The drivable band of row r beyond the kerbs (on the lane's side, near ≤ far; equal where nothing shows). */
  visible(r: number): [number, number] {
    // On the lane's side: CorridorJoin.clamp of the signed band, turned back.
    const [a, b] = this.join.clamp(this.side > 0 ? this.near[r] : -this.far[r], this.side > 0 ? this.far[r] : -this.near[r]);
    return this.side > 0 ? [a, b] : [-b, -a];
  }

  /** Whether row r is off the track, behind the pit wall. */
  isDetached(r: number): boolean {
    return r >= this.detached[0] && r <= this.detached[1];
  }

  /** Whether row r is where the lane meets the track: some of it shows and no wall stands between. */
  isJunction(r: number): boolean {
    if (r < 0 || r >= this.rows || this.isDetached(r)) return false;
    const [a, b] = this.visible(r);
    return b - a > EPS;
  }

  /** Whether the world point (x, z) is in the speed-limited zone of the lane. */
  limited(x: number, z: number): boolean {
    const hit = this.locate(x, z);
    return !!hit && hit.r * DS >= this.limit[0] && hit.r * DS < this.limit[1];
  }

  /** Line of the pit wall at row r (on the lane's side), or null where there is none (street circuits: the road's wall). */
  wallAt(r: number): number | null {
    return !this.street && this.isDetached(r) ? this.near[r] - WALL_INSET : null;
  }

  /** Lap samples whose kerb gives way to a flat strip, on the lane's side: wherever the lane meets the track, and a row either side. */
  kerbFreeSamples(): number[] {
    const n = this.road.loop!.n;
    const out: number[] = [];
    for (let r = 0; r < this.rows; r++) {
      if (this.isJunction(r) || this.isJunction(r - 1) || this.isJunction(r + 1)) out.push((this.first + r) % n);
    }
    return out;
  }

  /**
   * Street circuits: no wall on the lane's side over the 2 m segment from
   * sample i where the lane meets the track (decided per segment, as the
   * road mesh draws its wall).
   */
  wallGap(i: number, side: 1 | -1): boolean {
    if (!this.street || side !== this.side) return false;
    const n = this.road.loop!.n;
    let d = (((i - this.first) % n) + n) % n;
    if (d > n / 2) d -= n;
    // The wall gives way a few metres before the lane's mouth and after it (WALL_TAPER), so a car turning in clears its end.
    for (let r = d - WALL_TAPER; r <= d + 1 + WALL_TAPER; r++) if (this.isJunction(r)) return true;
    return false;
  }

  /** The 2 m segment from sample i: the lane's band at both ends (on its side, beyond the kerbs), when both are rows. */
  segment(i: number): [number, number, number, number] | null {
    const r = this.rowOf(i);
    if (r < 0 || r + 1 >= this.rows) return null;
    const [a0, b0] = this.visible(r);
    const [a1, b1] = this.visible(r + 1);
    if (b0 - a0 <= EPS && b1 - a1 <= EPS) return null;
    return [a0, b0, a1, b1];
  }

  /** Whether the world point (x, z) is within `margin` of the lane or its garages (nothing else may stand there). */
  covers(x: number, z: number, margin: number): boolean {
    return (this.nearest(x, z, margin)?.dist ?? Infinity) <= margin;
  }

  /** covers, at (s, u) of the lap. */
  coversAt(s: number, u: number, margin: number): boolean {
    const p = this.road.toWorld(s, u);
    return this.covers(p.x, p.z, margin);
  }

  /**
   * The pit wall as trackside barriers: one 2 m piece per segment of the
   * walled part (no wall on street circuits: the road's own stands there).
   */
  walls(): Barrier[] {
    const out: Barrier[] = [];
    const n = this.road.loop!.n;
    // It starts a little past where the lane comes off the track, and ends a little before it joins it again: a car
    // turning in or out across a steep mouth clears its end.
    for (let r = this.detached[0] + WALL_SHORT; r < this.detached[1] - WALL_SHORT; r++) {
      const a = this.wallAt(r), b = this.wallAt(r + 1);
      // Across a fold the lap's coordinates do not hold: the lane runs clear of the track there anyway.
      if (a === null || b === null || this.folds[r] || this.folds[r + 1]) continue;
      const s0 = ((this.first + r) % n) * DS;
      out.push({ s0, s1: s0 + DS, side: this.side, u: (a + b) / 2, kind: 'wall', source: 'rule' });
    }
    return out;
  }

  /**
   * Footprint of each garage (world metres, circuit frame), behind its slot:
   * what is drawn and what the cars hit. As deep as GARAGE_DEPTH, or as the
   * room left before another part of the track (Monaco's swimming pool
   * section); none where less than 3 m is left.
   */
  private layGarages(): Footprint[] {
    const out: Footprint[] = [];
    const pt = { x: 0, z: 0, y: 0, h: 0 };
    const half = SLOT / 2 - 0.25;
    for (const slot of this.slots) {
      const d = this.wrap(slot.s - this.first * DS);
      // The façade clears the lane over the garage's whole length.
      let face = 0;
      for (let x = d - half; x <= d + half + EPS; x += DS / 2) face = Math.max(face, this.lerpRows(this.far, x));
      const depth = this.room(d, half, face);
      if (depth < 3) continue;
      const pts: number[] = [];
      for (const [x, v] of [[d - half, face], [d + half, face], [d + half, face + depth], [d - half, face + depth]]) {
        this.road.toWorld(this.first * DS + x, this.side * v, pt);
        pts.push(pt.x, pt.z);
      }
      out.push({ pts, height: 6, source: 'rule' });
    }
    return out;
  }

  /** How deep a garage from `face` (on the lane's side) can be over [d − half, d + half] before it nears another part of the track. */
  private room(d: number, half: number, face: number): number {
    const pt = { x: 0, z: 0, y: 0, h: 0 };
    const tmp: number[] = [];
    const reach = this.edge + 2;
    const own = this.first + Math.round(d / DS);
    for (let depth = 1; depth <= GARAGE_DEPTH; depth++) {
      for (const x of [d - half, d, d + half]) {
        this.road.toWorld(this.first * DS + x, this.side * (face + depth), pt);
        for (const i of this.road.samplesInBox(pt.x - reach, pt.z - reach, pt.x + reach, pt.z + reach, tmp)) {
          if (this.road.separate(i, own) && Math.hypot(this.road.x(i) - pt.x, this.road.z(i) - pt.z) < reach) return depth - 1;
        }
      }
    }
    return GARAGE_DEPTH;
  }

  /**
   * Terrain around the lane and its garages: level with the lane, BED under
   * it, so it lies in flat ground rather than on a causeway (beside the
   * track the terrain sits 0.8 m under the road, the shoulder's edge hiding
   * the step). Brought down from above within a terrain cell's reach, so no
   * facet ever leans over the asphalt; filled up from below only just
   * beyond it, so a quay keeps its water.
   */
  shapeTerrain(p: RoadProjection, v: number): number {
    if (this.along(p.s) === null && !this.nearFold(p.s)) return v;
    const q = this.road.toWorld(p.s, p.u);
    const near = this.nearest(q.x, q.z, 36);
    if (!near) return v;
    const target = near.y - BED;
    const k = v > target ? smoothstep(16, 36, near.dist) : smoothstep(4, 14, near.dist);
    return lerp(target, v, k);
  }

  /** Whether s lies within 60 m of the lane's rows: a fold's straight piece can lie off its own rows. */
  private nearFold(s: number): boolean {
    const d = this.wrap(s - this.first * DS);
    return d > this.L - 60 || d < (this.rows - 1) * DS + 60;
  }

  /**
   * How far a terrain point is from paved ground, counting the lane as the
   * road's edge: trees and rocks keep the same distance from it as from the
   * track. Infinity away from the lane.
   */
  clearance(p: RoadProjection): number {
    if (this.along(p.s) === null && !this.nearFold(p.s)) return Infinity;
    const q = this.road.toWorld(p.s, p.u);
    const near = this.nearest(q.x, q.z, 30);
    return near ? this.road.halfWidth + near.dist : Infinity;
  }
}

/**
 * Projects a pit lane's centreline on the lap and lays the lane out, or
 * says why it cannot be used.
 */
export function projectPitLane(road: RoadPath, id: string, lane: PitLane): PitLaneLayout | string {
  const loop = road.loop!;
  const n = loop.n;
  const L = road.lapLength;
  const wrap = (s: number) => ((s % L) + L) % L;
  const fmt = (d: number) => `s ${Math.round(wrap(lane.entryS + d))}`;
  const span = wrap(lane.exitS - lane.entryS);
  const iE = Math.round(lane.entryS / DS);
  const spanN = Math.round(span / DS);
  const side = lane.side;

  // Every metre along the centreline: where it projects on the lap, between the entry and the exit.
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  const ds: number[] = [];
  const us: number[] = [];
  // The path the ribbon follows (PitLaneLayout.path): every point, even those going back along the lap (the lane
  // round the outside of a hairpin, Spa's La Source), at the furthest lap distance reached so far.
  const pd: number[] = [], px: number[] = [], pz: number[] = [];
  let hint = -1, top = -Infinity, back = 0, backAt = 0, offset = 0;
  const pts = lane.centreline;
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, az] = pts[k], [bx, bz] = pts[k + 1];
    const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
    for (let t = 0; t < m || (k + 2 === pts.length && t === m); t++) {
      const x = ax + ((bx - ax) * t) / m, z = az + ((bz - az) * t) / m;
      // Forwards from the last point (up to 160 m on: inside a hairpin, the leg after it), never back: past a hairpin,
      // the leg before it is never taken for the lane's.
      const lo = hint < 0 ? iE - 20 : Math.max(iE - 20, hint - 3);
      const hi = hint < 0 ? iE + spanN + 20 : Math.min(iE + spanN + 20, hint + 80);
      let best = lo, bestD = Infinity;
      for (let j = lo; j <= hi; j++) {
        const dd = (road.x(j) - x) ** 2 + (road.z(j) - z) ** 2;
        if (dd < bestD) [best, bestD] = [j, dd];
      }
      hint = best;
      road.refine(x, z, best, proj);
      const d = proj.s - lane.entryS;
      offset = Math.max(offset, Math.abs(proj.u));
      pd.push(Math.max(d, top));
      px.push(x);
      pz.push(z);
      if (d <= top) {
        if (top - d > back) [back, backAt] = [top - d, d];
        continue;
      }
      top = d;
      ds.push(d);
      us.push(proj.u);
    }
  }
  if (ds.length < 2) return 'its centreline is too short';
  if (back > BACK_TOL) return `it goes ${Math.round(back)} m back along the track at ${fmt(backAt)}`;
  if (offset > MAX_OFFSET) return `it runs ${Math.round(offset)} m from the track`;

  // One row per lap sample, from the first to the last the centreline covers.
  const a = Math.ceil((lane.entryS + ds[0]) / DS - EPS);
  const b = Math.floor((lane.entryS + ds[ds.length - 1]) / DS + EPS);
  const rows = b - a + 1;
  if (rows < 2 * END_ROWS + 10) return 'it is too short';
  const centre = new Float64Array(rows);
  let k = 0;
  for (let r = 0; r < rows; r++) {
    const d = (a + r) * DS - lane.entryS;
    while (k + 2 < ds.length && ds[k + 1] < d) k++;
    const t = clamp((d - ds[k]) / (ds[k + 1] - ds[k]), 0, 1);
    centre[r] = side * lerp(us[k], us[k + 1], t);
  }
  const rowD = (r: number) => (a + r) * DS - lane.entryS;

  const size = SIZE_BY_ID[id] ?? SIZE;

  // Never from one side of the track to the other, clear of it on both: it would pass under it (Yas Marina's exit
  // tunnel). Merging at a shallow angle, a lane's end may cross the centreline while it is on the track.
  const p = road.params;
  const edge = p.width / 2 + (p.kerbs ? KERB_WIDTH : 0);
  for (let r = END_ROWS, off = -Infinity; r < rows; r++) {
    if (centre[r] > edge) off = r;
    if (centre[r] < -edge && (r - off) * DS < UNDER) return `it crosses the track at ${fmt(rowD(r))} (passes under it)`;
  }

  const wallLine = p.width / 2 + (side > 0 ? (p.shoulderLeft ?? p.shoulder) : p.shoulder) - 0.45;
  const clearOf = (p.rails ? wallLine : edge) + WALL_ROOM;
  const near = (r: number) => centre[r] - size.fast / 2;

  // Beside the track, the lane leaves the pit wall its room: OpenStreetMap puts some lanes closer than that, even
  // over the kerbs (Baku's and Marina Bay's, a few metres off the game's centreline). From where it first runs
  // beside the track to where it last does, it moves out as far as needed (SHIFT at most), easing back onto the data
  // at FAN towards both junctions; its path moves with it, wherever lap coordinates hold.
  // (Beside the track: off its asphalt and running along it, not leaving it or joining it.)
  const slope = (r: number) => Math.abs(centre[Math.min(rows - 1, r + 3)] - centre[Math.max(0, r - 3)]) / (6 * DS);
  const beside = (r: number) => centre[r] >= edge - 1 && slope(r) < 0.15;
  let rA = 0, rB = rows - 1;
  while (rA < rows && !beside(rA)) rA++;
  while (rB > rA && !beside(rB)) rB--;
  const want = clearOf + size.fast / 2;
  const shifted = new Float64Array(rows);
  for (let r = 0; r < rows; r++) {
    const out = Math.max(0, rA - r, r - rB) * DS * FAN;
    const c = Math.max(centre[r], Math.min(want, centre[r] + SHIFT) - out);
    shifted[r] = c - centre[r];
    centre[r] = c;
  }
  for (let k = 0; k < pd.length; k++) {
    const f = (lane.entryS + pd[k]) / DS - a;
    if (f < 0 || f > rows - 1) continue;
    const r = Math.min(Math.floor(f), rows - 2);
    const move = lerp(shifted[r], shifted[r + 1], f - r);
    if (move < 1e-6) continue;
    // Square to the track there, as the rows are drawn (inside a tight corner the data's line stays).
    const c = lerp(centre[r], centre[r + 1], f - r);
    if (road.curvature(lane.entryS + pd[k]) * side * (c + size.fast / 2 + size.work) > FOLD) continue;
    const h = road.sample(lane.entryS + pd[k]).h;
    px[k] += Math.cos(h) * side * move;
    pz[k] -= Math.sin(h) * side * move;
  }

  // The walled part: one stretch. Where the lane comes closer than the wall needs, even a little over the kerbs
  // (OpenStreetMap is good to a metre or two), the stretch goes on and the lane gives the wall its room.
  const runs: [number, number][] = [];
  for (let r = 0; r < rows; r++) {
    if (near(r) < clearOf) continue;
    const last = runs[runs.length - 1];
    let bridge = !!last;
    for (let q = last ? last[1] + 1 : r; q < r && bridge; q++) bridge = near(q) >= edge - BRIDGE_TOL;
    if (last && bridge) last[1] = r;
    else runs.push([r, r]);
  }
  if (!runs.length) return 'it never leaves the track';
  if (runs.length > 1) {
    const gap = runs.slice(1).reduce((g, run, j) => (run[0] - runs[j][1] > g[1] - g[0] ? [runs[j][1], run[0]] : g), [0, 0]);
    return `it runs on the track from ${fmt(rowD(gap[0]))} to ${fmt(rowD(gap[1]))}`;
  }
  const detached = runs[0];
  // Most of the lane behind its wall: else it hugs the track (Marina Bay's data, within the street wall's line).
  if ((detached[1] - detached[0]) * 2 < rows) {
    let a0 = 0, a1 = -1;
    for (let r = 0, from = -1; r < rows; r++) {
      const close = r < detached[0] || r > detached[1] ? centre[r] > edge : false;
      if (close && from < 0) from = r;
      if ((!close || r === rows - 1) && from >= 0) {
        if (r - from > a1 - a0) [a0, a1] = [from, r];
        from = -1;
      }
    }
    return `it runs too close to the track for a pit wall from ${fmt(rowD(a0))} to ${fmt(rowD(a1))}`;
  }
  // Both ends on the track: the lane leaves it and comes back.
  if (near(0) > edge) return `its entry stops ${(near(0) - edge).toFixed(0)} m short of the track`;
  if (near(rows - 1) > edge) return `its exit stops ${(near(rows - 1) - edge).toFixed(0)} m short of the track`;

  // The garages: the stretch given by the data, else the longest one where the lane runs parallel to the track.
  let boxes: Span;
  if (lane.boxS) {
    const d0 = wrap(lane.boxS[0] - a * DS), d1 = wrap(lane.boxS[1] - a * DS);
    boxes = [Math.max(d0, detached[0] * DS), Math.min(d1, detached[1] * DS)];
  } else {
    let best: [number, number] = [0, -1];
    for (let i = detached[0]; i <= detached[1]; i++) {
      let lo = centre[i], hi = centre[i];
      let j = i;
      while (j + 1 <= detached[1] && Math.max(hi, centre[j + 1]) - Math.min(lo, centre[j + 1]) <= PARALLEL_TOL) {
        j++;
        lo = Math.min(lo, centre[j]);
        hi = Math.max(hi, centre[j]);
      }
      if (j - i > best[1] - best[0]) best = [i, j];
    }
    boxes = [best[0] * DS, best[1] * DS];
  }
  if (boxes[1] - boxes[0] < MIN_BOXES) return `it has no straight stretch for the garages (${Math.max(0, Math.round(boxes[1] - boxes[0]))} m)`;

  const layout = new PitLaneLayout(road, id, side, lane.source, { first: ((a % n) + n) % n, centre, detached, boxes, size, path: { d: pd.map((d) => d - rowD(0)), x: px, z: pz } });

  // Where it cuts straight inside a corner: clear of the road mesh, away from its ends and from the garages.
  const folds = layout.folds;
  const hw = road.halfWidth;
  for (let r = 0; r < rows; r++) {
    if (!folds[r]) continue;
    if (r === 0 || r === rows - 1) return `it cuts inside a corner at its end, at ${fmt(rowD(r))}`;
    if (layout.visible(r)[0] < hw) return `it cuts inside a corner next to the track at ${fmt(rowD(r))}`;
    const d = r * DS;
    if (d >= layout.boxes[0] && d <= layout.boxes[1]) return `it cuts inside a corner along its garages at ${fmt(rowD(r))}`;
  }
  // Wide enough for a car all along, where it follows its own centreline round a bend.
  if (layout.narrowest < SQUEEZED - 0.5) return `it turns too sharply for its width (${layout.narrowest.toFixed(1)} m left)`;
  // Every piece faces up: lap coordinates hold all along (or the lane cuts straight across).
  for (const q of layout.pieces) {
    if (q.garage) continue;
    // ((p1 − p0) × (p2 − p0)).y, GeomBuilder's face normal for (a, c, b) and (b, c, d).
    const up = (p0: number[], p1: number[], p2: number[]) => (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]);
    if (up(q.a, q.c, q.b) < -FLIP || up(q.b, q.c, q.d) < -FLIP) return `it folds over inside a corner at ${fmt(rowD(q.r))}`;
  }

  // Clear of every other part of the lap (the garages make do with the room left: PitLaneLayout.garages), and
  // across a corner it cuts, of that part too.
  const tmp: number[] = [];
  const reach = edge + 1;
  const clearOfTrack = (x: number, z: number, own: number, any: boolean) => {
    for (const i of road.samplesInBox(x - reach, z - reach, x + reach, z + reach, tmp)) {
      if ((any || road.separate(i, own)) && Math.hypot(road.x(i) - x, road.z(i) - z) < reach) return false;
    }
    return true;
  };
  for (const q of layout.pieces) {
    if (q.garage || q.r < detached[0] || q.r > detached[1]) continue;
    const own = a + q.r;
    const fold = folds[q.r] || folds[q.r + 1];
    for (const c of [q.a, q.b, q.c, q.d]) {
      if (!clearOfTrack(c[0], c[2], own, !!fold)) return `it runs over ${fold ? 'the corner it cuts' : 'another part of the track'} at ${fmt(rowD(q.r))}`;
    }
  }
  return layout;
}

/**
 * The pit lane a circuit plays with. Only a lane from OpenStreetMap's names
 * or tags, or written by hand, is used; one recognised by its shape alone
 * waits until it is checked by eye and copied into the manual file.
 */
export function pitLaneFor(road: RoadPath, data: TracksideData): PitStatus {
  const lane = data.pitLane;
  if (!lane) return { state: 'none' };
  const held = HELD[data.id];
  if (held && lane.source !== 'manual') return { state: 'disabled', source: lane.source, reason: held };
  if (lane.source === 'osm-shape') return { state: 'disabled', source: lane.source, reason: 'found by its shape only, not checked yet (copy it into the manual file to use it)' };
  const out = projectPitLane(road, data.id, lane);
  return typeof out === 'string' ? { state: 'disabled', source: lane.source, reason: out } : { state: 'active', lane: out };
}

/**
 * The trackside data around an active pit lane: zones cut where the lane
 * runs (painted ground never lies over it), the data's barriers between the
 * track and the back of the garages replaced by the pit wall, grandstands
 * over the lane dropped. What the physics and the renderer both use.
 */
export function withPitLane(data: TracksideData, lane: PitLaneLayout): TracksideData {
  const L = data.length;
  const n = Math.round(L / DS);
  /** Cut [a, b] (on the lane's side) over the row segment starting at lap sample m, or null. */
  const cut = (m: number, margin: number, garages: boolean): [number, number] | null => {
    const r = lane.rowOf(m);
    if (r < 0) return null;
    const rs = [r, Math.min(r + 1, lane.rows - 1)];
    let lo = Infinity, hi = -Infinity;
    for (const q of rs) {
      const [a, b] = lane.visible(q);
      if (b - a <= EPS) continue;
      const d = q * DS;
      lo = Math.min(lo, a);
      hi = Math.max(hi, b + (garages && d >= lane.boxes[0] && d <= lane.boxes[1] ? GARAGE_DEPTH + 1 : 0));
    }
    return lo < hi ? [lo - margin, hi + margin] : null;
  };

  const zones: SurfaceZone[] = [];
  for (const z of data.zones) {
    if (z.side !== lane.side) {
      zones.push(z);
      continue;
    }
    // Row by row, then merged back.
    let open: SurfaceZone[] = [];
    const flush = () => {
      zones.push(...open);
      open = [];
    };
    for (let m = Math.floor(z.s0 / DS); m * DS < z.s1; m++) {
      const s0 = Math.max(z.s0, m * DS), s1 = Math.min(z.s1, (m + 1) * DS);
      const c = cut(m % n, 0, false);
      const pieces: [number, number][] = c ? [[z.u0, Math.min(z.u1, c[0])], [Math.max(z.u0, c[1]), z.u1]] : [[z.u0, z.u1]];
      const kept = pieces.filter(([u0, u1]) => u1 - u0 > 0.05);
      const next: SurfaceZone[] = [];
      for (const [u0, u1] of kept) {
        const prev = open.find((o) => o.s1 === s0 && o.u0 === u0 && o.u1 === u1);
        if (prev) {
          prev.s1 = s1;
          next.push(prev);
        } else next.push({ ...z, s0, s1, u0, u1 });
      }
      for (const o of open) if (!next.includes(o)) zones.push(o);
      open = next;
    }
    flush();
  }
  zones.sort((a, b) => a.s0 - b.s0 || a.side - b.side || a.u0 - b.u0);

  const barriers: Barrier[] = [];
  for (const b of data.barriers) {
    if (b.side !== lane.side) {
      barriers.push(b);
      continue;
    }
    let from: number | null = null;
    for (let m = Math.floor(b.s0 / DS); m * DS < b.s1; m++) {
      const s0 = Math.max(b.s0, m * DS);
      const c = cut(m % n, 1, true);
      const gone = !!c && b.u < c[1] && b.u > lane.edge - 1;
      if (gone && from !== null) {
        if (s0 > from) barriers.push({ ...b, s0: from, s1: s0 });
        from = null;
      } else if (!gone && from === null) from = s0;
    }
    if (from !== null && b.s1 > from) barriers.push({ ...b, s0: from });
  }
  barriers.push(...lane.walls());
  barriers.sort((a, b) => a.s0 - b.s0 || a.side - b.side || a.u - b.u);

  const stands = data.stands.filter((f) => {
    for (let k = 0; k < f.pts.length; k += 2) {
      const ax = f.pts[k], az = f.pts[k + 1], bx = f.pts[(k + 2) % f.pts.length], bz = f.pts[(k + 3) % f.pts.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
      for (let t = 0; t < steps; t++) if (lane.covers(ax + ((bx - ax) * t) / steps, az + ((bz - az) * t) / steps, 1)) return false;
    }
    return true;
  });

  return { ...data, zones, barriers, stands };
}

/** Whether a car's centre, `u` from the centreline at world (x, z), has left the paved area: past the run-off, and not in the pit lane. */
export function offTrack(road: RoadPath, lane: PitLaneLayout | null, u: number, x: number, z: number): boolean {
  return Math.abs(u) > road.halfWidth && !lane?.contains(x, z);
}

// ---------------------------------------------------------------------------
// The rules, per car (what a game server will decide).

/** What the rules remember of one car between steps: compact and serialisable. */
export interface PitWatch {
  /** Its centre on the lane's surface. */
  inLane: boolean;
  /** In the speed-limited zone. */
  inZone: boolean;
  /** Over the limit there (so that one excess counts once). */
  speeding: boolean;
}

export const newPitWatch = (): PitWatch => ({ inLane: false, inZone: false, speeding: false });

export interface PitEvents {
  /** A white line crossed this step, either way. */
  crossed: 'entry' | 'exit' | null;
  /** The car just went over the speed limit in the zone. */
  speeding: boolean;
}

/**
 * One step of a car's centre from (sPrev, uPrev) to (s, u), world (x, z), at
 * `speed` (m/s): the white lines crossed (from the track into the lane or
 * back, where they are painted) and speeding in the zone.
 */
export function watchPit(lane: PitLaneLayout, w: PitWatch, sPrev: number, uPrev: number, s: number, u: number, x: number, z: number, speed: number): PitEvents {
  let crossed: PitEvents['crossed'] = null;
  const a = (uPrev * lane.side - lane.lineU), b = (u * lane.side - lane.lineU);
  if (a > 0 !== b > 0) {
    for (const [name, [r0, r1]] of [['entry', lane.entryLine], ['exit', lane.exitLine]] as const) {
      if (r1 <= r0) continue;
      const on = (x: number) => {
        const d = lane.along(x);
        return d !== null && d >= r0 * DS && d <= r1 * DS;
      };
      if (on(sPrev) || on(s)) crossed = name;
    }
  }
  w.inLane = lane.contains(x, z);
  w.inZone = lane.limited(x, z);
  const over = w.inZone && speed * KMH > lane.limitKmh + SPEED_TOL;
  const speeding = over && !w.speeding;
  w.speeding = over;
  return { crossed, speeding };
}

/**
 * The pit limiter: throttle cut back as the car nears the limit, so it
 * holds just under it (the car coasts down when it is faster).
 */
export function limiterThrottle(throttle: number, speed: number, limitKmh: number): number {
  const target = limitKmh / KMH - 0.4;
  return Math.min(throttle, clamp((target - speed) * 0.5, 0, 1));
}
