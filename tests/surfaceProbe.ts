import * as THREE from 'three';

/** One upward-facing drawn triangle hit by a vertical ray. */
export interface SurfaceHit {
  y: number;
  /** Vertex colour of the face (0xrrggbb). */
  color: number;
}

const CELL = 2;

/**
 * Answers "what is drawn at (x, z)?" for a set of meshes: every upward-facing
 * triangle above that point, from the actual vertex buffers the renderer
 * gets. Triangles are binned on a 2 m grid so thousands of vertical probes
 * stay fast.
 */
export class SurfaceProbe {
  private tris: number[] = [];
  private cols: number[] = [];
  private grid = new Map<string, number[]>();

  add(root: THREE.Object3D): void {
    root.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const pos = m.geometry.getAttribute('position');
      const col = m.geometry.getAttribute('color');
      for (let k = 0; k + 2 < pos.count; k += 3) {
        const p: number[] = [];
        for (let c = 0; c < 3; c++) {
          v.fromBufferAttribute(pos, k + c).applyMatrix4(m.matrixWorld);
          p.push(v.x, v.y, v.z);
        }
        // Upward-facing only: the surfaces a wheel can stand on (normal = (c − a) × (b − a) as GeomBuilder).
        const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2];
        const bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
        const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-9 || ny / len < 0.7) continue;
        const id = this.tris.length / 9;
        this.tris.push(...p);
        const c = col ? new THREE.Color(col.getX(k), col.getY(k), col.getZ(k)).getHex() : 0;
        this.cols.push(c);
        const x0 = Math.floor(Math.min(p[0], p[3], p[6]) / CELL), x1 = Math.floor(Math.max(p[0], p[3], p[6]) / CELL);
        const z0 = Math.floor(Math.min(p[2], p[5], p[8]) / CELL), z1 = Math.floor(Math.max(p[2], p[5], p[8]) / CELL);
        for (let i = x0; i <= x1; i++) {
          for (let j = z0; j <= z1; j++) {
            const key = `${i},${j}`;
            let cell = this.grid.get(key);
            if (!cell) this.grid.set(key, (cell = []));
            cell.push(id);
          }
        }
      }
    });
  }

  /** All upward-facing drawn surfaces at (x, z), highest first. */
  hits(x: number, z: number): SurfaceHit[] {
    const out: SurfaceHit[] = [];
    const cell = this.grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!cell) return out;
    const t = this.tris;
    for (const id of cell) {
      const o = id * 9;
      const x1 = t[o], z1 = t[o + 2], x2 = t[o + 3], z2 = t[o + 5], x3 = t[o + 6], z3 = t[o + 8];
      const d = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
      if (Math.abs(d) < 1e-12) continue;
      const a = ((z2 - z3) * (x - x3) + (x3 - x2) * (z - z3)) / d;
      const b = ((z3 - z1) * (x - x3) + (x1 - x3) * (z - z3)) / d;
      const c = 1 - a - b;
      const eps = -1e-7;
      if (a < eps || b < eps || c < eps) continue;
      out.push({ y: a * t[o + 1] + b * t[o + 4] + c * t[o + 7], color: this.cols[id] });
    }
    return out.sort((p, q) => q.y - p.y);
  }
}
