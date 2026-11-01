import * as THREE from 'three';
import { BOARD_HEIGHT, BOARD_WIDTH, boardOffset, type BrakeBoard } from './brakeBoards';
import { GeomBuilder } from './geom';
import { DS, type RoadPath } from './road';
import type { Terrain } from './terrain';
import { clear } from './trackside';
import type { PitLaneLayout } from './pitLane';
import type { Footprint } from './tracksideData';

/** Samples of the start straight the generic grandstand and pit garages line. */
const START_STRAIGHT = [-110, 40] as const;
/** A real grandstand counts as being along the straight within this distance of it (m). */
const STAND_REACH = 80;

/** Whether any footprint point lies within STAND_REACH of the centreline between samples i0 and i1. */
function standsNear(road: RoadPath, stands: readonly Footprint[], i0: number, i1: number): boolean {
  for (const f of stands) {
    for (let k = 0; k < f.pts.length; k += 2) {
      for (let i = i0; i <= i1; i++) if (Math.hypot(road.x(i) - f.pts[k], road.z(i) - f.pts[k + 1]) < STAND_REACH) return true;
    }
  }
  return false;
}

/** Box aligned with heading h (forward = (sin h, cos h)), centred at (x, y, z). */
export function obox(g: GeomBuilder, x: number, y: number, z: number, h: number, along: number, across: number, height: number, color: number): void {
  const fx = Math.sin(h), fz = Math.cos(h);
  const lx = Math.cos(h), lz = -Math.sin(h);
  const c = (a: number, b: number, dy: number) => [x + fx * a + lx * b, y + dy, z + fz * a + lz * b];
  const A = along / 2, B = across / 2, H = height / 2;
  // Corners: [front|back][left|right][top|bottom]
  const flt = c(A, B, H), frt = c(A, -B, H), blt = c(-A, B, H), brt = c(-A, -B, H);
  const flb = c(A, B, -H), frb = c(A, -B, -H), blb = c(-A, B, -H), brb = c(-A, -B, -H);
  g.quad(brt, blt, frt, flt, color); // top
  g.quad(blb, brb, flb, frb, color); // bottom
  g.quad(frt, flt, frb, flb, color); // front
  g.quad(blt, brt, blb, brb, color); // back
  g.quad(flt, blt, flb, blb, color); // left
  g.quad(brt, frt, brb, frb, color); // right
}

/**
 * Brake marker board facing the oncoming cars: a white panel on a post with
 * 3, 2 or 1 slanted black bars (150, 100, 50 m), readable without a texture.
 */
function brakeBoard(g: GeomBuilder, road: RoadPath, terrain: Terrain, b: BrakeBoard): void {
  const u = b.u ?? boardOffset(road, b.side);
  const q = road.toWorld(b.s, u);
  const ground = terrain.heightAt(q.x, q.z);
  // Bottom edge clear above the barrier, and above the cockpit's sides in the F1's eye line.
  const bottom = Math.max(ground, q.y) + 1.5;
  const mid = bottom + BOARD_HEIGHT / 2;
  const fx = Math.sin(q.h), fz = Math.cos(q.h);
  const lx = Math.cos(q.h), lz = -Math.sin(q.h);
  // Post behind the panel, down into the ground (or onto the barrier's foot).
  const foot = Math.min(ground, q.y) - 0.3;
  obox(g, q.x + fx * 0.12, (foot + bottom + 0.4) / 2, q.z + fz * 0.12, q.h, 0.12, 0.12, bottom + 0.4 - foot, 0x55595d);
  obox(g, q.x, mid, q.z, q.h, 0.06, BOARD_WIDTH, BOARD_HEIGHT, 0xf2f2ef);
  // Bars on the face towards the cars (−forward), slanted, evenly spread over the panel.
  const face = (a: number, h: number): number[] => [q.x - fx * 0.04 + lx * a, mid + h, q.z - fz * 0.04 + lz * a];
  const bars = b.distance / 50;
  const half = BOARD_WIDTH / 2 - 0.1;
  const thick = 0.14, rise = 0.24;
  const pitch = (BOARD_HEIGHT - 0.2 - rise) / 3;
  for (let k = 0; k < bars; k++) {
    // Centred stack: k-th bar from the top.
    const c = ((bars - 1) / 2 - k) * pitch;
    // +u is on the driver's left as they face the board: the bar climbs to the right, like "/".
    const lo = c - rise / 2, hi = c + rise / 2;
    g.quad(face(half, lo + thick / 2), face(-half, hi + thick / 2), face(half, lo - thick / 2), face(-half, hi - thick / 2), 0x16171a);
  }
}

/**
 * Static trackside dressing for a circuit: start/finish gantry, a main
 * grandstand (unless the circuit's data has its real ones there) and pit
 * building along the start straight, brake marker boards (placements from
 * `brakeBoards`), and pillars under raised sections.
 *
 * @param realStands footprints of the circuit's real grandstands (trackside data), if any
 * @param pit the circuit's pit lane in play: its garages replace the generic
 * ones, and nothing generic stands on it
 */
export function buildCircuitDecor(
  road: RoadPath,
  terrain: Terrain,
  mat: THREE.Material,
  boards: readonly BrakeBoard[] = [],
  realStands: readonly Footprint[] = [],
  pit: PitLaneLayout | null = null,
): { group: THREE.Group; dispose(): void } {
  const g = new GeomBuilder();
  const p = road.params;
  const edge = road.halfWidth;
  const n = road.loop!.n;

  // Gantry over the line.
  {
    const q = road.sample(0);
    const lx = Math.cos(q.h), lz = -Math.sin(q.h);
    const span = p.width / 2 + 1.5;
    for (const side of [1, -1]) obox(g, q.x + lx * span * side, q.y + 3.5, q.z + lz * span * side, q.h, 0.6, 0.6, 7, 0x3a3d42);
    obox(g, q.x, q.y + 7.3, q.z, q.h, 1.2, span * 2 + 0.6, 1.2, 0x2a2c30);
    obox(g, q.x, q.y + 6.2, q.z, q.h, 0.3, 3.2, 0.9, 0x111214);
  }

  // Grandstand (right side) and pit garages (left side) along the start straight.
  const generic = !standsNear(road, realStands, START_STRAIGHT[0], START_STRAIGHT[1]);
  for (let i = START_STRAIGHT[0]; i <= START_STRAIGHT[1]; i += 3) {
    const q = road.sample(i * DS);
    if (Math.abs(road.curvature(i * DS)) > 1 / 400) continue;
    const lx = Math.cos(q.h), lz = -Math.sin(q.h);
    const stand = -(edge + 4);
    const sx = q.x + lx * stand, sz = q.z + lz * stand;
    if (generic && clear(road, sx, sz, i, edge + 6) && !pit?.coversAt(i * DS, stand - 3, 4)) {
      for (let step = 0; step < 5; step++) {
        const u = stand - 1 - step * 1.2;
        const hgt = 1.2 + step * 1.1;
        obox(g, q.x + lx * u, q.y + hgt / 2 - 0.5, q.z + lz * u, q.h, DS * 3, 1.2, hgt + 1, step % 2 ? 0x8e939b : 0x9da3ab);
      }
      obox(g, q.x + lx * (stand - 6), q.y + 7.6, q.z + lz * (stand - 6), q.h, DS * 3, 7, 0.3, 0xd8dade);
    }
    const garage = edge + 5;
    const px = q.x + lx * garage, pz = q.z + lz * garage;
    if (!pit && i % 6 === 0 && clear(road, px, pz, i, edge + 6)) obox(g, px + lx * 3, q.y + 2.4, pz + lz * 3, q.h, DS * 6 - 0.4, 7, 5.8, 0xc9ccd1);
  }

  for (const b of boards) if (!pit?.coversAt(b.s, b.u ?? boardOffset(road, b.side), 1)) brakeBoard(g, road, terrain, b);

  // Pillars wherever the track stands clear of the ground (bridges, Monaco's
  // hairpin above the tunnel), but never on a road passing underneath.
  for (let i = 0; i < n; i += 6) {
    const x = road.x(i), z = road.z(i), y = road.y(i);
    const ground = terrain.heightAt(x, z);
    if (y - ground < 4 || road.otherBelow(x, z, i, y - 3)) continue;
    const top = y - 1.8;
    const bottom = ground - 0.5;
    obox(g, x, (top + bottom) / 2, z, road.h(i), 1.6, p.width * 0.5, top - bottom, 0x8a8c8f);
  }

  const group = new THREE.Group();
  const geo = g.build();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  group.updateMatrixWorld(true);
  return { group, dispose: () => geo.dispose() };
}
