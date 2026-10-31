// Usage: npx vite-node scripts/build-trackside.ts [circuit ids…]
//
// Builds the trackside data of every circuit (src/world/tracksides/<id>.ts, loaded on demand by
// loadTrackside in src/world/tracksideData.ts): ground surfaces, barriers, grandstands and the pit
// lane, in track coordinates (s along the lap, u away from the centreline). Run offline, never by
// the game; the output is versioned so every player gets the same data.
//
// Sources, by priority (a manual correction beats OpenStreetMap, which beats the rules):
//  1. scripts/trackside/manual/<id>.json, written by hand (format below), never overwritten;
//  2. OpenStreetMap, cached by scripts/fetch-trackside-osm.cjs in scripts/trackside/osm/<id>.json
//     (Data © OpenStreetMap contributors, ODbL);
//  3. default rules, where nothing else says: by circuit style (STYLE below), gravel or painted
//     run-off outside the fast corners, a tarmac run-off at the end of the heavy braking zones
//     (the brake marker boards' detection), grass (sand in the desert) along the rest, and a tyre
//     wall or Tecpro barrier behind the rule run-offs where OpenStreetMap has no barrier.
//
// Every OSM object is projected on exactly the game's centreline (buildLap / RoadPath, as in the
// game), so its s and u match what the physics sees. Ground polygons are cut along the lap's
// normals every 2 m (one row per lap sample) and the rows merged back into zones; a point belongs
// to a row only while that row's piece of track is the nearest one, so zones never reach over
// another part of the track, nor past the centre of a tight corner. Objects more than 120 m away,
// and polygons spanning the track, are ignored. Barriers become runs at a roughly constant u.
//
// Manual corrections: scripts/trackside/manual/<id>.json (files starting with "_" are ignored, see
// _example.json). All fields are optional; s and u in metres as in the game (read them in the game
// or from the generated file), side +1 = left of the race direction, −1 = right; u, u0, u1 are
// distances from the centreline on that side (≥ 0):
//   {
//     "style": "classic" | "modern" | "street",               // overrides the STYLE table
//     "zones": [{ "s0", "s1", "side", "u0", "u1", "surface" }], // surface: tarmacRunoff, paintedStripes,
//                                                               // grass, gravel, sand, or "none" to clear
//     "barriers": [{ "s0", "s1", "side", "u", "kind" }],        // kind: wall, guardRail, tyres, tecpro, fence
//     "stands": [{ "pts": [x0, z0, x1, z1, …], "height" }],     // world metres (circuit frame)
//     "remove": [{ "what": "barriers" | "stands", "s0", "s1", "side" }], // drops the OSM / rule ones there
//     "pitLane": { "entryS", "exitS", "side", "centreline": [[x, z], …], "boxS": [s0, s1] }
//   }
// A range with s0 > s1 wraps past the start/finish line.
//
// Prints, per circuit: zones and barriers by source, stands, the share of the trackside covered by
// OpenStreetMap (first 10 m past the kerbs, then the first 40 m), the pit lane, and the gzipped size of the file.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { CIRCUITS, type CircuitData } from '../src/world/circuitData';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { DS, RoadPath, type RoadProjection } from '../src/world/road';
import { f1 } from '../src/modes/f1';
import { computeRacingLine } from '../src/world/racingLine';
import { brakeBoards } from '../src/world/brakeBoards';
import {
  packTrackside,
  type Barrier,
  type BarrierKind,
  type Footprint,
  type PitLane,
  type Side,
  type Surface,
  type SurfaceZone,
  type TracksideData,
  type TracksideSource,
  type TracksideStyle,
} from '../src/world/tracksideData';

const ROOT = path.join(__dirname, '..');
const OSM_DIR = path.join(__dirname, 'trackside/osm');
const MANUAL_DIR = path.join(__dirname, 'trackside/manual');
const OUT_DIR = path.join(ROOT, 'src/world/tracksides');

/** Nothing further than this from the centreline is kept (m). */
const UMAX = 120;
/** Rows (lap samples) are cut along their normal in steps of this (m) to find where they stop owning the ground. */
const USTEP = 0.5;
/** Two rows merge into one zone while their edges differ by less than this (m) at the kerbs… */
const MERGE_TOL = 1;
/** …and by this share of their distance further out, where precision matters less. */
const MERGE_TOL_FAR = 0.06;
const mergeTol = (u: number) => Math.max(MERGE_TOL, MERGE_TOL_FAR * u);
/** Widths of the trackside strips used for the OSM coverage figures (m past the kerbs). */
const COVER_WIDTHS = [10, 40];

/** Circuit styles (§2.3 of docs/specs/bord-de-piste.md); street circuits are the game's (barriers on both sides). */
const STYLE: Record<string, Exclude<TracksideStyle, 'street'>> = {
  'it-1922': 'classic', // Monza
  'be-1925': 'classic', // Spa-Francorchamps
  'gb-1948': 'classic', // Silverstone
  'jp-1962': 'classic', // Suzuka
  'br-1940': 'classic', // Interlagos
  'ca-1978': 'classic', // Gilles-Villeneuve
  'nl-1948': 'classic', // Zandvoort
  'at-1969': 'modern', // Red Bull Ring
  'hu-1986': 'classic', // Hungaroring
  'es-1991': 'classic', // Barcelona-Catalunya
  'us-2012': 'modern', // Circuit of the Americas
  'au-1953': 'classic', // Albert Park
  'bh-2002': 'modern', // Sakhir
  'cn-2004': 'modern', // Shanghai
  'us-2022': 'modern', // Miami
  'mx-1962': 'modern', // Hermanos Rodríguez
  'qa-2004': 'modern', // Lusail
  'ae-2009': 'modern', // Yas Marina
  'es-2026': 'modern', // Madring
  'fr-1969': 'modern', // Paul Ricard
  'fr-1960': 'classic', // Magny-Cours
  'it-1953': 'classic', // Imola
  'de-1932': 'modern', // Hockenheim
  'de-1927': 'classic', // Nürburgring
  'pt-2008': 'modern', // Portimão
  'it-1914': 'classic', // Mugello
  'tr-2005': 'modern', // Istanbul Park
  'my-1999': 'modern', // Sepang
  'ru-2014': 'modern', // Sochi
  'pt-1972': 'classic', // Estoril
  'br-1977': 'classic', // Jacarepaguá
  'us-1909': 'modern', // Indianapolis
  'ar-1952': 'classic', // Buenos Aires
  'za-1961': 'modern', // Kyalami
  'us-1956': 'classic', // Watkins Glen
};
/** Desert circuits: sand rather than grass beyond the run-offs. */
const DESERT = new Set(['bh-2002', 'qa-2004', 'ae-2009']);

/** A fast corner: tighter than this radius (m)… */
const FAST_RADIUS = 400;
/** …taken faster than this by the F1 (m/s, ≈ 140 km/h). */
const FAST_SPEED = 140 / 3.6;
/** Gravel (or painted run-off) runs on this far past the corner's exit (m). */
const FAST_EXIT = 60;
/** Tarmac run-off around a heavy braking zone's turn-in point (m before, after). */
const RUNOFF_SPAN: [number, number] = [100, 120];

interface RuleSet {
  /** Outside of the fast corners: [surface, depth past the kerbs] from the track outwards. */
  fast: [Surface, number][];
  /** End of the heavy braking zones. */
  braking: [Surface, number][];
  /** Everywhere else. */
  other: [Surface, number][];
  /** Barrier behind the fast-corner and braking run-offs when OpenStreetMap has none. */
  fastBarrier: BarrierKind;
  brakingBarrier: BarrierKind;
}

function rulesFor(style: TracksideStyle, desert: boolean): RuleSet | null {
  const ground: Surface = desert ? 'sand' : 'grass';
  if (style === 'street') return null;
  if (style === 'classic') {
    return {
      fast: [['grass', 2], ['gravel', 25]],
      braking: [['tarmacRunoff', 25]],
      other: [[ground, 10]],
      fastBarrier: 'tyres',
      brakingBarrier: 'tecpro',
    };
  }
  return {
    fast: [['paintedStripes', 4], ['tarmacRunoff', 25]],
    braking: [['paintedStripes', 2], ['tarmacRunoff', 35]],
    other: [['paintedStripes', 2], [ground, 10]],
    fastBarrier: 'tecpro',
    brakingBarrier: 'tecpro',
  };
}

// ---------------------------------------------------------------------------
// Small geometry helpers.

const r1 = (v: number) => Math.round(v * 10) / 10;
type Pt = [number, number];

interface Poly {
  /** Closed rings, flat [x0, z0, x1, z1, …] (last point not repeated). Even-odd rule across rings. */
  rings: number[][];
  box: [number, number, number, number];
  surface: Surface;
  /** Among OSM polygons, the more specific tag wins where they overlap. */
  rank: number;
}

function boxOf(rings: number[][]): [number, number, number, number] {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i += 2) {
      x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]);
      z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]);
    }
  }
  return [x0, z0, x1, z1];
}

/**
 * Parameters u where the line C + u·d crosses the rings, sorted: inside
 * between the 1st and 2nd, the 3rd and 4th…
 */
function crossings(rings: number[][], cx: number, cz: number, dx: number, dz: number): number[] {
  const out: number[] = [];
  for (const r of rings) {
    const m = r.length;
    for (let i = 0; i < m; i += 2) {
      const px = r[i], pz = r[i + 1];
      const qx = r[(i + 2) % m], qz = r[(i + 3) % m];
      const ex = qx - px, ez = qz - pz;
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-12) continue;
      const wx = px - cx, wz = pz - cz;
      const t = (wx * dz - wz * dx) / den;
      if (t < 0 || t >= 1) continue;
      out.push((wx * ez - wz * ex) / den);
    }
  }
  return out.sort((a, b) => a - b);
}

function pointInRings(rings: number[][], x: number, z: number): boolean {
  let inside = false;
  for (const r of rings) {
    const m = r.length;
    for (let i = 0, j = m - 2; i < m; j = i, i += 2) {
      const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Joins way pieces sharing end points into closed rings (multipolygon members). */
function assembleRings(pieces: Pt[][]): Pt[][] {
  const left = pieces.map((p) => p.slice());
  const rings: Pt[][] = [];
  const same = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05;
  while (left.length) {
    const ring = left.shift()!;
    for (let grown = true; grown && !same(ring[0], ring[ring.length - 1]); ) {
      grown = false;
      for (let k = 0; k < left.length; k++) {
        const p = left[k];
        const end = ring[ring.length - 1];
        if (same(p[0], end)) ring.push(...p.slice(1));
        else if (same(p[p.length - 1], end)) ring.push(...p.reverse().slice(1));
        else continue;
        left.splice(k, 1);
        grown = true;
        break;
      }
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}

const flatRing = (r: Pt[]): number[] => {
  const pts = same0(r[0], r[r.length - 1]) ? r.slice(0, -1) : r;
  return pts.flat();
};
function same0(a: Pt, b: Pt) {
  return Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05;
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

// ---------------------------------------------------------------------------
// Nearest lap sample for every square metre within reach of the track.

class NearestField {
  private x0: number;
  private z0: number;
  private nx: number;
  private nz: number;
  private d2: Float32Array;
  private label: Int32Array;

  constructor(road: RoadPath, reach: number) {
    const n = road.loop!.n;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, road.x(i)); x1 = Math.max(x1, road.x(i));
      z0 = Math.min(z0, road.z(i)); z1 = Math.max(z1, road.z(i));
    }
    this.x0 = Math.floor(x0 - reach - 1);
    this.z0 = Math.floor(z0 - reach - 1);
    this.nx = Math.ceil(x1 + reach + 1) - this.x0 + 1;
    this.nz = Math.ceil(z1 + reach + 1) - this.z0 + 1;
    this.d2 = new Float32Array(this.nx * this.nz).fill(reach * reach);
    this.label = new Int32Array(this.nx * this.nz).fill(-1);
    const R = Math.ceil(reach);
    for (let i = 0; i < n; i++) {
      // Cell centres at integer + 0.5.
      const px = road.x(i) - this.x0 - 0.5, pz = road.z(i) - this.z0 - 0.5;
      const ci = Math.round(px), cj = Math.round(pz);
      for (let j = Math.max(0, cj - R); j <= Math.min(this.nz - 1, cj + R); j++) {
        const dz2 = (j - pz) ** 2;
        const row = j * this.nx;
        for (let k = Math.max(0, ci - R); k <= Math.min(this.nx - 1, ci + R); k++) {
          const d = (k - px) ** 2 + dz2;
          if (d < this.d2[row + k]) {
            this.d2[row + k] = d;
            this.label[row + k] = i;
          }
        }
      }
    }
  }

  /** Nearest lap sample to (x, z), or −1 out of reach. */
  at(x: number, z: number): number {
    const k = Math.floor(x - this.x0), j = Math.floor(z - this.z0);
    if (k < 0 || j < 0 || k >= this.nx || j >= this.nz) return -1;
    return this.label[j * this.nx + k];
  }
}

// ---------------------------------------------------------------------------
// OpenStreetMap.

interface OsmElement {
  type: 'way' | 'relation';
  id: number;
  tags: Record<string, string>;
  geometry?: Pt[];
  members?: { role: string; geometry: Pt[] }[];
}

/** Ground surface of an OSM area, with its rank (the more specific tag wins), or null when not ground. */
function groundOf(t: Record<string, string>, desert: boolean): [Surface, number] | null {
  if (t.highway && t.area !== 'yes') return null;
  if (t.building) return null;
  switch (t.surface) {
    case 'asphalt':
      return ['tarmacRunoff', 5];
    case 'gravel':
      return ['gravel', 5];
    case 'sand':
      return ['sand', 5];
    case 'grass':
      return ['grass', 3];
  }
  // Around a race track, natural=sand is a gravel trap almost every time; in the desert, it is the desert.
  if (t.natural === 'sand') return [desert ? 'sand' : 'gravel', 4];
  if (t.landuse === 'grass') return ['grass', 2];
  // Woods: grass on the ground (the trees are the renderer's business).
  if (t.landuse === 'forest' || t.natural === 'wood') return ['grass', 1];
  return null;
}

function barrierKind(b: string): BarrierKind | null {
  switch (b) {
    case 'wall':
    case 'retaining_wall':
    case 'jersey_barrier':
    case 'city_wall':
      return 'wall';
    case 'guard_rail':
    case 'cable_barrier':
      return 'guardRail';
    case 'fence':
    case 'handrail':
      return 'fence';
    case 'tyres':
      return 'tyres';
  }
  return null;
}

const PIT = /pit/i;

// ---------------------------------------------------------------------------
// Manual corrections.

interface Manual {
  style?: TracksideStyle;
  zones?: { s0: number; s1: number; side: Side; u0: number; u1: number; surface: Surface | 'none' }[];
  barriers?: { s0: number; s1: number; side: Side; u: number; kind: BarrierKind }[];
  stands?: { pts: number[]; height: number }[];
  remove?: { what: 'barriers' | 'stands'; s0: number; s1: number; side?: Side }[];
  pitLane?: PitLane;
}

/** Whether s lies in [s0, s1], a range that may wrap past the line. */
const inRange = (s: number, s0: number, s1: number) => (s0 <= s1 ? s >= s0 && s <= s1 : s >= s0 || s <= s1);

// ---------------------------------------------------------------------------
// One circuit.

/** A run of ground on one row: [u0, u1) with what is there. */
interface Run {
  u0: number;
  u1: number;
  surface: Surface | null;
  source: TracksideSource;
  /** Higher wins: manual 100, OSM 10 + rank, rule 1. */
  prio: number;
}

/** Paints runs by priority: the result is disjoint, sorted, and drops the 'none' (null surface) runs. */
function resolve(runs: Run[]): Run[] {
  const cuts = [...new Set(runs.flatMap((r) => [r.u0, r.u1]))].sort((a, b) => a - b);
  const out: Run[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k], b = cuts[k + 1];
    if (b - a < 1e-6) continue;
    const m = (a + b) / 2;
    let best: Run | null = null;
    for (const r of runs) if (r.u0 <= m && r.u1 > m && (!best || r.prio > best.prio)) best = r;
    if (!best) continue;
    const last = out[out.length - 1];
    if (last && last.u1 === a && last.surface === best.surface && last.source === best.source) last.u1 = b;
    else out.push({ ...best, u0: a, u1: b });
  }
  return out.filter((r) => r.surface !== null);
}

interface Summary {
  id: string;
  name: string;
  style: TracksideStyle;
  zones: Record<TracksideSource, number>;
  barriers: Record<TracksideSource, number>;
  stands: number;
  /** Share of each COVER_WIDTHS strip covered by OSM zones. */
  cover: number[];
  pit: string;
  gz: number;
}

function build(c: CircuitData): { data: TracksideData; summary: Summary } {
  const road = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
  const n = road.loop!.n;
  const L = road.lapLength;
  const p = road.params;
  /** Outer edge of the kerbs: the drivable surface ends here. */
  const edge = p.width / 2 + (p.kerbs ? 1.2 : 0);
  const manual: Manual = fs.existsSync(path.join(MANUAL_DIR, c.id + '.json')) ? JSON.parse(fs.readFileSync(path.join(MANUAL_DIR, c.id + '.json'), 'utf8')) : {};
  const style: TracksideStyle = manual.style ?? (p.rails ? 'street' : STYLE[c.id] ?? 'classic');
  const field = new NearestField(road, UMAX + 5);
  const circ = (a: number, b: number) => {
    const d = (((a - b) % n) + n) % n;
    return Math.min(d, n - d);
  };
  const wrapS = (s: number) => ((s % L) + L) % L;
  const box: number[] = [];
  /**
   * True when (x, z) is at least `margin` from every centreline sample more than 4 samples away from
   * `own` along the lap: other parts of the track, and the far side of a tight corner (stricter than
   * trackside.ts's clear(), which only looks at parts that are separate along the lap).
   */
  const clearOf = (x: number, z: number, own: number, margin: number) => {
    for (const j of road.samplesInBox(x - margin, z - margin, x + margin, z + margin, box)) {
      if (circ(j, own) > 4 && (road.x(j) - x) ** 2 + (road.z(j) - z) ** 2 < margin * margin) return false;
    }
    return true;
  };

  // OpenStreetMap, in the circuit's frame.
  const osmFile = path.join(OSM_DIR, c.id + '.json');
  const osm: OsmElement[] = fs.existsSync(osmFile) ? JSON.parse(fs.readFileSync(osmFile, 'utf8')).elements : [];
  const [lon0, lat0] = c.origin;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110540;
  const local = (g: Pt[]): Pt[] => g.map(([lat, lon]) => [(lon - lon0) * kx, -(lat - lat0) * kz]);
  const ringsOf = (e: OsmElement): Pt[][] => {
    if (e.type === 'way') {
      const g = local(e.geometry!);
      return g.length >= 4 && same0(g[0], g[g.length - 1]) ? [g] : [];
    }
    if (e.tags.type !== 'multipolygon') return [];
    return assembleRings(e.members!.filter((m) => m.role === 'outer' || m.role === 'inner' || m.role === '').map((m) => local(m.geometry)));
  };

  // --- Rows: how far each lap sample's normal owns the ground, on each side.
  const sMid = (i: number) => (i + 0.5) * DS;
  const uMax: Float32Array[] = [new Float32Array(n), new Float32Array(n)];
  const sideIx = (side: Side) => (side > 0 ? 0 : 1);
  const pt = { x: 0, z: 0, y: 0, h: 0 };
  /** True when (s, u) is on row i's side of every other part of the track, and clear of its drivable surface. */
  const owned = (i: number, side: Side, u: number) => {
    road.toWorld(sMid(i), side * u, pt);
    const j = field.at(pt.x, pt.z);
    return j >= 0 && circ(j, i) <= 4;
  };
  const clearAt = (i: number, side: Side, u: number) => {
    for (const s of [i * DS, sMid(i), (i + 1) * DS]) {
      road.toWorld(s, side * u, pt);
      if (!clearOf(pt.x, pt.z, Math.round(s / DS), edge + 0.5)) return false;
    }
    return true;
  };
  for (let i = 0; i < n; i++) {
    for (const side of [1, -1] as Side[]) {
      // Out along the normal while the row owns the ground and stays clear of the rest of the track
      // (checked at every step: inside a tight corner, the ground next to the kerb can be the problem).
      let u = edge;
      if (clearAt(i, side, edge)) while (u + USTEP <= UMAX && owned(i, side, u + USTEP) && clearAt(i, side, u + USTEP)) u += USTEP;
      uMax[sideIx(side)][i] = u;
    }
  }

  // --- OSM ground polygons.
  const polys: Poly[] = [];
  for (const e of osm) {
    const g = groundOf(e.tags, DESERT.has(c.id));
    if (!g) continue;
    const rings = ringsOf(e).map(flatRing).filter((r) => r.length >= 6);
    if (rings.length) polys.push({ rings, box: boxOf(rings), surface: g[0], rank: g[1] });
  }
  // Polygons spanning the track (both edges of the tarmac inside over 20 m or more) are left out.
  const spans = new Map<Poly, number>();
  const w2 = p.width / 2 - 0.5;
  for (let i = 0; i < n; i++) {
    const c0 = road.sample(sMid(i));
    const dx = Math.cos(c0.h), dz = -Math.sin(c0.h);
    for (const poly of polys) {
      const [x0, z0, x1, z1] = poly.box;
      if (c0.x < x0 - w2 || c0.x > x1 + w2 || c0.z < z0 - w2 || c0.z > z1 + w2) continue;
      const us = crossings(poly.rings, c0.x, c0.z, dx, dz);
      for (let k = 0; k + 1 < us.length; k += 2) {
        if (us[k] <= -w2 && us[k + 1] >= w2) spans.set(poly, (spans.get(poly) ?? 0) + 1);
      }
    }
  }
  const ground = polys.filter((q) => (spans.get(q) ?? 0) < 10);

  // --- Barriers: OSM lines projected as runs at a roughly constant u.
  const barriers: Barrier[] = [];
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  const emit = (b: Barrier) => {
    // Split at the line.
    if (b.s1 - b.s0 < 4) return;
    if (b.s0 < 0) {
      emit({ ...b, s0: b.s0 + L, s1: L });
      emit({ ...b, s0: 0 });
    } else if (b.s1 > L) {
      emit({ ...b, s0: b.s0, s1: L });
      emit({ ...b, s0: 0, s1: b.s1 - L });
    } else barriers.push(b);
  };
  for (const e of osm) {
    const kind = e.type === 'way' && e.tags.barrier ? barrierKind(e.tags.barrier) : null;
    if (!kind) continue;
    const g = local(e.geometry!);
    // Densified to 1 m.
    const pts: Pt[] = [];
    for (let k = 0; k + 1 < g.length; k++) {
      const d = Math.hypot(g[k + 1][0] - g[k][0], g[k + 1][1] - g[k][1]);
      const m = Math.max(1, Math.ceil(d));
      for (let t = 0; t < m; t++) pts.push([g[k][0] + ((g[k + 1][0] - g[k][0]) * t) / m, g[k][1] + ((g[k + 1][1] - g[k][1]) * t) / m]);
    }
    if (g.length) pts.push(g[g.length - 1]);
    let run: { side: Side; ss: number[]; sum: number; last: number } | null = null;
    const flush = () => {
      if (run && run.ss.length > 1) {
        emit({ s0: Math.min(...run.ss), s1: Math.max(...run.ss), side: run.side, u: run.sum / run.ss.length, kind, source: 'osm' });
      }
      run = null;
    };
    for (const [x, z] of pts) {
      const j = field.at(x, z);
      if (j < 0) {
        flush();
        continue;
      }
      road.refine(x, z, j, proj);
      const side: Side = proj.u >= 0 ? 1 : -1;
      const a = Math.abs(proj.u);
      const own = circ(Math.floor(proj.s / DS), j) <= 4;
      if (!own || a < edge + 0.5 || a > UMAX || a > uMax[sideIx(side)][((Math.floor(proj.s / DS) % n) + n) % n] + 0.5) {
        flush();
        continue;
      }
      let s = proj.s;
      if (run) {
        const r: { side: Side; ss: number[]; sum: number; last: number } = run;
        // Keep s continuous across the line.
        while (s - r.last > L / 2) s -= L;
        while (r.last - s > L / 2) s += L;
        if (r.side !== side || Math.abs(s - r.last) > 3 || Math.abs(a - r.sum / r.ss.length) > 1) flush();
      }
      if (!run) run = { side, ss: [], sum: 0, last: s };
      const r: { side: Side; ss: number[]; sum: number; last: number } = run;
      r.ss.push(s);
      r.sum += a;
      r.last = s;
    }
    flush();
  }

  // --- Manual barriers, removals.
  for (const rm of manual.remove ?? []) {
    if (rm.what !== 'barriers') continue;
    for (let k = barriers.length - 1; k >= 0; k--) {
      const b = barriers[k];
      if ((rm.side === undefined || rm.side === b.side) && inRange((b.s0 + b.s1) / 2, rm.s0, rm.s1)) barriers.splice(k, 1);
    }
  }
  for (const m of manual.barriers ?? []) {
    if (m.s0 <= m.s1) emit({ ...m, source: 'manual' });
    else emit({ ...m, s1: m.s1 + L, source: 'manual' });
  }

  /** Nearest real (OSM or manual) barrier on each row and side, to stop rule run-offs in front of it. */
  const wall: Float32Array[] = [new Float32Array(n).fill(Infinity), new Float32Array(n).fill(Infinity)];
  for (const b of barriers) {
    for (let i = Math.floor(b.s0 / DS); i < Math.ceil(b.s1 / DS); i++) {
      const w = wall[sideIx(b.side)];
      const k = ((i % n) + n) % n;
      w[k] = Math.min(w[k], b.u);
    }
  }

  // --- Rules: fast corners and heavy braking zones, from the F1's line.
  const rules = rulesFor(style, DESERT.has(c.id));
  const kind = [new Uint8Array(n), new Uint8Array(n)]; // 0 other, 1 fast corner outside, 2 braking run-off
  if (rules) {
    const line = computeRacingLine(road, f1.car);
    const k = road.loop!.kappa;
    // Fast corners: stretches tighter than FAST_RADIUS taken above FAST_SPEED, on their outside.
    let i = 0;
    while (i < n) {
      if (!(Math.abs(k[i]) > 1 / FAST_RADIUS && line.v[i] > FAST_SPEED)) {
        i++;
        continue;
      }
      let j = i;
      let turn = 0;
      while (j < n && Math.abs(k[j]) > 1 / FAST_RADIUS && Math.sign(k[j]) === Math.sign(k[i])) turn += k[j++];
      if ((j - i) * DS >= 30) {
        const side = turn > 0 ? 1 : 0; // outside of a left turn is the right side
        for (let m = i; m < j + FAST_EXIT / DS; m++) kind[side][m % n] = 1;
      }
      i = j;
    }
    // Heavy braking zones: where the brake marker boards stand, on the outside of the corner ahead.
    const turnIns = new Map<number, Side>();
    for (const b of brakeBoards(road, line)) turnIns.set(Math.round((b.s + b.distance) / 10), b.side);
    for (const [t, side] of turnIns) {
      const s = t * 10;
      for (let m = Math.round((s - RUNOFF_SPAN[0]) / DS); m < Math.round((s + RUNOFF_SPAN[1]) / DS); m++) kind[sideIx(side)][((m % n) + n) % n] = 2;
    }
  }

  // --- Rows → runs (manual > OSM > rules) → zones.
  const zones: SurfaceZone[] = [];
  const covered = COVER_WIDTHS.map(() => 0), coverRows = COVER_WIDTHS.map(() => 0);
  for (const side of [1, -1] as Side[]) {
    const si = sideIx(side);
    /** Zones still growing, with the edges of their first row. */
    type Open = SurfaceZone & { ref0: number; ref1: number };
    let open: Open[] = [];
    const close = ({ ref0: _a, ref1: _b, ...z }: Open) => zones.push(z);
    for (let i = 0; i < n; i++) {
      const top = uMax[si][i];
      const runs: Run[] = [];
      if (top > edge) {
        const c0 = road.sample(sMid(i));
        const dx = side * Math.cos(c0.h), dz = -side * Math.sin(c0.h);
        const ex = c0.x + dx * top, ez = c0.z + dz * top;
        const bx0 = Math.min(c0.x, ex), bx1 = Math.max(c0.x, ex), bz0 = Math.min(c0.z, ez), bz1 = Math.max(c0.z, ez);
        for (const poly of ground) {
          const [x0, z0, x1, z1] = poly.box;
          if (bx1 < x0 || bx0 > x1 || bz1 < z0 || bz0 > z1) continue;
          const us = crossings(poly.rings, c0.x, c0.z, dx, dz);
          for (let k = 0; k + 1 < us.length; k += 2) {
            const a = Math.max(edge, us[k]), b = Math.min(top, us[k + 1]);
            if (b > a) runs.push({ u0: a, u1: b, surface: poly.surface, source: 'osm', prio: 10 + poly.rank });
          }
        }
        if (rules) {
          const set = kind[si][i] === 1 ? rules.fast : kind[si][i] === 2 ? rules.braking : rules.other;
          // Rules stop in front of a real barrier.
          const stop = Math.min(top, wall[si][i] - 0.5);
          let u = edge;
          for (const [surface, depth] of set) {
            const b = Math.min(stop, edge + depth);
            if (b > u) runs.push({ u0: u, u1: b, surface, source: 'rule', prio: 1 });
            u = Math.max(u, b);
          }
        }
        for (const z of manual.zones ?? []) {
          if (z.side !== side || !inRange(sMid(i), z.s0, z.s1)) continue;
          const a = Math.max(edge, z.u0), b = Math.min(top, z.u1);
          if (b > a) runs.push({ u0: a, u1: b, surface: z.surface === 'none' ? null : z.surface, source: 'manual', prio: 100 });
        }
      }
      const row = resolve(runs);
      // OSM coverage of the strips next to the kerbs.
      COVER_WIDTHS.forEach((width, k) => {
        const stripTop = Math.min(top, edge + width);
        if (stripTop <= edge + 1) return;
        coverRows[k]++;
        let w = 0;
        for (const r of row) if (r.source === 'osm') w += Math.max(0, Math.min(r.u1, stripTop) - Math.max(r.u0, edge));
        covered[k] += w / (stripTop - edge);
      });
      // Extend the open zones that still match their first row: their edges shrink to fit every row (so zones
      // never overlap), by at most mergeTol, and they keep at least half their first width.
      const next: Open[] = [];
      for (const r of row) {
        const z = open.find(
          (o) =>
            o.surface === r.surface &&
            o.source === r.source &&
            Math.abs(o.ref0 - r.u0) < mergeTol(o.ref0) &&
            Math.abs(o.ref1 - r.u1) < mergeTol(o.ref1) &&
            Math.min(o.u1, r.u1) - Math.max(o.u0, r.u0) > (o.ref1 - o.ref0) / 2,
        );
        if (z) {
          open.splice(open.indexOf(z), 1);
          z.s1 = (i + 1) * DS;
          z.u0 = Math.max(z.u0, r.u0);
          z.u1 = Math.min(z.u1, r.u1);
          next.push(z);
        } else next.push({ s0: i * DS, s1: (i + 1) * DS, side, u0: r.u0, u1: r.u1, surface: r.surface!, source: r.source, ref0: r.u0, ref1: r.u1 });
      }
      open.forEach(close);
      open = next;
    }
    open.forEach(close);
  }

  // --- Rule barriers: behind the rule run-offs, where nothing real stands on that row.
  if (rules) {
    for (const side of [1, -1] as Side[]) {
      const si = sideIx(side);
      let cur: Barrier | null = null;
      for (let i = 0; i <= n; i++) {
        const k = i % n;
        let want: Barrier | null = null;
        if (i < n && kind[si][k] && wall[si][k] === Infinity) {
          const depth = (kind[si][k] === 1 ? rules.fast : rules.braking).reduce((a, [, d]) => Math.max(a, d), 0);
          const u = edge + depth + 1;
          if (u <= uMax[si][k] - 0.5) want = { s0: i * DS, s1: (i + 1) * DS, side, u, kind: kind[si][k] === 1 ? rules.fastBarrier : rules.brakingBarrier, source: 'rule' };
        }
        if (cur && want && want.kind === cur.kind && want.u === cur.u) cur.s1 = want.s1;
        else {
          if (cur) emit(cur);
          cur = want;
        }
      }
    }
  }

  // --- Last check on every barrier: cut what comes near another part of the track.
  const checked: Barrier[] = [];
  for (const b of barriers) {
    let start: number | null = null;
    for (let s = b.s0; s <= b.s1 + 1e-6; s += 1) {
      const sc = Math.min(s, b.s1);
      road.toWorld(sc, b.side * b.u, pt);
      const ok = clearOf(pt.x, pt.z, Math.round(sc / DS), edge + 0.5) && b.u >= edge + 0.5;
      if (ok && start === null) start = sc;
      if ((!ok || s + 1 > b.s1 + 1e-6) && start !== null) {
        const end = ok ? sc : sc - 1;
        if (end - start >= 4) checked.push({ ...b, s0: start, s1: end });
        start = null;
      }
    }
  }

  // --- Grandstands.
  const stands: Footprint[] = [];
  for (const e of osm) {
    if (e.tags.building !== 'grandstand') continue;
    const rings = ringsOf(e);
    if (!rings.length) continue;
    const ring = rings.reduce((a, b) => (b.length > a.length ? b : a));
    const flat = flatRing(ring);
    // Within reach, and clear of the track (edges walked every metre; no lap sample inside).
    let near = false, onTrack = false;
    for (let k = 0; k < flat.length && !onTrack; k += 2) {
      const ax = flat[k], az = flat[k + 1], bx = flat[(k + 2) % flat.length], bz = flat[(k + 3) % flat.length];
      const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
      for (let t = 0; t < m; t++) {
        const x = ax + ((bx - ax) * t) / m, z = az + ((bz - az) * t) / m;
        const j = field.at(x, z);
        if (j < 0) continue;
        near = true;
        if (!clearOf(x, z, j, edge + 1) || Math.hypot(road.x(j) - x, road.z(j) - z) < edge + 1) onTrack = true;
      }
    }
    const box = boxOf([flat]);
    for (const i of road.samplesInBox(box[0], box[1], box[2], box[3])) if (pointInRings([flat], road.x(i), road.z(i))) onTrack = true;
    if (!near || onTrack) continue;
    const t = e.tags;
    const height = Number(t.height) > 0 ? Number(t.height) : Number(t['building:levels']) > 0 ? Number(t['building:levels']) * 3.2 : 10;
    stands.push({ pts: flat.map(r1), height: r1(height), source: 'osm' });
  }
  const standS = (f: Footprint) => {
    let x = 0, z = 0;
    for (let k = 0; k < f.pts.length; k += 2) [x, z] = [x + f.pts[k], z + f.pts[k + 1]];
    x /= f.pts.length / 2;
    z /= f.pts.length / 2;
    const r = road.nearest(x, z, 400, proj);
    return r ? { s: wrapS(r.s), side: (r.u >= 0 ? 1 : -1) as Side } : null;
  };
  for (const rm of manual.remove ?? []) {
    if (rm.what !== 'stands') continue;
    for (let k = stands.length - 1; k >= 0; k--) {
      const at = standS(stands[k]);
      if (at && (rm.side === undefined || rm.side === at.side) && inRange(at.s, rm.s0, rm.s1)) stands.splice(k, 1);
    }
  }
  for (const m of manual.stands ?? []) stands.push({ pts: m.pts.map(r1), height: m.height, source: 'manual' });

  // --- Pit lane: the raceways named or tagged "pit", chained end to end.
  let pitLane: PitLane | undefined = manual.pitLane;
  if (!pitLane) {
    const pieces = osm.filter((e) => e.type === 'way' && e.tags.highway === 'raceway' && (PIT.test(e.tags.name ?? '') || PIT.test(e.tags.raceway ?? '') || PIT.test(e.tags.service ?? ''))).map((e) => local(e.geometry!));
    const chains: Pt[][] = [];
    const close2 = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1;
    const left = pieces.slice();
    while (left.length) {
      let ch = left.shift()!.slice();
      for (let grown = true; grown; ) {
        grown = false;
        for (let k = 0; k < left.length; k++) {
          const q = left[k];
          if (close2(ch[ch.length - 1], q[0])) ch = ch.concat(q.slice(1));
          else if (close2(ch[ch.length - 1], q[q.length - 1])) ch = ch.concat(q.slice().reverse().slice(1));
          else if (close2(ch[0], q[q.length - 1])) ch = q.slice(0, -1).concat(ch);
          else if (close2(ch[0], q[0])) ch = q.slice(1).reverse().concat(ch);
          else continue;
          left.splice(k, 1);
          grown = true;
          break;
        }
      }
      chains.push(ch);
    }
    const lengthOf = (ch: Pt[]) => ch.reduce((a, q, k) => (k ? a + Math.hypot(q[0] - ch[k - 1][0], q[1] - ch[k - 1][1]) : 0), 0);
    const ends = (ch: Pt[]) => [ch[0], ch[ch.length - 1]].map(([x, z]) => road.nearest(x, z, 60, { s: 0, u: 0, y: 0, h: 0, i: 0 }));
    // Candidates: both ends at the track, mostly off the track itself (some straights are named "… Pit Straight"),
    // oriented in the race direction (the exit less than a third of a lap after the entry).
    const candidates: { ch: Pt[]; a: RoadProjection; b: RoadProjection; span: number }[] = [];
    for (const ch0 of chains) {
      let [a, b] = ends(ch0);
      if (!a || !b || Math.abs(a.u) > 40 || Math.abs(b.u) > 40) continue;
      const off = ch0.filter(([x, z]) => Math.abs(road.nearest(x, z, 400, proj)?.u ?? 0) > p.width / 2).length;
      if (off < ch0.length / 2) continue;
      let ch = ch0;
      if (wrapS(b.s - a.s) > L / 2) {
        ch = ch0.slice().reverse();
        [a, b] = [b, a];
      }
      const span = wrapS(b.s - a.s);
      if (span < L / 3) candidates.push({ ch, a, b, span });
    }
    // The F1 pit lane runs past the start/finish line: prefer the chains that do, then the longest.
    const pastLine = (q: { a: RoadProjection; span: number }) => wrapS(-q.a.s) <= q.span;
    const best = candidates.sort((q, r) => Number(pastLine(r)) - Number(pastLine(q)) || lengthOf(r.ch) - lengthOf(q.ch))[0];
    if (best) {
      const { ch, a, b } = best;
      let sum = 0;
      for (const [x, z] of ch) {
        const r = road.nearest(x, z, 400, proj);
        if (r) sum += r.u;
      }
      pitLane = { entryS: r1(wrapS(a.s)), exitS: r1(wrapS(b.s)), centreline: simplify(ch, 0.3).map(([x, z]) => [r1(x), r1(z)] as Pt), side: sum >= 0 ? 1 : -1 };
    }
  }

  const data: TracksideData = {
    id: c.id,
    style,
    length: L,
    zones: zones
      .map((z) => ({ ...z, u0: r1(z.u0 + 0.049), u1: r1(z.u1 - 0.049) }))
      .filter((z) => z.u1 > z.u0)
      .sort((a, b) => a.s0 - b.s0 || a.side - b.side || a.u0 - b.u0),
    barriers: checked.map((b) => ({ ...b, s0: r1(b.s0), s1: r1(b.s1), u: r1(b.u) })).sort((a, b) => a.s0 - b.s0 || a.side - b.side || a.u - b.u),
    stands,
    pitLane,
  };
  const count = <T extends { source: TracksideSource }>(xs: T[]) => ({
    manual: xs.filter((x) => x.source === 'manual').length,
    osm: xs.filter((x) => x.source === 'osm').length,
    rule: xs.filter((x) => x.source === 'rule').length,
  });
  const pitLength = pitLane ? pitLane.centreline.reduce((a, q, k, ch) => (k ? a + Math.hypot(q[0] - ch[k - 1][0], q[1] - ch[k - 1][1]) : 0), 0) : 0;
  return {
    data,
    summary: {
      id: c.id,
      name: c.name,
      style,
      zones: count(data.zones),
      barriers: count(data.barriers),
      stands: stands.length,
      cover: covered.map((v, k) => (coverRows[k] ? v / coverRows[k] : 0)),
      pit: pitLane ? `${Math.round(pitLength)} m, s ${Math.round(pitLane.entryS)} → ${Math.round(pitLane.exitS)}` : '-',
      gz: 0,
    },
  };
}

// ---------------------------------------------------------------------------

function write(data: TracksideData): number {
  const text =
    `// Generated by scripts/build-trackside.ts: do not edit, write corrections in scripts/trackside/manual/${data.id}.json.\n` +
    `// Data © OpenStreetMap contributors, ODbL. Packed: see PackedTrackside in ../tracksideData.ts.\n\n` +
    `import type { PackedTrackside } from '../tracksideData';\n\n` +
    `const data: PackedTrackside = ${JSON.stringify(packTrackside(data))};\n\nexport default data;\n`;
  fs.writeFileSync(path.join(OUT_DIR, data.id + '.ts'), text);
  return zlib.gzipSync(text).length;
}

function writeIndex(): void {
  const ids = fs
    .readdirSync(OUT_DIR)
    .filter((f) => /^[a-z]{2}-\d{4}\.ts$/.test(f))
    .map((f) => f.slice(0, -3))
    .sort();
  const text =
    `// Generated by scripts/build-trackside.ts: one chunk per circuit, downloaded when it is picked.\n\n` +
    `import type { PackedTrackside } from '../tracksideData';\n\n` +
    `export const TRACKSIDE: Record<string, () => Promise<PackedTrackside>> = {\n` +
    ids.map((id) => `  '${id}': () => import('./${id}').then((m) => m.default),\n`).join('') +
    `};\n`;
  fs.writeFileSync(path.join(OUT_DIR, 'index.ts'), text);
}

const only = process.argv.slice(2);
fs.mkdirSync(OUT_DIR, { recursive: true });
const rows: Summary[] = [];
for (const c of CIRCUITS) {
  if (only.length && !only.includes(c.id)) continue;
  const t0 = Date.now();
  const { data, summary } = build(c);
  summary.gz = write(data);
  rows.push(summary);
  const src = (r: Record<TracksideSource, number>) => `${r.manual}/${r.osm}/${r.rule}`;
  console.log(
    `${c.id.padEnd(8)} ${c.name.slice(0, 22).padEnd(22)} ${summary.style.padEnd(7)} zones m/o/r ${src(summary.zones).padEnd(12)} barriers m/o/r ${src(summary.barriers).padEnd(10)} stands ${String(summary.stands).padEnd(3)} OSM ${summary.cover.map((v) => (v * 100).toFixed(0).padStart(3)).join(' /')} %  pit ${summary.pit.padEnd(24)} ${(summary.gz / 1024).toFixed(1)} KB gz  (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
  );
}
writeIndex();
if (rows.length > 1) {
  const gz = rows.map((r) => r.gz);
  console.log(`gzipped: min ${(Math.min(...gz) / 1024).toFixed(1)} KB, max ${(Math.max(...gz) / 1024).toFixed(1)} KB`);
  console.log('little from OSM (< 15 % of the trackside):', rows.filter((r) => r.cover[0] < 0.15).map((r) => r.id).join(', ') || 'none');
}
