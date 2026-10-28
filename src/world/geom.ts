import * as THREE from 'three';

const tmpColor = new THREE.Color();

/**
 * Accumulates flat-coloured, non-indexed triangles. Every face gets its own
 * vertices so colours never bleed between strips (crisp road markings without
 * z-fighting decals).
 */
export class GeomBuilder {
  pos: number[] = [];
  col: number[] = [];

  /** Emits triangles (a, c, b) and (b, c, d); normal = (c − a) × (b − a). */
  quad(a: ArrayLike<number>, b: ArrayLike<number>, c: ArrayLike<number>, d: ArrayLike<number>, color: number | THREE.Color): void {
    this.tri(a, c, b, color);
    this.tri(b, c, d, color);
  }

  tri(a: ArrayLike<number>, b: ArrayLike<number>, c: ArrayLike<number>, color: number | THREE.Color): void {
    const col = typeof color === 'number' ? tmpColor.setHex(color) : color;
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let k = 0; k < 3; k++) this.col.push(col.r, col.g, col.b);
  }

  /** Axis-aligned box (in builder space) centred at (x, y, z). */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number | THREE.Color): void {
    const x0 = x - sx / 2, x1 = x + sx / 2;
    const y0 = y - sy / 2, y1 = y + sy / 2;
    const z0 = z - sz / 2, z1 = z + sz / 2;
    // top, bottom, +x, -x, +z, -z
    this.quad([x0, y1, z0], [x1, y1, z0], [x0, y1, z1], [x1, y1, z1], color);
    this.quad([x1, y0, z0], [x0, y0, z0], [x1, y0, z1], [x0, y0, z1], color);
    this.quad([x1, y1, z0], [x1, y0, z0], [x1, y1, z1], [x1, y0, z1], color);
    this.quad([x0, y0, z0], [x0, y1, z0], [x0, y0, z1], [x0, y1, z1], color);
    this.quad([x0, y1, z1], [x1, y1, z1], [x0, y0, z1], [x1, y0, z1], color);
    this.quad([x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0], color);
  }

  get empty(): boolean {
    return this.pos.length === 0;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

/** Converts a geometry to non-indexed and paints it with a flat vertex colour. */
export function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  const c = new THREE.Color(color);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) arr.set([c.r, c.g, c.b], k * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  return g;
}

/** Merges coloured, non-indexed geometries into one (position + colour). */
export function mergeColoured(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let count = 0;
  for (const p of parts) count += p.getAttribute('position').count;
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  let o = 0;
  for (const p of parts) {
    pos.set(p.getAttribute('position').array as Float32Array, o * 3);
    col.set(p.getAttribute('color').array as Float32Array, o * 3);
    o += p.getAttribute('position').count;
    p.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
