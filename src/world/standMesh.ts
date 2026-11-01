import * as THREE from 'three';
import { hash1 } from '../core/rng';
import { GeomBuilder } from './geom';
import type { RoadPath } from './road';
import type { Terrain } from './terrain';
import type { Footprint } from './tracksideData';

/** Seat colours, one per stand. */
const SEATS = [0x8e939b, 0x2f5c9e, 0xa8342f, 0x3d7a52, 0xd8d4c8];
const STRUCTURE = 0xa6a8ac;
const ROOF = 0xd8dade;
/** Height of the front row above the ground (m). */
const FRONT = 1.2;
/** Stands at least this tall (m) get a roof over the seats. */
const ROOFED = 8;
/** Depth of one tier (m), at least. */
const TIER = 1.8;
/** Walls reach this far into the ground (m). */
const SINK = 0.6;

/**
 * Grandstands extruded from their footprints (the ones kept by
 * buildBarrierSet: clear of the track): tiers of seats that rise away from
 * the nearest part of the track, cut from the footprint itself, and on the
 * tall ones a back wall and a flat roof on front posts. All in one builder
 * (the caller's, so they share its draw call).
 */
export function addStands(g: GeomBuilder, road: RoadPath, terrain: Terrain, stands: readonly Footprint[]): void {
  stands.forEach((f, idx) => addStand(g, road, terrain, f, SEATS[Math.floor(hash1(road.seed + 7, idx) * SEATS.length)]));
}

function addStand(g: GeomBuilder, road: RoadPath, terrain: Terrain, f: Footprint, seat: number): void {
  let pts = f.pts.slice();
  if (pts.length >= 4 && pts[0] === pts[pts.length - 2] && pts[1] === pts[pts.length - 1]) pts = pts.slice(0, -2);
  const n = pts.length / 2;
  if (n < 3) return;
  let cx = 0, cz = 0;
  for (let k = 0; k < n; k++) {
    cx += pts[k * 2] / n;
    cz += pts[k * 2 + 1] / n;
  }
  const near = road.nearest(cx, cz, 400);
  // Towards the track: the front of the stand.
  let tx = near ? road.toWorld(near.s, 0).x - cx : 1, tz = near ? road.toWorld(near.s, 0).z - cz : 0;
  const tl = Math.hypot(tx, tz) || 1;
  tx /= tl;
  tz /= tl;
  let front = -Infinity;
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < n; k++) {
    front = Math.max(front, pts[k * 2] * tx + pts[k * 2 + 1] * tz);
    const h = terrain.heightAt(pts[k * 2], pts[k * 2 + 1]);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  const depthOf = (x: number, z: number) => front - (x * tx + z * tz);
  let depth = 0;
  for (let k = 0; k < n; k++) depth = Math.max(depth, depthOf(pts[k * 2], pts[k * 2 + 1]));
  if (depth < 0.5) return;

  const base = hi;
  const bottom = lo - SINK;
  const roofed = f.height >= ROOFED;
  const top = roofed ? f.height - 2.5 : f.height;
  const tiers = Math.max(1, Math.min(14, Math.floor(depth / TIER)));
  const dark = new THREE.Color(seat).multiplyScalar(0.82).getHex();

  for (let t = 0; t < tiers; t++) {
    const d0 = (depth * t) / tiers, d1 = (depth * (t + 1)) / tiers;
    const strip = clipStrip(pts, depthOf, d0, t === tiers - 1 ? Infinity : d1);
    if (strip.length < 6) continue;
    const y = base + FRONT + ((top - FRONT) * (t + 1)) / tiers;
    const color = t % 2 ? dark : seat;
    // Seats (top), then the walls around the strip: the front one is the riser of this tier.
    floor(g, strip, y, 1, color);
    const m = strip.length / 2;
    for (let k = 0; k < m; k++) {
      const ax = strip[k * 2], az = strip[k * 2 + 1], bx = strip[((k + 1) % m) * 2], bz = strip[((k + 1) % m) * 2 + 1];
      // The back cut of a tier is hidden inside the next one.
      if (t < tiers - 1 && Math.abs(depthOf(ax, az) - d1) < 1e-6 && Math.abs(depthOf(bx, bz) - d1) < 1e-6) continue;
      const riser = Math.abs(depthOf(ax, az) - d0) < 1e-6 && Math.abs(depthOf(bx, bz) - d0) < 1e-6;
      wall(g, ax, az, bx, bz, bottom, y, riser ? color : STRUCTURE, winding(strip));
    }
  }

  if (!roofed) return;
  const roof = base + f.height;
  floor(g, pts, roof, 1, ROOF);
  floor(g, pts, roof - 0.3, -1, ROOF);
  const turn = winding(pts);
  for (let k = 0; k < n; k++) {
    const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[((k + 1) % n) * 2], bz = pts[((k + 1) % n) * 2 + 1];
    // Edge of the roof all round, the back wall up to it, posts at the front corners.
    wall(g, ax, az, bx, bz, roof - 0.3, roof, ROOF, turn);
    if ((depthOf(ax, az) + depthOf(bx, bz)) / 2 > depth * 0.6) wall(g, ax, az, bx, bz, bottom, roof - 0.3, STRUCTURE, turn);
    if (depthOf(ax, az) < depth * 0.25) {
      const ix = (cx - ax) / Math.hypot(cx - ax, cz - az), iz = (cz - az) / Math.hypot(cx - ax, cz - az);
      const px = ax + ix * 0.3, pz = az + iz * 0.3;
      g.box(px, (base + FRONT + roof) / 2, pz, 0.3, roof - base - FRONT, 0.3, STRUCTURE);
    }
  }
}

/**
 * The part of a polygon whose depth lies in [d0, d1] (Sutherland–Hodgman
 * against the two parallel lines; the strip is convex, so a concave
 * footprint still clips right).
 */
function clipStrip(pts: number[], depthOf: (x: number, z: number) => number, d0: number, d1: number): number[] {
  const clip = (poly: number[], keep: (d: number) => number): number[] => {
    const out: number[] = [];
    const m = poly.length / 2;
    for (let k = 0; k < m; k++) {
      const ax = poly[k * 2], az = poly[k * 2 + 1], bx = poly[((k + 1) % m) * 2], bz = poly[((k + 1) % m) * 2 + 1];
      const ka = keep(depthOf(ax, az)), kb = keep(depthOf(bx, bz));
      if (ka >= 0) out.push(ax, az);
      if ((ka >= 0) !== (kb >= 0)) {
        const t = ka / (ka - kb);
        out.push(ax + (bx - ax) * t, az + (bz - az) * t);
      }
    }
    return out;
  };
  let poly = clip(pts, (d) => d - d0);
  if (d1 < Infinity) poly = clip(poly, (d) => d1 - d);
  return poly;
}

/** A horizontal polygon at height y, facing up (dir 1) or down (−1). */
function floor(g: GeomBuilder, pts: number[], y: number, dir: 1 | -1, color: number): void {
  const contour: THREE.Vector2[] = [];
  for (let k = 0; k < pts.length; k += 2) contour.push(new THREE.Vector2(pts[k], pts[k + 1]));
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, [])) {
    const A = [contour[a].x, y, contour[a].y], B = [contour[b].x, y, contour[b].y], C = [contour[c].x, y, contour[c].y];
    // Normal (B − A) × (C − A): its y is −(cross in x-z).
    const ny = -((B[0] - A[0]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[0] - A[0]));
    if (ny * dir >= 0) g.tri(A, B, C, color);
    else g.tri(A, C, B, color);
  }
}

/** +1 when the ring turns one way in x-z (positive shoelace area), −1 the other. */
function winding(pts: number[]): 1 | -1 {
  let a = 0;
  for (let k = 0; k < pts.length; k += 2) a += pts[k] * pts[(k + 3) % pts.length] - pts[(k + 2) % pts.length] * pts[k + 1];
  return a >= 0 ? 1 : -1;
}

/**
 * A vertical wall along the edge a → b of a ring of the given winding,
 * between heights y0 and y1, facing out of the ring.
 */
function wall(g: GeomBuilder, ax: number, az: number, bx: number, bz: number, y0: number, y1: number, color: number, turn: 1 | -1): void {
  const A0 = [ax, y0, az], B0 = [bx, y0, bz], A1 = [ax, y1, az], B1 = [bx, y1, bz];
  // quad(A0, A1, B0, B1) faces (−dz, dx), the inside of a ring of positive area.
  if (turn < 0) g.quad(A0, A1, B0, B1, color);
  else g.quad(B0, B1, A0, A1, color);
}
