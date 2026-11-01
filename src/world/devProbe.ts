import { KERB_WIDTH } from './kerbs';
import type { PitLaneLayout, PitStatus } from './pitLane';
import { DS, type RoadPath, type RoadProjection } from './road';
import { baseSurface, SURFACES, zoneAt, type PitLane, type Side, type Surface, type TracksideData } from './tracksideData';

/**
 * The developer tools' simulation side (docs/specs/bord-de-piste.md §6,
 * docs/specs/voie-des-stands.md §2 bis level 3): what lies under the car and
 * where that comes from, a manual zone line from two marks, a pit lane
 * recorded by driving it. Everything comes out as text ready to paste into
 * scripts/trackside/manual/<id>.json. Pure: no three, no DOM.
 */

/** What lies at a point of the lap and where it comes from. */
export interface GroundInfo {
  what: string;
  source: string;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Ground at (s, u) as Player.surface decides it, with its source (an OpenStreetMap zone, a rule, a manual correction…). */
export function groundAt(road: RoadPath, data: TracksideData | null, pit: PitLaneLayout | null, s: number, u: number): GroundInfo {
  const p = road.params;
  const a = Math.abs(u);
  const w2 = p.width / 2;
  const kerb = w2 + (p.kerbs ? KERB_WIDTH : 0);
  const q = road.toWorld(s, u);
  if (pit?.contains(q.x, q.z)) return { what: 'pit lane', source: pit.source };
  if (a <= w2) return { what: 'track', source: 'circuit' };
  if (a <= kerb) {
    const side: Side = u < 0 ? -1 : 1;
    const i = Math.floor(s / DS);
    const type = road.kerbAt(i, side);
    const L = road.lapLength;
    const w = ((s % L) + L) % L;
    const manual = data?.kerbs?.some((k) => k.side === side && w >= k.s0 && w < k.s1);
    const junction = !!pit && pit.side === side && (pit.isJunction(pit.rowOf(i)) || pit.isJunction(pit.rowOf(i) + 1) || pit.isJunction(pit.rowOf(i) - 1));
    return { what: type ? `kerb ${type}` : 'tarmac strip', source: junction ? 'pit lane junction' : manual ? 'manual' : 'rule' };
  }
  if (data) {
    const z = zoneAt(data, s, u);
    if (z) return { what: z.surface, source: z.source };
    const base = baseSurface(data);
    if (base) return { what: base, source: 'rule (circuit ground)' };
  }
  return { what: a <= road.halfWidth ? 'shoulder' : 'terrain', source: 'road profile' };
}

/** One corner of a zone being marked: where the car's centre was. */
export interface Mark {
  s: number;
  u: number;
}

/**
 * A manual zone spanning two marks, as a line of the manual file's "zones"
 * list (s0 > s1 wraps past the line, as the build script reads it). Its
 * surface is `under` when that is a trackside surface, else gravel: edit it
 * after pasting.
 */
export function zoneLine(road: RoadPath, a: Mark, b: Mark, under: string): string {
  const L = road.lapLength;
  const wrap = (s: number) => ((s % L) + L) % L;
  const side: Side = a.u + b.u < 0 ? -1 : 1;
  const edge = road.params.width / 2 + (road.params.kerbs ? KERB_WIDTH : 0);
  const surface = SURFACES.includes(under as Surface) ? under : 'gravel';
  // A zone starts at the kerbs' outer edge at the earliest.
  const u0 = Math.max(edge, Math.min(Math.abs(a.u), Math.abs(b.u)));
  const u1 = Math.max(u0 + 0.5, Math.abs(a.u), Math.abs(b.u));
  const [s0, s1] = wrap(b.s - a.s) <= L / 2 ? [a.s, b.s] : [b.s, a.s];
  return `{ "s0": ${round1(wrap(s0))}, "s1": ${round1(wrap(s1))}, "side": ${side}, "u0": ${round1(u0)}, "u1": ${round1(u1)}, "surface": "${surface}" },`;
}

/** Douglas-Peucker simplification of an open polyline (tolerance in metres). */
function simplify(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [ax, az] = pts[i], [bx, bz] = pts[j];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    let worst = -1, at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((bx - ax) * (az - pts[k][1]) - (ax - pts[k][0]) * (bz - az)) / len;
      if (d > worst) [worst, at] = [d, k];
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

/** How closely a recorded pit lane keeps to the car's path (m): as the build script keeps OpenStreetMap's. */
const SIMPLIFY = 0.3;

/**
 * Records a pit lane by driving it (docs/specs/voie-des-stands.md §2 bis,
 * level 3): the car's path, from where it leaves the track to where it
 * joins it again, becomes the manual file's "pitLane" entry.
 */
export class PitRecorder {
  private pts: [number, number][] = [];

  /** The car's position (world metres), kept every metre. */
  add(x: number, z: number): void {
    const last = this.pts[this.pts.length - 1];
    if (!last || Math.hypot(x - last[0], z - last[1]) >= 1) this.pts.push([x, z]);
  }

  /** Length of the path so far (m). */
  get length(): number {
    let l = 0;
    for (let k = 1; k < this.pts.length; k++) l += Math.hypot(this.pts[k][0] - this.pts[k - 1][0], this.pts[k][1] - this.pts[k - 1][1]);
    return l;
  }

  /** The lane driven (as OpenStreetMap's are projected: ends on their nearest point of the lap), or why it cannot be one. */
  finish(road: RoadPath): PitLane | string {
    if (this.length < 100) return `only ${Math.round(this.length)} m recorded`;
    const L = road.lapLength;
    const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
    const at = (q: [number, number]) => road.nearest(q[0], q[1], 200, proj);
    const a = at(this.pts[0]);
    const entryS = a ? ((a.s % L) + L) % L : NaN;
    const b = at(this.pts[this.pts.length - 1]);
    const exitS = b ? ((b.s % L) + L) % L : NaN;
    if (!Number.isFinite(entryS) || !Number.isFinite(exitS)) return 'an end is too far from the track';
    let sum = 0;
    for (const q of this.pts) sum += at(q)?.u ?? 0;
    return {
      entryS: round1(entryS),
      exitS: round1(exitS),
      side: sum >= 0 ? 1 : -1,
      centreline: simplify(this.pts, SIMPLIFY).map(([x, z]) => [round1(x), round1(z)] as [number, number]),
      source: 'manual',
    };
  }
}

/** A pit lane as the manual file's entry, `"pitLane": {…}` (its source is the file). */
export function pitLaneEntry(lane: PitLane): string {
  const body = {
    entryS: lane.entryS,
    exitS: lane.exitS,
    side: lane.side,
    ...(lane.boxS ? { boxS: lane.boxS } : {}),
    centreline: lane.centreline,
  };
  return `"pitLane": ${JSON.stringify(body)}`;
}

/** The circuit's pit lane in one line, for the overlay. */
export function pitSummary(status: PitStatus | null): string {
  if (!status) return 'pit lane: data loading';
  if (status.state === 'none') return 'pit lane: none in the data';
  if (status.state === 'disabled') return `pit lane (${status.source}) turned down: ${status.reason}`;
  const l = status.lane;
  return `pit lane (${l.source}) in play, ${l.limitKmh} km/h, ${l.side > 0 ? 'left' : 'right'} of the track`;
}
