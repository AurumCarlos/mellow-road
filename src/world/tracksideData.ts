import { isDesert } from './circuit';
import { KERB_TYPES, type KerbZone } from './kerbs';
import type { TracksideSpot } from './trackside';
import { TRACKSIDE } from './tracksides/index';

/**
 * What lines a real circuit, in track coordinates: `s` the arc length along
 * the lap from the start/finish line (m), `u` the distance from the
 * centreline on one side (m). Generated offline by scripts/build-trackside.ts
 * from OpenStreetMap, default rules and manual corrections, one file per
 * circuit loaded on demand (src/world/trackside/<id>.ts).
 *
 * Pure simulation data (no three, no DOM, nothing random): the physics, the
 * renderer and a future game server all read the same files.
 */

/** +1: left of the track, −1: right. */
export type Side = TracksideSpot['side'];
export type TracksideStyle = 'classic' | 'modern' | 'street';
export type Surface = 'tarmacRunoff' | 'paintedStripes' | 'grass' | 'gravel' | 'sand';
export type BarrierKind = 'wall' | 'guardRail' | 'tyres' | 'tecpro' | 'fence';
/** Where an item comes from; a manual correction beats OpenStreetMap, which beats the rules. */
export type TracksideSource = 'manual' | 'osm' | 'rule';

/**
 * A patch of ground beside the track: [s0, s1) along the lap, [u0, u1) away
 * from the centreline on `side` (both distances ≥ 0). Zones never overlap,
 * never wrap past the line (s0 < s1 ≤ length) and start at the outer edge of
 * the kerbs at the earliest: the track and kerbs are not zones.
 */
export interface SurfaceZone {
  s0: number;
  s1: number;
  side: Side;
  u0: number;
  u1: number;
  surface: Surface;
  source: TracksideSource;
}

/** A barrier running along the track at distance `u` (≥ 0) on `side`, from s0 to s1 (s0 < s1 ≤ length). */
export interface Barrier {
  s0: number;
  s1: number;
  side: Side;
  u: number;
  kind: BarrierKind;
  source: TracksideSource;
}

/** A grandstand: its footprint in world metres ([x0, z0, x1, z1, …], circuit frame) and its height (m). */
export interface Footprint {
  pts: number[];
  height: number;
  source: TracksideSource;
}

/**
 * Where the pit lane comes from: a manual correction, an OpenStreetMap line named or tagged as a pit lane, or
 * unnamed OpenStreetMap lines recognised by their shape alone (to be checked by eye).
 */
export type PitLaneSource = 'manual' | 'osm' | 'osm-shape';

/** The pit lane, from where it leaves the track (entryS) to where it joins it again (exitS, may wrap past the line). */
export interface PitLane {
  entryS: number;
  exitS: number;
  /** World points [x, z] in the race direction. */
  centreline: [number, number][];
  /** Side of the track the pit lane runs along. */
  side: Side;
  /** Stretch of the pit boxes, when known. */
  boxS?: [number, number];
  source: PitLaneSource;
}

export interface TracksideData {
  /** Circuit id, e.g. 'it-1922'. */
  id: string;
  style: TracksideStyle;
  /** Lap length of the centreline the data was projected on (m); s stays in [0, length). */
  length: number;
  /** Surfaces on the ground, sorted by s0. */
  zones: SurfaceZone[];
  /** Barriers (with collisions), sorted by s0. */
  barriers: Barrier[];
  stands: Footprint[];
  pitLane?: PitLane;
  /**
   * Kerbs laid by hand over the default rules (standard at the inside of
   * corners, flat painted at the outside): other types, sausages. Manual
   * corrections only, sorted by s0; absent where there are none.
   */
  kerbs?: KerbZone[];
}

// Packed form, as written in the generated files: tuples, with indices into these lists.
export const SURFACES: readonly Surface[] = ['tarmacRunoff', 'paintedStripes', 'grass', 'gravel', 'sand'];
export const BARRIER_KINDS: readonly BarrierKind[] = ['wall', 'guardRail', 'tyres', 'tecpro', 'fence'];
export const SOURCES: readonly TracksideSource[] = ['manual', 'osm', 'rule'];

export interface PackedTrackside {
  id: string;
  style: TracksideStyle;
  length: number;
  /** [s0, s1, side, u0, u1, surface, source] */
  zones: number[][];
  /** [s0, s1, side, u, kind, source] */
  barriers: number[][];
  /** [height, source, x0, z0, x1, z1, …] */
  stands: number[][];
  /** source: absent in the files written before it existed, which all came from OSM names. */
  pitLane?: { entryS: number; exitS: number; side: Side; boxS?: [number, number]; source?: PitLaneSource; centreline: number[] };
  /** [s0, s1, side, type (index in KERB_TYPES)]; absent when none. */
  kerbs?: number[][];
}

const side = (v: number): Side => (v < 0 ? -1 : 1);

export function unpackTrackside(p: PackedTrackside): TracksideData {
  const data: TracksideData = {
    id: p.id,
    style: p.style,
    length: p.length,
    zones: p.zones.map(([s0, s1, sd, u0, u1, f, src]) => ({ s0, s1, side: side(sd), u0, u1, surface: SURFACES[f], source: SOURCES[src] })),
    barriers: p.barriers.map(([s0, s1, sd, u, k, src]) => ({ s0, s1, side: side(sd), u, kind: BARRIER_KINDS[k], source: SOURCES[src] })),
    stands: p.stands.map(([height, src, ...pts]) => ({ pts, height, source: SOURCES[src] })),
  };
  if (p.pitLane) {
    const { centreline, ...rest } = p.pitLane;
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < centreline.length; i += 2) pts.push([centreline[i], centreline[i + 1]]);
    data.pitLane = { ...rest, source: rest.source ?? 'osm', centreline: pts };
  }
  if (p.kerbs) data.kerbs = p.kerbs.map(([s0, s1, sd, k]) => ({ s0, s1, side: side(sd), type: KERB_TYPES[k] }));
  return data;
}

export function packTrackside(d: TracksideData): PackedTrackside {
  const p: PackedTrackside = {
    id: d.id,
    style: d.style,
    length: d.length,
    zones: d.zones.map((z) => [z.s0, z.s1, z.side, z.u0, z.u1, SURFACES.indexOf(z.surface), SOURCES.indexOf(z.source)]),
    barriers: d.barriers.map((b) => [b.s0, b.s1, b.side, b.u, BARRIER_KINDS.indexOf(b.kind), SOURCES.indexOf(b.source)]),
    stands: d.stands.map((f) => [f.height, SOURCES.indexOf(f.source), ...f.pts]),
  };
  if (d.pitLane) p.pitLane = { ...d.pitLane, centreline: d.pitLane.centreline.flat() };
  if (d.kerbs?.length) p.kerbs = d.kerbs.map((k) => [k.s0, k.s1, k.side, KERB_TYPES.indexOf(k.type)]);
  return p;
}

// ---------------------------------------------------------------------------
// Lookups, indexed by s.

/** Length of the index cells along the lap (m). */
const CELL = 10;

interface Index {
  cells: number;
  zones: SurfaceZone[][];
  barriers: Barrier[][];
}

const indices = new WeakMap<TracksideData, Index>();

/** Puts each item in every cell its [s0, s1) span touches. */
function bucket<T extends { s0: number; s1: number }>(items: T[], cells: number): T[][] {
  const out: T[][] = Array.from({ length: cells }, () => []);
  for (const it of items) {
    const a = Math.max(0, Math.floor(it.s0 / CELL));
    const b = Math.min(cells - 1, Math.floor(it.s1 / CELL));
    for (let c = a; c <= b; c++) out[c].push(it);
  }
  return out;
}

function indexOf(data: TracksideData): Index {
  let ix = indices.get(data);
  if (!ix) {
    const cells = Math.max(1, Math.ceil(data.length / CELL));
    ix = { cells, zones: bucket(data.zones, cells), barriers: bucket(data.barriers, cells) };
    indices.set(data, ix);
  }
  return ix;
}

const wrapS = (data: TracksideData, s: number): number => ((s % data.length) + data.length) % data.length;

/**
 * Ground at (s, u) (u signed, + = left), or null where no zone says
 * (the track and kerbs, or beyond the data: the caller's default).
 * s may be any arc length: laps are wrapped.
 */
export function surfaceAt(data: TracksideData, s: number, u: number): Surface | null {
  return zoneAt(data, s, u)?.surface ?? null;
}

/** The zone at (s, u) (u signed), or null: surfaceAt with where it comes from. */
export function zoneAt(data: TracksideData, s: number, u: number): SurfaceZone | null {
  const ix = indexOf(data);
  const w = wrapS(data, s);
  const sd = side(u);
  const a = Math.abs(u);
  for (const z of ix.zones[Math.min(ix.cells - 1, Math.floor(w / CELL))]) {
    if (z.side === sd && w >= z.s0 && w < z.s1 && a >= z.u0 && a < z.u1) return z;
  }
  return null;
}

/**
 * The ground beyond the kerbs where no zone says: the circuit's landscape,
 * grass or (in the desert) sand. Null on street circuits, whose pavements
 * keep the road's own shoulder.
 */
export function baseSurface(data: TracksideData): Surface | null {
  if (data.style === 'street') return null;
  return isDesert(data.id) ? 'sand' : 'grass';
}

/**
 * Barriers whose span comes within `reach` metres of arc length s (wrapped),
 * on both sides, each once. Collects into `out` (cleared first).
 */
export function barriersNear(data: TracksideData, s: number, reach = 10, out: Barrier[] = []): Barrier[] {
  const ix = indexOf(data);
  out.length = 0;
  const w = wrapS(data, s);
  // The window [w − reach, w + reach], cut where it wraps past the line.
  for (const shift of [-data.length, 0, data.length]) {
    const a = Math.max(0, w - reach + shift);
    const b = Math.min(data.length, w + reach + shift);
    if (a > b) continue;
    for (let c = Math.floor(a / CELL); c <= Math.min(ix.cells - 1, Math.floor(b / CELL)); c++) {
      for (const bar of ix.barriers[c]) if (b >= bar.s0 && a <= bar.s1 && !out.includes(bar)) out.push(bar);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Loading.

const pending = new Map<string, Promise<TracksideData>>();
const loaded = new Map<string, TracksideData>();

/**
 * Starts (or reuses) the download of a circuit's trackside data; null when
 * the circuit has none. Each circuit is a separate chunk, fetched only when
 * that circuit is picked (the menu starts it as soon as a circuit is chosen).
 */
export function loadTrackside(id: string): Promise<TracksideData> | null {
  const load = TRACKSIDE[id];
  if (!load) return null;
  let p = pending.get(id);
  if (!p) {
    p = load().then((packed) => {
      const data = unpackTrackside(packed);
      loaded.set(id, data);
      return data;
    });
    pending.set(id, p);
  }
  return p;
}

/** The circuit's trackside data if it has already been downloaded, else null. */
export function loadedTrackside(id: string): TracksideData | null {
  return loaded.get(id) ?? null;
}
