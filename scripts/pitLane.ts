// The pit lane of a circuit, found among its OpenStreetMap raceways (see scripts/build-trackside.ts).
// No side effects: the tests import the name rules from here.
//
// 1. By name or tag: the raceways named like a pit lane in any of the circuits' languages, or tagged as one,
//    chained end to end.
// 2. By shape, only when no named lane passes: an unnamed raceway (or chain of them) that leaves the track and
//    joins it again, stays off it, runs 8 to 40 m from the start straight, past the start/finish line, and is
//    250 to 900 m long. These are marked 'osm-shape', to be checked by eye.
// Every candidate goes through the same guards (below); when none passes, the circuit has no pit lane: nothing
// is ever guessed.
import { DS, type RoadPath, type RoadProjection } from '../src/world/road';
import type { PitLane, PitLaneSource, Side } from '../src/world/tracksideData';

export type Pt = [number, number];

/** An OpenStreetMap line, in the circuit's frame (m). */
export interface OsmLine {
  tags: Record<string, string>;
  pts: Pt[];
}

/**
 * Pit lane names: pit, pits, pitlane, pit lane, pit road; box, boxes, boxen, Boxengasse, Boxenstraße, corsia box,
 * calle de boxes; stand, stands, voie / sortie / entrée des stands; Bokszutca (Hungaroring). Whole words only
 * ("Spitzkehre", "Grandstand" do not count).
 */
const PIT_NAME = /\bpit|\bbox(e[sn]|en(gasse|stra(ß|ss)e))?\b|\bbokszutca\b|\bstands?\b/i;
/**
 * Names with a pit lane word that are not the F1 pit lane: the track itself ("Ligne droite des stands", "Pit
 * Straight"), or another layout's lanes (Indianapolis' "IMS Oval - Pit Entry", "Warmup Lane").
 */
const NOT_PIT_LANE = /ligne droite|straight|rettilineo|recta|gerade|start.?ziel|\boval\b|warm.?up/i;
const PIT_TAG = /^pit_?lane$/i;

/** True for a line named or tagged as a pit lane (a raceway or a service road, never an area or a building). */
export function isPitLaneLine(tags: Record<string, string>): boolean {
  if (!tags.highway || tags.area === 'yes' || tags.building) return false;
  if (PIT_TAG.test(tags.raceway ?? '') || PIT_TAG.test(tags.service ?? '') || tags.pitlane === 'yes') return true;
  const name = tags.name ?? '';
  return PIT_NAME.test(name) && !NOT_PIT_LANE.test(name);
}

/** What a candidate must satisfy. */
interface Limits {
  /** Ends at most this far from the centreline (m). */
  endU: number;
  /** Share of the lane further than half the track's width from the centreline. */
  off: number;
  /** Lane length (m). */
  length: [number, number];
  /** Distance from the centreline where the lane passes the start/finish line (m)… */
  atLine: [number, number];
  /** …and over at least this stretch of the lap around the line, without a break (m). */
  alongLine: number;
}

const NAMED: Limits = { endU: 40, off: 0.5, length: [200, 1500], atLine: [5, 60], alongLine: 0 };
const SHAPE: Limits = { endU: 20, off: 0.8, length: [250, 900], atLine: [8, 40], alongLine: 100 };
/** Raceway pieces mostly on the track (the track mapped in parts) are not shape candidates. */
const SHAPE_PIECE_OFF = 0.6;
/** Lane length over the lap distance from its entry to its exit. */
const STRETCH: [number, number] = [0.7, 1.4];
/** The projection along the lane may go back this much (m: the lane leaving the track at an angle). */
const BACK_TOL = 15;
/** A crossing of the centreline closer than this to an end of the lane is where it joins the track (m). */
const END_ZONE = 25;
/** …and a crossing counts when the lane is off the tarmac this far (m, even) before and after it. */
const CROSS_CLEAR = 20;

export interface PitLaneFind {
  lane: PitLane | null;
  /** Length of the lane (m). */
  length: number;
  /** Where the lane crosses the track away from its ends (passes under it: Yas Marina's exit tunnel), else null. */
  crossing: { s: number; along: number } | null;
  /** Why the candidates were turned down, when no lane was found. */
  rejected: string[];
}

interface Candidate {
  ch: Pt[];
  a: RoadProjection;
  b: RoadProjection;
  length: number;
  side: Side;
  crossing: { s: number; along: number } | null;
}

/** Rounds to 0.1 m. */
const r1 = (v: number) => Math.round(v * 10) / 10;
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lengthOf = (ch: Pt[]) => ch.reduce((a, q, k) => (k ? a + dist(q, ch[k - 1]) : 0), 0);

/** Points every `step` metres or less along the polyline (its own points kept). */
function densify(ch: Pt[], step: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k + 1 < ch.length; k++) {
    const m = Math.max(1, Math.ceil(dist(ch[k], ch[k + 1]) / step));
    for (let t = 0; t < m; t++) out.push([ch[k][0] + ((ch[k + 1][0] - ch[k][0]) * t) / m, ch[k][1] + ((ch[k + 1][1] - ch[k][1]) * t) / m]);
  }
  out.push(ch[ch.length - 1]);
  return out;
}

/** Most paths tried among a circuit's lines: they are a few dozen, the paths a few hundred. */
const MAX_PATHS = 5000;

/**
 * Every path through lines sharing end points (within 1 m), each line used once per path, as polylines: a pit
 * lane is often mapped in pieces, with branches (warm-up lanes, garages, another layout's exit) at the joints.
 */
export function paths(lines: Pt[][]): { pts: Pt[]; lines: number[] }[] {
  // Ends snapped into nodes.
  const nodes: Pt[] = [];
  const node = (q: Pt) => {
    let k = nodes.findIndex((m) => dist(m, q) < 1);
    if (k < 0) k = nodes.push(q) - 1;
    return k;
  };
  const edges = lines.map((pts) => ({ pts, a: node(pts[0]), b: node(pts[pts.length - 1]) }));
  const out: { pts: Pt[]; lines: number[] }[] = [];
  const used = new Uint8Array(edges.length);
  const walk = (at: number, start: number, path: Pt[], ids: number[]) => {
    for (let k = 0; k < edges.length && out.length < MAX_PATHS; k++) {
      const e = edges[k];
      if (used[k] || (e.a !== at && e.b !== at)) continue;
      const pts = e.a === at ? e.pts : e.pts.slice().reverse();
      const next = path.length ? path.concat(pts.slice(1)) : pts.slice();
      const end = e.a === at ? e.b : e.a;
      used[k] = 1;
      // Each path once: from its lower node to its higher one (or a loop).
      if (start <= end) out.push({ pts: next, lines: [...ids, k] });
      walk(end, start, next, [...ids, k]);
      used[k] = 0;
    }
  };
  for (let k = 0; k < nodes.length; k++) walk(k, k, [], []);
  return out;
}

/** Share of the polyline (every 2 m) further than `half` from the centreline. */
function offShare(road: RoadPath, ch: Pt[], half: number): number {
  const pts = densify(ch, 2);
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  return pts.filter(([x, z]) => Math.abs(road.nearest(x, z, 400, proj)?.u ?? Infinity) > half).length / pts.length;
}

/** Whether segments p0p1 and q0q1 cross. */
function segmentsCross(p0: Pt, p1: Pt, q0: Pt, q1: Pt): boolean {
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const d1 = cross(q0, q1, p0), d2 = cross(q0, q1, p1), d3 = cross(p0, p1, q0), d4 = cross(p0, p1, q1);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/**
 * Checks a chain against the guards: a candidate (oriented in the race direction), or why not.
 * - both ends at the track, the lane mostly off it;
 * - the exit after the entry in the race direction, less than a third of a lap later, past the start/finish line;
 * - a plausible length, close to the lap distance from entry to exit;
 * - the projection on the lap moving forwards all along the lane, from the entry to the exit;
 * - beside the start straight where it passes the line.
 */
function check(road: RoadPath, ch0: Pt[], lim: Limits): Candidate | string {
  const L = road.lapLength;
  const half = road.params.width / 2;
  const wrapS = (s: number) => ((s % L) + L) % L;
  const near = (q: Pt) => road.nearest(q[0], q[1], 60, { s: 0, u: 0, y: 0, h: 0, i: 0 });
  let a = near(ch0[0]), b = near(ch0[ch0.length - 1]);
  if (!a || !b || Math.abs(a.u) > lim.endU || Math.abs(b.u) > lim.endU) return 'an end is off the track';
  const length = lengthOf(ch0);
  if (length < lim.length[0] || length > lim.length[1]) return `${Math.round(length)} m long`;
  if (offShare(road, ch0, half) < lim.off) return 'on the track';
  let ch = ch0;
  if (wrapS(b.s - a.s) > L / 2) {
    ch = ch0.slice().reverse();
    [a, b] = [b, a];
  }
  const span = wrapS(b.s - a.s);
  if (span > L / 3) return 'exit too far after the entry';
  const toLine = wrapS(-a.s);
  if (toLine > span) return `does not pass the line (s ${Math.round(a.s)} → ${Math.round(b.s)})`;
  if (length / span < STRETCH[0] || length / span > STRETCH[1]) return `${Math.round(length)} m long for ${Math.round(span)} m of lap`;

  // Along the lane, every 2 m, projected on the stretch of lap from the entry to the exit (d: lap distance from the
  // entry), so that another part of the track nearby (a hairpin's other leg, a bridge) does not count.
  const pts = densify(ch, 2);
  const n = road.loop!.n;
  const spanN = Math.ceil(span / DS);
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  const box: number[] = [];
  let top = -Infinity;
  /** Lap distance from the entry and distance from the centreline, for every point. */
  const ds: number[] = [], us: number[] = [];
  for (const [x, z] of pts) {
    let best = -1, bestD2 = Infinity;
    for (let r = 50; best < 0 && r <= 400; r *= 2) {
      for (const j of road.samplesInBox(x - r, z - r, x + r, z + r, box)) {
        const rel = (((j - a.i) % n) + n) % n;
        if (rel > spanN + 10 && rel < n - 10) continue;
        const d2 = (road.x(j) - x) ** 2 + (road.z(j) - z) ** 2;
        if (d2 < bestD2) [best, bestD2] = [j, d2];
      }
    }
    if (best < 0) return 'too far from the track';
    road.refine(x, z, best, proj);
    let d = wrapS(proj.s - a.s);
    if (d > L - 30) d -= L;
    if (d < top - BACK_TOL) return `goes backwards ${Math.round(top - d)} m along the lap`;
    top = Math.max(top, d);
    ds.push(d);
    us.push(Math.abs(proj.u));
  }
  if (Math.abs(top - span) > 30) return `its projection stops ${Math.round(span - top)} m before the exit`;
  // Beside the start straight: at the line, and without a break over alongLine metres at least around it.
  const k0 = ds.findIndex((d) => d >= toLine);
  const inRange = (k: number) => us[k] >= lim.atLine[0] && us[k] <= lim.atLine[1];
  if (k0 < 0) return 'does not reach the line';
  if (!inRange(k0)) return `${Math.round(us[k0])} m from the centreline at the line`;
  let k1 = k0, k2 = k0;
  while (k1 > 0 && inRange(k1 - 1)) k1--;
  while (k2 + 1 < us.length && inRange(k2 + 1)) k2++;
  if (ds[k2] - ds[k1] < lim.alongLine) return `${lim.atLine[0]} to ${lim.atLine[1]} m from the start straight over ${Math.round(ds[k2] - ds[k1])} m only`;

  // Crossing the centreline away from its ends: the lane passes under (or over) the track.
  let crossing: Candidate['crossing'] = null;
  for (let k = 0, run = 0; k + 1 < pts.length && !crossing; run += dist(pts[k], pts[k + 1]), k++) {
    if (run < END_ZONE || run > length - END_ZONE) continue;
    const [x0, z0] = pts[k], [x1, z1] = pts[k + 1];
    for (const j of road.samplesInBox(Math.min(x0, x1) - 3, Math.min(z0, z1) - 3, Math.max(x0, x1) + 3, Math.max(z0, z1) + 3, box)) {
      const j1 = (j + 1) % n;
      if (!segmentsCross(pts[k], pts[k + 1], [road.x(j), road.z(j)], [road.x(j1), road.z(j1)])) continue;
      // Clear of that part of the track on both sides, CROSS_CLEAR metres away along the lane (a lane joining the
      // track at a shallow angle crosses the centreline without leaving the tarmac).
      const before = pts[Math.max(0, k - CROSS_CLEAR / 2)], after = pts[Math.min(pts.length - 1, k + 1 + CROSS_CLEAR / 2)];
      const ub = road.refine(before[0], before[1], j, proj).u, ua = road.refine(after[0], after[1], j, proj).u;
      if (Math.sign(ub) !== Math.sign(ua) && Math.min(Math.abs(ub), Math.abs(ua)) > half + 1) crossing = { s: r1(j * DS), along: Math.round(run) };
    }
  }
  // Side: where most of the lane lies.
  let sum = 0;
  for (const [x, z] of ch) sum += road.nearest(x, z, 400, proj)?.u ?? 0;
  return { ch, a, b, length, side: sum >= 0 ? 1 : -1, crossing };
}

/** Douglas-Peucker simplification of an open polyline. */
function simplify(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    let best = -1, far = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (az - pts[i][1]) - (ax - pts[i][0]) * (bz - az)) / len;
      if (d > far) [far, best] = [d, i];
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** The circuit's pit lane among its OpenStreetMap lines (in the circuit's frame), on `road`'s lap. */
export function findPitLane(road: RoadPath, lines: OsmLine[]): PitLaneFind {
  const L = road.lapLength;
  const half = road.params.width / 2;
  const rejected: { length: number; why: string }[] = [];
  type Path = { pts: Pt[]; lines: number[] };
  const pick = (all: Path[], lim: Limits, label: string): (Candidate & { lines: number[] })[] => {
    const ok: (Candidate & { lines: number[] })[] = [];
    for (const q of all) {
      const r = check(road, q.pts, lim);
      if (typeof r === 'string') rejected.push({ length: lengthOf(q.pts), why: `${label} ${Math.round(lengthOf(q.pts))} m: ${r}` });
      else ok.push({ ...r, lines: q.lines });
    }
    return ok.sort((q, r) => r.length - q.length);
  };
  const found = (q: Candidate, source: PitLaneSource): PitLaneFind => ({
    lane: {
      entryS: r1(((q.a.s % L) + L) % L),
      exitS: r1(((q.b.s % L) + L) % L),
      centreline: simplify(q.ch, 0.3).map(([x, z]) => [r1(x), r1(z)] as Pt),
      side: q.side,
      source,
    },
    length: q.length,
    crossing: q.crossing,
    rejected: [],
  });

  // 1. Named or tagged: the longest path that passes.
  const raceways = lines.filter((l) => l.pts.length >= 2 && l.tags.area !== 'yes');
  const named = pick(paths(raceways.filter((l) => isPitLaneLine(l.tags)).map((l) => l.pts)), NAMED, 'named');
  if (named.length) return found(named[0], 'osm');

  // 2. By shape: paths through the unnamed raceways off the track. The longest that passes, unless another passing
  // path shares none of its lines (two different lanes would fit: no guess).
  const pieces = raceways.filter((l) => l.tags.highway === 'raceway' && !l.tags.name && !isPitLaneLine(l.tags) && offShare(road, l.pts, half) >= SHAPE_PIECE_OFF);
  const shaped = pick(paths(pieces.map((l) => l.pts)), SHAPE, 'unnamed');
  const other = shaped.find((q) => q.lines.every((k) => !shaped[0].lines.includes(k)));
  if (shaped.length && !other) return found(shaped[0], 'osm-shape');
  if (other) rejected.push({ length: Infinity, why: 'two unnamed lanes fit: ambiguous' });
  // The longest rejected paths, for the summary.
  return { lane: null, length: 0, crossing: null, rejected: rejected.sort((q, r) => r.length - q.length).slice(0, 4).map((q) => q.why) };
}
