import * as THREE from 'three';
import { hash2, mulberry32, noise2 } from '../core/rng';
import { clamp, smoothstep } from '../core/math';
import { coloured, GeomBuilder, mergeColoured as merge } from './geom';
import type { RoadPath } from './road';
import type { Terrain } from './terrain';

export const TILE = 256;
const WATER = new THREE.Color(0x3d6f86);

export interface SceneryMaterials {
  ground: THREE.Material;
  props: THREE.Material;
}

/** Shared prop geometries (built once, instanced per tile). */
export interface PropGeometries {
  pine: THREE.BufferGeometry;
  leafy: THREE.BufferGeometry;
  rock: THREE.BufferGeometry;
}

export function createPropGeometries(): PropGeometries {
  const trunk = () => coloured(new THREE.CylinderGeometry(0.18, 0.28, 2.2, 5).translate(0, 1.1, 0), 0x6b4f3a);
  const pine = merge([
    trunk(),
    coloured(new THREE.ConeGeometry(1.9, 3.6, 6).translate(0, 3.4, 0), 0xffffff),
    coloured(new THREE.ConeGeometry(1.4, 2.8, 6).translate(0, 5.2, 0), 0xffffff),
  ]);
  const leafy = merge([trunk(), coloured(new THREE.IcosahedronGeometry(2.1, 0).translate(0, 3.6, 0), 0xffffff)]);
  const rock = merge([coloured(new THREE.DodecahedronGeometry(1, 0).scale(1, 0.65, 1.2), 0xffffff)]);
  return { pine, leafy, rock };
}

export interface Tile {
  key: string;
  tx: number;
  tz: number;
  group: THREE.Group;
  dispose(): void;
}

export interface TileQuality {
  res: number;
  treeScale: number;
  shadows: boolean;
}

const candidates: number[] = [];

/**
 * Terrain tile: a height-field grid plus instanced trees and rocks. Each tile
 * owns its InstancedMeshes, with instance matrices relative to the tile origin
 * so float32 precision stays good arbitrarily far from the world origin.
 */
export function buildTile(
  tx: number,
  tz: number,
  road: RoadPath,
  terrain: Terrain,
  seed: number,
  mats: SceneryMaterials,
  props: PropGeometries,
  q: TileQuality,
): Tile {
  const p = road.params;
  const x0 = tx * TILE;
  const z0 = tz * TILE;
  const m = terrain.margin;
  road.samplesInBox(x0 - m, z0 - m, x0 + TILE + m, z0 + TILE + m, candidates);

  const n = q.res;
  const step = TILE / n;
  const heights = new Float32Array((n + 1) * (n + 1));
  const dists = new Float32Array((n + 1) * (n + 1));
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const k = j * (n + 1) + i;
      heights[k] = terrain.heightFrom(x0 + i * step, z0 + j * step, candidates);
      dists[k] = terrain.lastDist;
    }
  }

  const grass = new THREE.Color(p.colors.grass);
  const dry = new THREE.Color(p.colors.grassDry);
  const rockC = new THREE.Color(p.colors.rock);
  const dirt = new THREE.Color(p.colors.shoulder).lerp(grass, 0.5);
  const c = new THREE.Color();
  const g = new GeomBuilder();
  const flat = terrain.flatWidth;
  const water = terrain.water;
  const upland = p.colors.upland === undefined ? null : new THREE.Color(p.colors.upland);
  const uplandFrom = p.colors.uplandFrom ?? 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k00 = j * (n + 1) + i;
      const k10 = k00 + 1;
      const k01 = k00 + n + 1;
      const k11 = k01 + 1;
      const a = [i * step, heights[k00], j * step];
      const b = [(i + 1) * step, heights[k10], j * step];
      const cc = [i * step, heights[k01], (j + 1) * step];
      const d = [(i + 1) * step, heights[k11], (j + 1) * step];
      const hAvg = (heights[k00] + heights[k10] + heights[k01] + heights[k11]) / 4;
      const slope = Math.max(Math.abs(heights[k00] - heights[k11]), Math.abs(heights[k10] - heights[k01])) / step;
      const dist = Math.min(dists[k00], dists[k11]);
      const wx = x0 + (i + 0.5) * step;
      const wz = z0 + (j + 0.5) * step;
      const nz = noise2(seed + 77, wx / 90, wz / 90) * 0.5 + 0.5;
      c.copy(grass).lerp(dry, clamp(nz * 0.8 + hAvg / (p.hillAmp * 4 + 1) * 0.3, 0, 1));
      c.lerp(rockC, smoothstep(0.55, 0.9, slope));
      if (upland) c.lerp(upland, smoothstep(uplandFrom, uplandFrom + 40, hAvg) * (1 - smoothstep(0.7, 1.1, slope)));
      c.lerp(dirt, 1 - smoothstep(flat - 1, flat + 6, dist));
      if (Math.max(heights[k00], heights[k10], heights[k01], heights[k11]) < water + 0.05) c.copy(WATER);
      c.multiplyScalar(0.94 + hash2(seed, tx * 4096 + i, tz * 4096 + j) * 0.1);
      // Triangles (a, cc, b) and (b, cc, d): up-facing for +x / +z grid.
      g.quad(a, b, cc, d, c);
    }
  }
  const geo = g.build();
  const ground = new THREE.Mesh(geo, mats.ground);
  ground.receiveShadow = q.shadows;

  const group = new THREE.Group();
  group.position.set(x0, 0, z0);
  group.add(ground);

  // Props
  const rng = mulberry32((hash2(seed, tx, tz) * 4294967296) >>> 0);
  const area = (TILE * TILE) / 10000; // hectares
  const foliage = p.colors.foliage.map((h) => new THREE.Color(h));
  const meshes: THREE.InstancedMesh[] = [];
  const mtx = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const v = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const sample = (u: number, w: number): { h: number; d: number } => {
    // Bilinear interpolation of the grid we already computed.
    const fi = clamp(u / step, 0, n - 1e-4);
    const fj = clamp(w / step, 0, n - 1e-4);
    const i = Math.floor(fi), j = Math.floor(fj);
    const s = fi - i, t = fj - j;
    const k = j * (n + 1) + i;
    const h = (heights[k] * (1 - s) + heights[k + 1] * s) * (1 - t) + (heights[k + n + 1] * (1 - s) + heights[k + n + 2] * s) * t;
    const d = Math.min(dists[k], dists[k + 1], dists[k + n + 1], dists[k + n + 2]);
    return { h, d };
  };

  const scatter = (geoP: THREE.BufferGeometry, count: number, minDist: number, scaleMin: number, scaleMax: number, colors: THREE.Color[], sink: number) => {
    const list: THREE.Matrix4[] = [];
    const cols: THREE.Color[] = [];
    for (let k = 0; k < count; k++) {
      const u = rng() * TILE;
      const w = rng() * TILE;
      const r = rng();
      const clump = noise2(seed + 31, (x0 + u) / 140, (z0 + w) / 140);
      if (clump < -0.15 + r * 0.3) continue;
      const { h, d } = sample(u, w);
      if (d < minDist || h < water + 0.3) continue;
      const s = scaleMin + (scaleMax - scaleMin) * rng();
      quat.setFromAxisAngle(up, rng() * Math.PI * 2);
      scl.set(s, s * (0.85 + rng() * 0.3), s);
      v.set(u, h - sink * s, w);
      list.push(mtx.compose(v, quat, scl).clone());
      cols.push(colors[Math.floor(rng() * colors.length)].clone().multiplyScalar(0.85 + rng() * 0.3));
    }
    if (!list.length) return;
    const im = new THREE.InstancedMesh(geoP, mats.props, list.length);
    for (let k = 0; k < list.length; k++) {
      im.setMatrixAt(k, list[k]);
      im.setColorAt(k, cols[k]);
    }
    im.castShadow = q.shadows;
    im.receiveShadow = false;
    im.computeBoundingSphere();
    group.add(im);
    meshes.push(im);
  };

  const minTree = flat + 4;
  const trees = Math.round(p.treeDensity * area * q.treeScale);
  scatter(props.pine, Math.round(trees * 0.6), minTree, 0.8, 1.6, foliage, 0.1);
  scatter(props.leafy, Math.round(trees * 0.4), minTree, 0.8, 1.4, foliage, 0.1);
  scatter(props.rock, Math.round(p.rockDensity * area * q.treeScale), flat + 2, 0.5, 2.6, [rockC], 0.35);

  group.updateMatrixWorld(true);
  return {
    key: `${tx},${tz}`,
    tx,
    tz,
    group,
    dispose() {
      geo.dispose();
      for (const im of meshes) im.dispose();
    },
  };
}
