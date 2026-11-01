import * as THREE from 'three';
import { BARRIER_DEPTH, type BarrierRun, type BarrierSet } from './barriers';
import { GeomBuilder } from './geom';
import type { RoadPath } from './road';
import { addStands } from './standMesh';
import type { Terrain } from './terrain';

const CONCRETE = 0xbdb9b0;
const CONCRETE_TOP = 0xd3d0c8;
const METAL = 0xa9adb0;
const POST = 0x55595d;
const TECPRO = [0x1f4fa8, 0xc8302c];
const FENCE = 0x2c3034;
/** Heights (m) above the ground. */
const WALL_H = 1.05;
const RAIL_LOW = 0.45;
const RAIL_HIGH = 0.78;
const TECPRO_H = 1;
const TECPRO_BLOCK = 1.5;
const FENCE_H = 3;
/** Barriers reach this far into the ground (m), over the terrain's facets. */
const SINK = 0.6;
/** Tyre stacks: radius, height of one tyre, tyres per stack. */
const TYRE_R = BARRIER_DEPTH.tyres / 2 - 0.02;
const TYRE_W = 0.24;
const TYRES = 4;
/** Painted band round the top tyre (m). */
const BAND = 0.12;

export interface BarrierMaterials {
  /** Lit, vertex-coloured, like the rest of the dressing. */
  solid: THREE.Material;
  /** The see-through catch fence material of the street circuits. */
  fence: THREE.Material;
}

export interface BarrierMesh {
  group: THREE.Group;
  dispose(): void;
}

/**
 * The barriers and grandstands of a circuit, drawn from the same set the
 * physics collides with (barriers.ts), each barrier exactly its depth across
 * the line: concrete walls, metal guard rails on posts, blue and red Tecpro
 * blocks, tyre walls (instanced stacks of black tyres, a coloured band on
 * top), catch fences (see-through mesh on dark posts) and the stands
 * (standMesh.ts). Three draw calls at most for the whole lap: the solid
 * bodies, the fences, the tyres.
 */
export function buildBarrierMesh(road: RoadPath, terrain: Terrain, set: BarrierSet, mats: BarrierMaterials, shadows: boolean): BarrierMesh {
  const solid = new GeomBuilder();
  const fence = new GeomBuilder();
  const tyres: number[] = [];
  const hw = road.halfWidth;
  const pt = { x: 0, z: 0, y: 0, h: 0 };
  /** Ground under a run point: the road's shoulder within the paved band, the terrain beyond. */
  const groundAt = (run: BarrierRun, k: number): number => {
    const x = run.pts[k * 2], z = run.pts[k * 2 + 1];
    return run.u[k] <= hw ? road.toWorld(run.s[k], run.side * run.u[k], pt).y : terrain.heightAt(x, z);
  };

  for (const run of set.runs) {
    const n = run.pts.length / 2;
    const p = run.pts;
    const ground = Array.from({ length: n }, (_, k) => groundAt(run, k));
    // Unit normal at each point (left of the run's direction), averaged between its two pieces.
    const nrm: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1);
      const dx = p[b * 2] - p[a * 2], dz = p[b * 2 + 1] - p[a * 2 + 1];
      const l = Math.hypot(dx, dz) || 1;
      nrm.push(-dz / l, dx / l);
    }
    const at = (k: number, off: number, dy: number): number[] => [p[k * 2] + nrm[k * 2] * off, ground[k] + dy, p[k * 2 + 1] + nrm[k * 2 + 1] * off];
    const half = BARRIER_DEPTH[run.kind] / 2;
    /** A box along the run between points k and k + 1: both faces, top, ends where the run ends. */
    const body = (g: GeomBuilder, k: number, h0: number, h1: number, color: number, top = color) => {
      const L0 = at(k, half, h0), L1 = at(k + 1, half, h0), LT0 = at(k, half, h1), LT1 = at(k + 1, half, h1);
      const R0 = at(k, -half, h0), R1 = at(k + 1, -half, h0), RT0 = at(k, -half, h1), RT1 = at(k + 1, -half, h1);
      g.quad(L0, LT0, L1, LT1, color);
      g.quad(R1, RT1, R0, RT0, color);
      g.quad(LT0, RT0, LT1, RT1, top);
      if (k === 0) g.quad(R0, RT0, L0, LT0, color);
      if (k === n - 2) g.quad(L1, LT1, R1, RT1, color);
    };

    if (run.kind === 'wall') for (let k = 0; k + 1 < n; k++) body(solid, k, -SINK, WALL_H, CONCRETE, CONCRETE_TOP);
    else if (run.kind === 'guardRail') {
      for (let k = 0; k + 1 < n; k++) body(solid, k, RAIL_LOW, RAIL_HIGH, METAL);
      postsAlong(solid, run, ground, 2, RAIL_HIGH, 0.12, POST);
    } else if (run.kind === 'fence') {
      for (let k = 0; k + 1 < n; k++) {
        const a0 = at(k, 0, 0), a1 = at(k + 1, 0, 0), b0 = at(k, 0, FENCE_H), b1 = at(k + 1, 0, FENCE_H);
        fence.quad(a0, b0, a1, b1, FENCE);
      }
      postsAlong(solid, run, ground, 5, FENCE_H, 0.1, POST);
    } else if (run.kind === 'tecpro') {
      // Blocks of 1.5 m in alternating colours, along the run.
      walk(run, TECPRO_BLOCK, (k, t, m) => {
        const c = TECPRO[m % 2];
        const lerp = (off: number, dy: number, tt: number) => {
          const A = at(k, off, dy), B = at(k + 1, off, dy);
          return [A[0] + (B[0] - A[0]) * tt, A[1] + (B[1] - A[1]) * tt, A[2] + (B[2] - A[2]) * tt];
        };
        const [t0, t1] = t;
        const L0 = lerp(half, -SINK, t0), L1 = lerp(half, -SINK, t1), LT0 = lerp(half, TECPRO_H, t0), LT1 = lerp(half, TECPRO_H, t1);
        const R0 = lerp(-half, -SINK, t0), R1 = lerp(-half, -SINK, t1), RT0 = lerp(-half, TECPRO_H, t0), RT1 = lerp(-half, TECPRO_H, t1);
        solid.quad(L0, LT0, L1, LT1, c);
        solid.quad(R1, RT1, R0, RT0, c);
        solid.quad(LT0, RT0, LT1, RT1, c);
        // Each block's ends: the joints show.
        solid.quad(R0, RT0, L0, LT0, c);
        solid.quad(L1, LT1, R1, RT1, c);
      }, 0.04);
    } else {
      // Tyre stacks side by side along the line.
      walk(run, TYRE_R * 2, (k, t) => {
        const tt = (t[0] + t[1]) / 2;
        const A = at(k, 0, 0), B = at(k + 1, 0, 0);
        tyres.push(A[0] + (B[0] - A[0]) * tt, A[1] + (B[1] - A[1]) * tt, A[2] + (B[2] - A[2]) * tt);
      });
    }
  }

  addStands(solid, road, terrain, set.stands);

  const group = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  if (!solid.empty) {
    const geo = solid.build();
    geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.solid);
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    group.add(mesh);
  }
  if (!fence.empty) {
    const geo = fence.build();
    geos.push(geo);
    group.add(new THREE.Mesh(geo, mats.fence));
  }
  let tyreMesh: THREE.InstancedMesh | null = null;
  if (tyres.length) {
    const geo = tyreStack();
    geos.push(geo);
    const count = tyres.length / 3;
    tyreMesh = new THREE.InstancedMesh(geo, mats.solid, count);
    const m = new THREE.Matrix4();
    const band = new THREE.Color();
    for (let k = 0; k < count; k++) {
      m.makeTranslation(tyres[k * 3], tyres[k * 3 + 1], tyres[k * 3 + 2]);
      tyreMesh.setMatrixAt(k, m);
      // Bands of three stacks: red and white tops.
      tyreMesh.setColorAt(k, band.setHex(Math.floor(k / 3) % 2 ? 0xd23a30 : 0xf0f0ec));
    }
    tyreMesh.computeBoundingSphere();
    // Low and many: their shadows are not worth drawing every stack twice.
    tyreMesh.receiveShadow = shadows;
    group.add(tyreMesh);
  }
  group.updateMatrixWorld(true);
  return {
    group,
    dispose() {
      for (const g of geos) g.dispose();
      tyreMesh?.dispose();
    },
  };
}

/**
 * Walks a run in pieces of `step` metres (measured in the world): calls
 * `emit(k, [t0, t1], m)` for the part of piece m within the run's segment k
 * (t along it, 0 to 1). `gap` metres are left at the end of each piece.
 */
function walk(run: BarrierRun, step: number, emit: (k: number, t: [number, number], m: number) => void, gap = 0): void {
  const p = run.pts;
  let along = 0;
  for (let k = 0; k + 1 < p.length / 2; k++) {
    const len = Math.hypot(p[k * 2 + 2] - p[k * 2], p[k * 2 + 3] - p[k * 2 + 1]);
    if (len < 1e-6) continue;
    let d = 0;
    while (d < len - 1e-6) {
      const m = Math.floor(along / step + 1e-9);
      const end = (m + 1) * step;
      const take = Math.min(len - d, end - along);
      // Leave the gap at the end of the piece (only where it ends within this segment).
      const cut = along + take >= end - 1e-9 ? Math.min(gap, take) : 0;
      if (take - cut > 1e-6) emit(k, [d / len, (d + take - cut) / len], m);
      d += take;
      along += take;
    }
  }
}

/** Upright posts every `every` metres along a run, from below the ground to `height`. */
function postsAlong(g: GeomBuilder, run: BarrierRun, ground: number[], every: number, height: number, size: number, color: number): void {
  const p = run.pts;
  let next = 0;
  let along = 0;
  for (let k = 0; k + 1 < p.length / 2; k++) {
    const len = Math.hypot(p[k * 2 + 2] - p[k * 2], p[k * 2 + 3] - p[k * 2 + 1]);
    while (next <= along + len) {
      const t = len > 0 ? (next - along) / len : 0;
      const x = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t;
      const z = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
      const y = ground[k] + (ground[k + 1] - ground[k]) * t;
      const bottom = y - SINK;
      g.box(x, (bottom + y + height) / 2, z, size, height + SINK, size, color);
      next += every;
    }
    along += len;
  }
}

/**
 * One stack of tyres standing at the origin, kept light (40 triangles: there
 * are thousands): a black 8-sided cylinder TYRES tyres high, a white band
 * round the top one (tinted per stack by the instance colour; black stays
 * black) and a dark hole on top.
 */
function tyreStack(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const nor: number[] = [];
  const SIDES = 8;
  const rubber = new THREE.Color(0x1b1b1d);
  const hole = new THREE.Color(0x0c0c0d);
  const white = new THREE.Color(0xffffff);
  const ring = (y0: number, y1: number, r0: number, r1: number, c: THREE.Color) => {
    for (let k = 0; k < SIDES; k++) {
      const a0 = (k / SIDES) * Math.PI * 2, a1 = ((k + 1) / SIDES) * Math.PI * 2;
      const v = [
        [Math.cos(a0) * r0, y0, Math.sin(a0) * r0],
        [Math.cos(a1) * r0, y0, Math.sin(a1) * r0],
        [Math.cos(a1) * r1, y1, Math.sin(a1) * r1],
        [Math.cos(a0) * r1, y1, Math.sin(a0) * r1],
      ];
      const ns = [a0, a1, a1, a0].map((a) => [Math.cos(a), 0, Math.sin(a)]);
      // Outward: (v0, v2, v1) and (v0, v3, v2).
      for (const i of [0, 2, 1, 0, 3, 2]) {
        pos.push(...v[i]);
        nor.push(...ns[i]);
        col.push(c.r, c.g, c.b);
      }
    }
  };
  // From below the ground (the stack never floats on the terrain's facets) to the band, then the band.
  const top = TYRES * TYRE_W;
  ring(-SINK, top - BAND, TYRE_R, TYRE_R, rubber);
  ring(top - BAND, top, TYRE_R, TYRE_R, white);
  // Hole on top.
  for (let k = 0; k < SIDES; k++) {
    const a0 = (k / SIDES) * Math.PI * 2, a1 = ((k + 1) / SIDES) * Math.PI * 2;
    const r = TYRE_R * 0.9;
    pos.push(0, top - 0.05, 0, Math.cos(a1) * r, top, Math.sin(a1) * r, Math.cos(a0) * r, top, Math.sin(a0) * r);
    for (let i = 0; i < 3; i++) {
      nor.push(0, 1, 0);
      col.push(hole.r, hole.g, hole.b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}
