import * as THREE from 'three';
import { hash1, mulberry32 } from '../core/rng';
import { coloured, GeomBuilder, mergeColoured } from './geom';
import { DS, type RoadPath, type RoadProjection } from './road';
import type { Terrain } from './terrain';

/**
 * Real surroundings of a street circuit, from OpenStreetMap (see
 * scripts/build-city.cjs). Flat arrays in the circuit's local frame.
 */
export interface CityData {
  /** [height, x0, z0, x1, z1, …] building footprints. */
  buildings: number[][];
  /** Road tunnels near the track (polylines): where the track runs through one, it gets a roof. */
  tunnels: number[][];
  pools: number[][];
  /** [width, x0, z0, …] piers and breakwaters: centrelines, or outlines when the width is 0. */
  piers: number[][];
  /** [x0, z0, x1, z1, …] individual trees (palms). */
  trees: number[];
  /** Coastline pieces (polylines, land on their left, sea on their right). */
  coast: number[][];
}

/** City scenery loaded on demand, so its data is only downloaded for that circuit. */
export const CITIES: Record<string, () => Promise<CityData>> = {
  'mc-1929': () => import('./city/monaco').then((m) => m.MONACO),
};

const loaded = new Map<string, CityData>();
const pending = new Map<string, Promise<CityData>>();

/** Starts (or reuses) the download of a circuit's city; null when it has none. */
export function loadCity(id: string): Promise<CityData> | null {
  const load = CITIES[id];
  if (!load) return null;
  let p = pending.get(id);
  if (!p) {
    p = load().then((d) => {
      loaded.set(id, d);
      return d;
    });
    pending.set(id, p);
  }
  return p;
}

/** The city if it has already been downloaded (preloaded from the menu). */
export function loadedCity(id: string): CityData | null {
  return loaded.get(id) ?? null;
}

/**
 * Sea test from the coastline: true at sea, false on land, null when no
 * coastline is within 150 m (the elevation data decides there). The side
 * of the nearest coastline segment tells: OSM keeps the sea on its right.
 */
export function seaTest(coast: number[][]): (x: number, z: number) => boolean | null {
  const CELL = 50;
  const grid = new Map<string, [number, number, number, number][]>();
  for (const line of coast) {
    for (let k = 0; k + 3 < line.length; k += 2) {
      const seg: [number, number, number, number] = [line[k], line[k + 1], line[k + 2], line[k + 3]];
      const x0 = Math.floor(Math.min(seg[0], seg[2]) / CELL), x1 = Math.floor(Math.max(seg[0], seg[2]) / CELL);
      const z0 = Math.floor(Math.min(seg[1], seg[3]) / CELL), z1 = Math.floor(Math.max(seg[1], seg[3]) / CELL);
      for (let i = x0; i <= x1; i++) {
        for (let j = z0; j <= z1; j++) {
          const key = `${i},${j}`;
          let c = grid.get(key);
          if (!c) grid.set(key, (c = []));
          c.push(seg);
        }
      }
    }
  }
  return (x, z) => {
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    let best = 150 * 150;
    let sea: boolean | null = null;
    for (let i = ci - 3; i <= ci + 3; i++) {
      for (let j = cj - 3; j <= cj + 3; j++) {
        for (const [ax, az, bx, bz] of grid.get(`${i},${j}`) ?? []) {
          const dx = bx - ax, dz = bz - az;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
          const d2 = (ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2;
          if (d2 < best) {
            best = d2;
            // x = east, z = south: a positive cross product is on the right of the way.
            sea = dx * (z - az) - dz * (x - ax) > 0;
          }
        }
      }
    }
    return sea;
  };
}

/** Façade colours of the Riviera: creams, ochres, salmon, pale yellow, white. */
const FACADES = [0xe9dcc0, 0xdcb98e, 0xdea893, 0xeadca4, 0xefe9de, 0xd8c8a8, 0xe6c7a2, 0xcfd2c8];
const ROOF_FLAT = 0xa7a49d;
const ROOF_TILE = 0xb3644a;
const FLOOR = 3.2;
/** Clearance kept between a covered track and the buildings above it (m). */
const TUNNEL_ROOF = 6.5;

/** Distance from a point to a polyline. */
function polyDist(x: number, z: number, p: number[], from = 0): { d: number; dx: number; dz: number } {
  let best = { d: Infinity, dx: 0, dz: 0 };
  for (let i = from; i + 3 < p.length; i += 2) {
    const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az;
    const L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
    const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
    if (d < best.d) best = { d, dx, dz };
  }
  return best;
}

function inside(x: number, z: number, ring: number[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const [xi, zi, xj, zj] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/**
 * Lap samples where the track runs inside a road tunnel: a tunnel way
 * running alongside (within 6 m, roughly parallel). Short gaps are bridged
 * and runs under 50 m dropped.
 */
export function coveredSamples(road: RoadPath, tunnels: number[][]): Uint8Array {
  const n = road.loop!.n;
  const cov = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const h = road.h(i);
    const fx = Math.sin(h), fz = Math.cos(h);
    for (const t of tunnels) {
      const { d, dx, dz } = polyDist(road.x(i), road.z(i), t);
      if (d < 6 && Math.abs(fx * dx + fz * dz) / (Math.hypot(dx, dz) || 1) > 0.8) {
        cov[i] = 1;
        break;
      }
    }
  }
  const runs = (v: number, max: number) => {
    for (let i = 0; i < n; i++) {
      if (cov[i] !== v || cov[(i - 1 + n) % n] === v) continue;
      let len = 0;
      while (len < n && cov[(i + len) % n] === v) len++;
      if (len < max) for (let k = 0; k < len; k++) cov[(i + k) % n] = 1 - v;
    }
  };
  runs(0, 10);
  runs(1, 25);
  return cov;
}

/** A low palm: slim trunk and a crown of drooping fronds (built once, instanced). */
function palmGeometry(): THREE.BufferGeometry {
  const parts = [coloured(new THREE.CylinderGeometry(0.16, 0.24, 7, 5).translate(0, 3.5, 0), 0x8a6e52)];
  for (let k = 0; k < 7; k++) {
    const leaf = new THREE.ConeGeometry(0.45, 3.4, 3).rotateZ(Math.PI / 2 + 0.45).translate(1.5, 6.6, 0).rotateY((k / 7) * Math.PI * 2);
    parts.push(coloured(leaf, 0xffffff));
  }
  return mergeColoured(parts);
}

/**
 * Builds buildings, the tunnel roof, pools, piers, moored yachts and palms.
 *
 * @param keepOut where nothing may stand besides the track (the pit lane and its garages): true when (x, z) is within `margin` of it
 */
export function buildCity(
  road: RoadPath,
  terrain: Terrain,
  data: CityData,
  mat: THREE.Material,
  shadows: boolean,
  keepOut: (x: number, z: number, margin: number) => boolean = () => false,
): { group: THREE.Group; dispose(): void } {
  const group = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const disposables: { dispose(): void }[] = [];
  const water = terrain.water;
  const hw = road.halfWidth;
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  const cov = coveredSamples(road, data.tunnels);
  const n = road.loop!.n;
  const at = (x: number, z: number) => road.nearest(x, z, hw + 30, proj);

  // Geometry is bucketed in 200 m cells so the renderer can cull it.
  const cells = new Map<string, GeomBuilder>();
  const cell = (x: number, z: number) => {
    const key = `${Math.floor(x / 200)},${Math.floor(z / 200)}`;
    let g = cells.get(key);
    if (!g) cells.set(key, (g = new GeomBuilder()));
    return g;
  };

  // --- Tunnel: walls, roof and a line of lamps over each covered run. ---
  const lamps = new GeomBuilder();
  for (let i = 0; i < n; i++) {
    if (!cov[i]) continue;
    const g = cell(road.x(i), road.z(i));
    const p = (j: number, u: number, dy: number) => {
      const q = road.toWorld(j * DS, u);
      return [q.x, road.y(j) + dy, q.z];
    };
    const W = hw + 0.4;
    const wallC = 0x9b958a;
    // Inner faces of the walls, the ceiling seen from below and the roof seen from above.
    // (GeomBuilder.quad faces (c − a) × (b − a): bottom-first walls face −u, top-first +u.)
    g.quad(p(i, W, -0.5), p(i, W, TUNNEL_ROOF), p(i + 1, W, -0.5), p(i + 1, W, TUNNEL_ROOF), wallC);
    g.quad(p(i, -W, TUNNEL_ROOF), p(i, -W, -0.5), p(i + 1, -W, TUNNEL_ROOF), p(i + 1, -W, -0.5), wallC);
    g.quad(p(i, W, TUNNEL_ROOF), p(i, -W, TUNNEL_ROOF), p(i + 1, W, TUNNEL_ROOF), p(i + 1, -W, TUNNEL_ROOF), 0x5f5b55);
    g.quad(p(i, -W - 1, TUNNEL_ROOF + 0.8), p(i, W + 1, TUNNEL_ROOF + 0.8), p(i + 1, -W - 1, TUNNEL_ROOF + 0.8), p(i + 1, W + 1, TUNNEL_ROOF + 0.8), 0x8d8a83);
    // Outer faces, down to the ground.
    g.quad(p(i, W + 1, TUNNEL_ROOF + 0.8), p(i, W + 1, -2), p(i + 1, W + 1, TUNNEL_ROOF + 0.8), p(i + 1, W + 1, -2), FACADES[0]);
    g.quad(p(i, -W - 1, -2), p(i, -W - 1, TUNNEL_ROOF + 0.8), p(i + 1, -W - 1, -2), p(i + 1, -W - 1, TUNNEL_ROOF + 0.8), FACADES[0]);
    if (i % 5 === 0) {
      const a = p(i, 0, TUNNEL_ROOF - 0.15);
      lamps.box(a[0], a[1], a[2], 0.5, 0.15, 0.5, 0xfff0c8);
    }
  }

  // --- A hotel over each tunnel mouth (Monaco: the Fairmont), the road disappearing beneath it. ---
  for (let a = 0; a < n; a++) {
    if (!cov[a] || cov[(a - 1 + n) % n]) continue;
    let len = 0;
    while (len < n && cov[(a + len) % n]) len++;
    const j0 = a - 8;
    const j1 = a + Math.min(70, Math.floor(len * 0.45));
    const W1 = hw + 1.4;
    // Wider towards the sea, the lower side.
    const probe = road.toWorld((a + 20) * DS, 40), probe2 = road.toWorld((a + 20) * DS, -40);
    const seaLeft = terrain.heightAt(probe.x, probe.z) < terrain.heightAt(probe2.x, probe2.z);
    let roofY = -Infinity;
    for (let j = j0; j <= j1; j++) roofY = Math.max(roofY, road.y(j));
    const base = roofY + TUNNEL_ROOF + 0.8;
    const top = base + 24;
    /** How far the hotel can reach on one side of sample j before meeting another part of the track. */
    const reach = (j: number, side: 1 | -1, want: number) => {
      let ok = W1;
      for (let u = W1 + 2; u <= W1 + want; u += 2) {
        const q = road.toWorld(j * DS, side * u);
        const r = hw + 3;
        if (road.samplesInBox(q.x - r, q.z - r, q.x + r, q.z + r).some((i) => road.separate(i, j) && Math.hypot(road.x(i) - q.x, road.z(i) - q.z) < r)) break;
        ok = u;
      }
      return ok;
    };
    const P = (j: number, u: number, y: number) => {
      const q = road.toWorld(j * DS, u);
      return [q.x, y, q.z];
    };
    const ground = (j: number, u: number) => {
      const q = road.toWorld(j * DS, u);
      return terrain.heightAt(q.x, q.z) - 1;
    };
    const facade = new THREE.Color(0xe9e2d2);
    const windows = facade.clone().multiplyScalar(0.6).lerp(new THREE.Color(0x6c7e8c), 0.25);
    /** Wall from y0 to y1 in floor bands: windows from the hotel's first floor up. */
    const bands = (y0: number, y1: number): [number, number, THREE.Color][] => {
      const out: [number, number, THREE.Color][] = [];
      let y = y0;
      if (base > y0) out.push([y0, (y = base), facade]);
      while (y + FLOOR <= y1) {
        out.push([y, y + 1.4, windows], [y + 1.4, y + FLOOR, facade]);
        y += FLOOR;
      }
      if (y < y1) out.push([y, y1, facade]);
      return out;
    };
    const extL: number[] = [], extR: number[] = [];
    for (let j = j0; j <= j1; j++) {
      extL.push(reach(j, 1, seaLeft ? 28 : 10));
      extR.push(-reach(j, -1, seaLeft ? 10 : 28));
    }
    for (let j = j0; j < j1; j++) {
      const k = j - j0;
      const L = extL[k], R = extR[k];
      const g = cell(road.x(j), road.z(j));
      g.quad(P(j, R, top), P(j, L, top), P(j + 1, R, top), P(j + 1, L, top), ROOF_FLAT);
      // Outer walls down to the ground, in floor bands.
      for (const [y0, y1, col] of bands(Math.min(ground(j, L), base), top)) g.quad(P(j, L, y1), P(j, L, y0), P(j + 1, L, y1), P(j + 1, L, y0), col);
      for (const [y0, y1, col] of bands(Math.min(ground(j, R), base), top)) g.quad(P(j, R, y0), P(j, R, y1), P(j + 1, R, y0), P(j + 1, R, y1), col);
      // Closed from below: the overhang in front of the mouth, and above the tunnel roof as the road dips.
      g.quad(P(j, W1, base), P(j, -W1, base), P(j + 1, W1, base), P(j + 1, -W1, base), 0x8d8a83);
      if (cov[((j % n) + n) % n]) {
        // Tunnel sides up to the hotel's floor.
        const rt = road.y(j) + TUNNEL_ROOF + 0.8, rt1 = road.y(j + 1) + TUNNEL_ROOF + 0.8;
        g.quad(P(j, W1, base), P(j, W1, rt), P(j + 1, W1, base), P(j + 1, W1, rt1), 0x8d8a83);
        g.quad(P(j, -W1, rt), P(j, -W1, base), P(j + 1, -W1, rt1), P(j + 1, -W1, base), 0x8d8a83);
      }
    }
    // Front façade facing the approaching cars: above the opening, and down to the ground beside it.
    const L0 = extL[0], R0 = extR[0];
    const g0 = cell(road.x(j0), road.z(j0));
    for (const [u0, u1, y0] of [
      [-W1, W1, base],
      [W1, L0, Math.min(ground(j0, (W1 + L0) / 2), base)],
      [R0, -W1, Math.min(ground(j0, (R0 - W1) / 2), base)],
    ]) {
      if (u1 - u0 < 0.5) continue;
      for (const [ya, yb, col] of bands(y0, top)) g0.quad(P(j0, u1, yb), P(j0, u0, yb), P(j0, u1, ya), P(j0, u0, ya), col);
    }
    // Above the tunnel mouth, up to the hotel's floor.
    const mouth = road.y(a) + TUNNEL_ROOF + 0.8;
    if (base > mouth) cell(road.x(a), road.z(a)).quad(P(a, W1, base), P(a, -W1, base), P(a, W1, mouth), P(a, -W1, mouth), facade);
    // Back wall, where the hotel ends over the tunnel.
    const gB = cell(road.x(j1), road.z(j1));
    gB.quad(P(j1, extR[j1 - j0], top), P(j1, extL[j1 - j0], top), P(j1, extR[j1 - j0], base - 6), P(j1, extL[j1 - j0], base - 6), facade);
  }

  // --- Buildings. ---
  const c = new THREE.Color();
  for (const b of data.buildings) {
    const height = b[0];
    const ring: number[] = b.slice(1);
    const m = ring.length / 2;
    let gMin = Infinity, gMax = -Infinity, roofMin = -Infinity, blocked = false;
    let area = 0;
    for (let k = 0; k < m; k++) {
      const x = ring[2 * k], z = ring[2 * k + 1];
      const g = terrain.heightAt(x, z);
      gMin = Math.min(gMin, g);
      gMax = Math.max(gMax, g);
      const pr = at(x, z);
      if (pr && Math.abs(pr.u) < hw + 0.5) {
        // Over the track: only allowed where the track is in a tunnel, and then above its roof.
        if (cov[((pr.i % n) + n) % n]) roofMin = Math.max(roofMin, pr.y + TUNNEL_ROOF + 0.8);
        else blocked = true;
      }
      const x1 = ring[(2 * k + 2) % ring.length], z1 = ring[(2 * k + 3) % ring.length];
      area += x * z1 - x1 * z;
      // Never over the pit lane: its outline walked every 2 m.
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x, z1 - z) / 2));
      for (let t = 0; t < steps && !blocked; t++) blocked = keepOut(x + ((x1 - x) * t) / steps, z + ((z1 - z) * t) / steps, 0.5);
    }
    if (blocked) continue;
    // Walls need a clockwise ring (in x–z) to face outwards with GeomBuilder's winding.
    if (area > 0) {
      const r = [];
      for (let k = m - 1; k >= 0; k--) r.push(ring[2 * k], ring[2 * k + 1]);
      ring.splice(0, ring.length, ...r);
    }
    const base = Math.max(gMin - 1.5, roofMin);
    const top = Math.max(gMax, roofMin) + height;
    const seed = Math.round(ring[0] * 7 + ring[1] * 13);
    const facade = new THREE.Color(FACADES[Math.floor(hash1(seed, 1) * FACADES.length)]);
    // Windows: the façade in shade, with a hint of sky blue.
    const windows = facade.clone().multiplyScalar(0.6).lerp(new THREE.Color(0x6c7e8c), 0.25);
    const g = cell(ring[0], ring[1]);
    // Façade in floor bands: wall, then a strip of windows, up to a dozen floors.
    const floors = Math.min(12, Math.floor((top - Math.max(base, gMax)) / FLOOR));
    const levels: [number, number, THREE.Color][] = [];
    let y = base;
    const ground = Math.max(base, gMax) + 0.9;
    levels.push([y, ground, facade]);
    y = ground;
    for (let f = 0; f < floors; f++) {
      levels.push([y, y + 1.4, windows]);
      levels.push([y + 1.4, y + FLOOR, facade]);
      y += FLOOR;
    }
    if (y < top) levels.push([y, top, facade]);
    for (let k = 0; k < m; k++) {
      const x0 = ring[2 * k], z0 = ring[2 * k + 1];
      const x1 = ring[(2 * k + 2) % ring.length], z1 = ring[(2 * k + 3) % ring.length];
      for (const [y0, y1, col] of levels) g.quad([x0, y1, z0], [x1, y1, z1], [x0, y0, z0], [x1, y0, z1], col);
    }
    const contour = [];
    for (let k = 0; k < m; k++) contour.push(new THREE.Vector2(ring[2 * k], ring[2 * k + 1]));
    const roof = height < 12 ? ROOF_TILE : ROOF_FLAT;
    c.setHex(roof).multiplyScalar(0.92 + hash1(seed, 2) * 0.16);
    for (const [a, bb, cc] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      const A = [contour[a].x, top, contour[a].y], B = [contour[bb].x, top, contour[bb].y], C = [contour[cc].x, top, contour[cc].y];
      // Face up whatever the triangulation's winding.
      const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      if (up > 0) g.tri(A, B, C, c);
      else g.tri(A, C, B, c);
    }
  }

  // --- Swimming pools: water in a light stone rim. ---
  for (const ring of data.pools) {
    let gMax = -Infinity;
    for (let k = 0; k < ring.length; k += 2) gMax = Math.max(gMax, terrain.heightAt(ring[k], ring[k + 1]));
    const contour = [];
    for (let k = 0; k < ring.length; k += 2) contour.push(new THREE.Vector2(ring[k], ring[k + 1]));
    const g = cell(ring[0], ring[1]);
    for (const [a, b, cc] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      const A = [contour[a].x, gMax + 0.12, contour[a].y], B = [contour[b].x, gMax + 0.12, contour[b].y], C = [contour[cc].x, gMax + 0.12, contour[cc].y];
      const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      if (up > 0) g.tri(A, B, C, 0x3fa7c9);
      else g.tri(A, C, B, 0x3fa7c9);
    }
  }

  // --- Piers and breakwaters: decks just above the water. ---
  // Width 0 marks a pier drawn as an area: its outline is a closed ring.
  const quay = water === -Infinity ? 0 : water;
  const areas = data.piers.filter((p) => p[0] === 0).map((p) => p.slice(1));
  /** Segments [x0, z0, x1, z1] along a pier: its centreline, or its outline closed. */
  const segments = (pier: number[]) => {
    const pts = pier.slice(1);
    if (pier[0] === 0) pts.push(pts[0], pts[1]);
    const out: number[][] = [];
    for (let k = 0; k + 3 < pts.length; k += 2) out.push([pts[k], pts[k + 1], pts[k + 2], pts[k + 3]]);
    return out;
  };
  for (const pier of data.piers) {
    const w = pier[0];
    const deck = quay + (w > 5 ? 2.2 : 1.2);
    const col = w > 5 ? 0x8f8b84 : 0xb9b3a6;
    const g = cell(pier[1], pier[2]);
    if (w === 0) {
      const contour = [];
      for (let k = 1; k < pier.length; k += 2) contour.push(new THREE.Vector2(pier[k], pier[k + 1]));
      for (const [a, b, cc] of THREE.ShapeUtils.triangulateShape(contour, [])) {
        const A = [contour[a].x, deck, contour[a].y], B = [contour[b].x, deck, contour[b].y], C = [contour[cc].x, deck, contour[cc].y];
        const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
        if (up > 0) g.tri(A, B, C, col);
        else g.tri(A, C, B, col);
      }
      // Sides, drawn both ways round (the ring's winding is unknown).
      for (const [x0, z0, x1, z1] of segments(pier)) {
        g.quad([x0, deck, z0], [x1, deck, z1], [x0, quay - 1, z0], [x1, quay - 1, z1], 0x77736c);
        g.quad([x1, deck, z1], [x0, deck, z0], [x1, quay - 1, z1], [x0, quay - 1, z0], 0x77736c);
      }
      continue;
    }
    for (const [x0, z0, x1, z1] of segments(pier)) {
      const L = Math.hypot(x1 - x0, z1 - z0) || 1;
      const lx = ((z1 - z0) / L) * (w / 2), lz = (-(x1 - x0) / L) * (w / 2);
      g.quad([x0 - lx, deck, z0 - lz], [x0 + lx, deck, z0 + lz], [x1 - lx, deck, z1 - lz], [x1 + lx, deck, z1 + lz], col);
      g.quad([x0 + lx, deck, z0 + lz], [x0 + lx, quay - 1, z0 + lz], [x1 + lx, deck, z1 + lz], [x1 + lx, quay - 1, z1 + lz], 0x77736c);
      g.quad([x0 - lx, quay - 1, z0 - lz], [x0 - lx, deck, z0 - lz], [x1 - lx, quay - 1, z1 - lz], [x1 - lx, deck, z1 - lz], 0x77736c);
    }
  }

  // --- Yachts moored stern-to along the pontoons and the quays, wherever there is open water. ---
  const rng = mulberry32(1929);
  /** A motor yacht (or, one in three, a sailing yacht with its mast), bow along (fx, fz). */
  const yacht = (px: number, pz: number, fx: number, fz: number, len: number) => {
    const g = cell(px, pz);
    const box = (along: number, across: number, y0: number, y1: number, shift: number, col: number) => {
      const cx = px + fx * shift, cz = pz + fz * shift;
      const A = along / 2, B = across / 2;
      const pt = (a: number, b: number, y: number) => [cx + fx * a + fz * b, y, cz + fz * a - fx * b];
      g.quad(pt(-A, -B, y1), pt(-A, B, y1), pt(A, -B, y1), pt(A, B, y1), col);
      g.quad(pt(A, -B, y1), pt(A, B, y1), pt(A, -B, y0), pt(A, B, y0), col);
      g.quad(pt(-A, B, y1), pt(-A, -B, y1), pt(-A, B, y0), pt(-A, -B, y0), col);
      g.quad(pt(-A, -B, y1), pt(A, -B, y1), pt(-A, -B, y0), pt(A, -B, y0), col);
      g.quad(pt(A, B, y1), pt(-A, B, y1), pt(A, B, y0), pt(-A, B, y0), col);
    };
    // Hull with a dark waterline, then decks stacked by size (Monaco's superyachts reach three).
    const deck = water + 1.2 + len * 0.045;
    box(len, len * 0.24, water - 0.4, water + 0.5, 0, 0x2b3440);
    box(len, len * 0.24, water + 0.5, deck, 0, 0xf4f3ef);
    if (rng() < 0.3 && len < 30) {
      box(len * 0.3, len * 0.16, deck, deck + 1, -len * 0.15, 0xe2e4e6);
      box(0.25, 0.25, deck, deck + len * 0.9, len * 0.08, 0xd9dadc);
      return;
    }
    box(len * 0.6, len * 0.2, deck, deck + 2.2, -len * 0.06, 0xe9eaec);
    box(len * 0.58, len * 0.205, deck + 0.9, deck + 1.6, -len * 0.06, 0x2f3a44);
    if (len > 26) box(len * 0.4, len * 0.17, deck + 2.2, deck + 4.2, -len * 0.1, 0xf1f1ef);
    if (len > 38) box(len * 0.22, len * 0.13, deck + 4.2, deck + 6, -len * 0.14, 0xe2e4e6);
  };
  if (water !== -Infinity) {
    const wet = (x: number, z: number) => terrain.heightAt(x, z) <= water + 0.05 && !areas.some((r) => inside(x, z, r));
    /** Moors a yacht off (x, z), stern first, bow towards (ox, oz), if it floats clear of the track. */
    const moor = (x: number, z: number, ox: number, oz: number, gap: number) => {
      const len = 18 + rng() * rng() * 34;
      const off = gap + len / 2;
      const px = x + ox * off, pz = z + oz * off;
      if (!wet(px, pz) || !wet(px + ox * len * 0.5, pz + oz * len * 0.5) || !wet(px - ox * len * 0.45, pz - oz * len * 0.45)) return;
      const pr = at(px, pz);
      if (pr && Math.abs(pr.u) < hw + 6) return;
      if (keepOut(px, pz, len / 2 + 2)) return;
      yacht(px, pz, ox, oz, len);
    };
    for (const pier of data.piers) {
      if (pier[0] > 5) continue;
      for (const [x0, z0, x1, z1] of segments(pier)) {
        const L = Math.hypot(x1 - x0, z1 - z0);
        if (L < 6) continue;
        const dx = (x1 - x0) / L, dz = (z1 - z0) / L;
        for (let t = 4; t < L - 2; t += 7 + rng() * 4) {
          for (const side of [1, -1]) if (rng() > 0.3) moor(x0 + dx * t, z0 + dz * t, dz * side, -dx * side, pier[0] / 2 + 1);
        }
      }
    }
    // Along the quays near the track (Quai Albert Ier, the pool): sea on the right of each coastline way.
    for (const line of data.coast) {
      for (let k = 0; k + 3 < line.length; k += 2) {
        const x0 = line[k], z0 = line[k + 1], x1 = line[k + 2], z1 = line[k + 3];
        const L = Math.hypot(x1 - x0, z1 - z0);
        if (L < 6) continue;
        const dx = (x1 - x0) / L, dz = (z1 - z0) / L;
        for (let t = 3; t < L - 3; t += 8 + rng() * 3) {
          const x = x0 + dx * t, z = z0 + dz * t;
          // Only quays within sight of the track (120 m).
          if (!road.nearest(x, z, 120, proj) || rng() < 0.25) continue;
          moor(x, z, -dz, dx, 1.5);
        }
      }
    }
  }

  for (const g of [...cells.values(), lamps]) {
    if (g.empty) continue;
    const geo = g.build();
    geos.push(geo);
    const mesh = new THREE.Mesh(geo, g === lamps ? LAMP : mat);
    mesh.castShadow = shadows && g !== lamps;
    mesh.receiveShadow = shadows;
    group.add(mesh);
  }

  // --- Palms where OSM has trees, away from the track. ---
  const palm = palmGeometry();
  disposables.push(palm);
  const mtx = new THREE.Matrix4();
  const list: THREE.Matrix4[] = [];
  for (let k = 0; k < data.trees.length; k += 2) {
    const x = data.trees[k], z = data.trees[k + 1];
    const pr = at(x, z);
    // Fronds spread about 4 m: keep them clear of the track and the chase camera.
    if ((pr && Math.abs(pr.u) < hw + 5) || keepOut(x, z, 5)) continue;
    const s = 0.8 + rng() * 0.6;
    mtx.compose(new THREE.Vector3(x, terrain.heightAt(x, z) - 0.1, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * 6.28), new THREE.Vector3(s, s, s));
    list.push(mtx.clone());
  }
  if (list.length) {
    const im = new THREE.InstancedMesh(palm, mat, list.length);
    const green = new THREE.Color();
    list.forEach((m, k) => {
      im.setMatrixAt(k, m);
      im.setColorAt(k, green.setHex(0x5f8a3a).multiplyScalar(0.85 + rng() * 0.3));
    });
    im.castShadow = shadows;
    im.computeBoundingSphere();
    group.add(im);
    disposables.push(im);
  }

  group.updateMatrixWorld(true);
  return {
    group,
    dispose() {
      for (const g of geos) g.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}

/** Tunnel lamps glow day and night. */
const LAMP = new THREE.MeshBasicMaterial({ vertexColors: true });
