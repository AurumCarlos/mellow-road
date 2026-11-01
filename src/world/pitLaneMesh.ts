import * as THREE from 'three';
import { obox } from './circuitDecor';
import { GeomBuilder } from './geom';
import { LINE_WIDTH, SLOT, type PitLaneLayout } from './pitLane';
import { DS } from './road';
import { rowPoint } from './roadMesh';
import type { Terrain } from './terrain';
import type { Footprint } from './tracksideData';

/** Asphalt of the pit lane, a shade lighter than the track's: the same colour where it covers the shoulder (RoadHooks.corridorColor). */
export const PIT_ASPHALT = 0x4a4c50;
const WHITE = 0xe9e6dc;
const YELLOW = 0xe8c21e;
const RED = 0xc8392f;
const BLACK = 0x16171a;
const SKIRT = 0x4a4a46;
const POST = 0x55595d;
/** Garage façades: plain team colours, no brands. */
const TEAMS = [0x1d3b6e, 0xc8102e, 0x0a6e4f, 0xf2f2ef, 0x2a8fc4, 0xf28c28, 0x6b2a5e, 0x1b1b1d, 0xd8c9a8, 0x3c7a3a];
/** Paint and marks lie this far over the lane (m), as the road's lines over the track. */
const PAINT = 0.01;

export interface PitLaneMesh {
  group: THREE.Group;
  dispose(): void;
}

/**
 * The pit lane, drawn from the very rows the physics reads (PitLaneLayout):
 * its asphalt beyond the road mesh's edge (the road mesh draws it over the
 * shoulder, RoadHooks.corridor), skirts down to the ground, the white entry
 * and exit lines, the speed-limit lines and boards, the stopping slot
 * marked on the ground, and the garages along the lane (the same footprints
 * the cars hit). Two meshes, two draw calls.
 */
export function buildPitLaneMesh(
  lane: PitLaneLayout,
  terrain: Terrain,
  garages: readonly Footprint[],
  mats: { surface: THREE.Material; props: THREE.Material },
  shadows: boolean,
): PitLaneMesh {
  const road = lane.road;
  const g = new GeomBuilder();
  const props = new GeomBuilder();
  const side = lane.side;
  const dy = lane.surfaceDy;
  const i0 = lane.first;
  // Vertices relative to the lane's first row, so they stay small.
  const [ox, oy, oz] = rowPoint(road, i0, 0, 0);
  const pt = (i: number, v: number, h: number): number[] => {
    const q = rowPoint(road, i, side * v, h);
    return [q[0] - ox, q[1] - oy, q[2] - oz];
  };
  /** From [a0, b0] at sample i to [a1, b1] at i + 1, distances on the lane's side, faces up. */
  const band = (i: number, a0: number, b0: number, a1: number, b1: number, h0: number, h1: number, color: number) => {
    if (b0 - a0 < 1e-6 && b1 - a1 < 1e-6) return;
    if (side > 0) g.quad(pt(i, a0, h0), pt(i, b0, h1), pt(i + 1, a1, h0), pt(i + 1, b1, h1), color);
    else g.quad(pt(i, b0, h1), pt(i, a0, h0), pt(i + 1, b1, h1), pt(i + 1, a1, h0), color);
  };

  // The lane's surface: the very pieces the physics reads (PitLaneLayout.pieces), but those over the road's
  // shoulder (the road mesh draws them); skirts down to the ground on its free edges.
  const rel = (q: number[]) => [q[0] - ox, q[1] - oy, q[2] - oz];
  /** How far a skirt reaching out to (x, z) from a top at y drops to meet the ground. */
  const drop = (y: number, x: number, z: number) => Math.min(Math.max(y - terrain.heightAt(x, z) + 0.5, 1), 25);
  /** The skirt under the edge p0 → p1, falling steeply outwards (away from q0, q1, the other edge), facing out. */
  const skirt = (p0: number[], p1: number[], q0: number[], q1: number[], flip: boolean) => {
    const foot = (p: number[], q: number[]) => {
      const ex = p[0] - q[0], ez = p[2] - q[2];
      const l = (Math.hypot(ex, ez) || 1) / 0.3;
      const x = p[0] + ex / l, z = p[2] + ez / l;
      return [x, p[1] - drop(p[1], x, z), z];
    };
    const f0 = foot(p0, q0), f1 = foot(p1, q1);
    if (flip) g.quad(rel(f0), rel(p0), rel(f1), rel(p1), SKIRT);
    else g.quad(rel(p0), rel(f0), rel(p1), rel(f1), SKIRT);
  };
  for (const q of lane.pieces) {
    if (q.road || q.garage) continue;
    g.quad(rel(q.a), rel(q.b), rel(q.c), rel(q.d), PIT_ASPHALT);
    // GeomBuilder's corners: a, c along the lane's lower-u edge, b, d along the higher.
    const [outer0, outer1, inner0, inner1] = side > 0 ? [q.b, q.d, q.a, q.c] : [q.a, q.c, q.b, q.d];
    skirt(outer0, outer1, inner0, inner1, side < 0);
    if (q.free) skirt(inner0, inner1, outer0, outer1, side > 0);
  }

  // White lines at the entry and the exit, along the kerbs' outer edge.
  for (const [r0, r1] of [lane.entryLine, lane.exitLine]) {
    for (let r = r0; r < r1; r++) band(i0 + r, lane.edge, lane.edge + LINE_WIDTH, lane.edge, lane.edge + LINE_WIDTH, dy + PAINT, dy + PAINT, WHITE);
  }

  // Lines and marks between rows: on the lane's plane, as the physics sees it.
  const at = (d: number, v: number, h: number): number[] => {
    const q = road.toWorld(lane.first * DS + d, side * v);
    return [q.x - ox, q.y + h - oy, q.z - oz];
  };
  const flat = (d0: number, d1: number, v0: number, v1: number, color: number) => {
    const h = dy + PAINT;
    if (side > 0) g.quad(at(d0, v0, h), at(d0, v1, h), at(d1, v0, h), at(d1, v1, h), color);
    else g.quad(at(d0, v1, h), at(d0, v0, h), at(d1, v1, h), at(d1, v0, h), color);
  };
  const across = (d: number): [number, number] => {
    const r = Math.min(Math.floor(d / DS), lane.rows - 2);
    const t = d / DS - r;
    const [a0, b0] = lane.visible(r);
    const [a1, b1] = lane.visible(r + 1);
    return [a0 + (a1 - a0) * t, b0 + (b1 - b0) * t];
  };
  // Speed limit lines across the lane, and their boards on its outer side.
  for (const [k, d] of lane.limit.entries()) {
    const [a, b] = across(d);
    flat(d, d + 0.3, a + 0.05, b - 0.05, WHITE);
    const q = road.toWorld(lane.first * DS + d - 1, side * (b + 1));
    limitBoard(props, q.x, q.y + dy, q.z, q.h, lane.limitKmh, k === 1);
  }
  // The stopping slot, outlined on the ground.
  {
    const d = (lane.stopSlot.s - lane.first * DS + road.lapLength) % road.lapLength;
    const v = lane.stopSlot.u * side;
    const L = SLOT / 2 - 1.5, W = 1.6, t = 0.12;
    flat(d - L, d - L + t, v - W, v + W, YELLOW);
    flat(d + L - t, d + L, v - W, v + W, YELLOW);
    flat(d - L, d + L, v - W, v - W + t, YELLOW);
    flat(d - L, d + L, v + W - t, v + W, YELLOW);
  }

  // Garages: an open front (two pillars, a lintel, the dark inside) facing the lane, in a team's colour.
  for (const [k, f] of garages.entries()) {
    const p = f.pts;
    // Corners: façade (lane side) p0 → p1 along the lane, back p3 → p2.
    const fx = (p[2] - p[0]) / 2, fz = (p[3] - p[1]) / 2;
    const bx = (p[6] - p[0]) / 2, bz = (p[7] - p[1]) / 2;
    const len = Math.hypot(fx, fz) * 2, deep = Math.hypot(bx, bz) * 2;
    const h = Math.atan2(fx, fz);
    const cx = p[0] + fx + bx, cz = p[1] + fz + bz;
    const ux = bx / (deep / 2), uz = bz / (deep / 2);
    const ax = fx / (len / 2), az = fz / (len / 2);
    const y = road.nearest(cx, cz, 200)!.y - 0.5;
    const top = f.height;
    const color = TEAMS[k % TEAMS.length];
    const box = (along: number, out: number, l: number, w: number, y0: number, y1: number, col: number) =>
      obox(props, cx + ax * along + ux * out, y + (y0 + y1) / 2, cz + az * along + uz * out, h, l, w, y1 - y0, col);
    box(0, 0.4, len, deep - 0.8, 0, top, 0x2b2d31);
    box(-len / 2 + 0.3, -deep / 2 + 0.3, 0.6, 0.6, 0, top, color);
    box(len / 2 - 0.3, -deep / 2 + 0.3, 0.6, 0.6, 0, top, color);
    box(0, -deep / 2 + 0.3, len - 1.2, 0.6, 4.7, top, color);
    box(0, 0, len, deep, top, top + 0.3, 0xd8dade);
  }

  const group = new THREE.Group();
  group.position.set(ox, oy, oz);
  const geos: THREE.BufferGeometry[] = [];
  const surface = g.build();
  geos.push(surface);
  const mesh = new THREE.Mesh(surface, mats.surface);
  mesh.receiveShadow = shadows;
  group.add(mesh);
  if (!props.empty) {
    const geo = props.build();
    geos.push(geo);
    const m = new THREE.Mesh(geo, mats.props);
    m.castShadow = shadows;
    m.receiveShadow = shadows;
    // The garages are built in world space around the lane: put them back.
    m.position.set(-ox, -oy, -oz);
    group.add(m);
  }
  group.updateMatrixWorld(true);
  return { group, dispose: () => geos.forEach((x) => x.dispose()) };
}

/** Segments lit for each digit: top, top right, bottom right, bottom, bottom left, top left, middle. */
const DIGITS = ['1111110', '0110000', '1101101', '1111001', '0110011', '1011011', '1011111', '1110000', '1111111', '1111011'];

/**
 * Speed limit board facing the cars coming down the lane, at world (x, y, z):
 * a red-rimmed white panel with the limit in black on a post; at the end of
 * the zone, the same panel struck through.
 */
function limitBoard(g: GeomBuilder, x: number, y: number, z: number, h: number, kmh: number, end: boolean): void {
  const fx = Math.sin(h), fz = Math.cos(h);
  const lx = Math.cos(h), lz = -Math.sin(h);
  const mid = y + 2.1;
  obox(g, x + fx * 0.06, y + 1.1, z + fz * 0.06, h, 0.1, 0.1, 2.2, POST);
  obox(g, x, mid, z, h, 0.05, 1.3, 1.3, RED);
  /** A rectangle on the face towards the cars, `out` in front of the panel: X to the driver's right, Y up from the panel's middle. */
  const rect = (x0: number, x1: number, y0: number, y1: number, out: number, color: number) => {
    const P = (X: number, Y: number) => [x - fx * (0.025 + out) - lx * X, mid + Y, z - fz * (0.025 + out) - lz * X];
    g.quad(P(x0, y1), P(x1, y1), P(x0, y0), P(x1, y0), color);
  };
  rect(-0.5, 0.5, -0.5, 0.5, 0.01, WHITE);
  const text = String(kmh);
  const w = 0.3, ht = 0.56, t = 0.07, gap = 0.1;
  const width = text.length * w + (text.length - 1) * gap;
  for (const [k, ch] of [...text].entries()) {
    const segs = DIGITS[Number(ch)];
    const x0 = -width / 2 + k * (w + gap), x1 = x0 + w;
    const y0 = -ht / 2, y1 = ht / 2;
    const bars: [number, number, number, number][] = [
      [x0, x1, y1 - t, y1],
      [x1 - t, x1, 0, y1],
      [x1 - t, x1, y0, 0],
      [x0, x1, y0, y0 + t],
      [x0, x0 + t, y0, 0],
      [x0, x0 + t, 0, y1],
      [x0, x1, -t / 2, t / 2],
    ];
    bars.forEach((b, j) => segs[j] === '1' && rect(b[0], b[1], b[2], b[3], 0.02, BLACK));
  }
  if (end) {
    // A black bar from bottom left to top right.
    const P = (X: number, Y: number) => [x - fx * 0.065 - lx * X, mid + Y, z - fz * 0.065 - lz * X];
    g.quad(P(-0.5, -0.36), P(0.36, 0.5), P(-0.36, -0.5), P(0.5, 0.36), BLACK);
  }
}
