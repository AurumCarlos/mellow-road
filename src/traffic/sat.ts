/**
 * Oriented boxes in the ground plane and the Separating Axis Theorem.
 *
 * Two convex shapes are disjoint iff there is an axis on which their
 * projections do not overlap. For rectangles, only the 4 edge normals (2 per
 * box) need testing. The axis with the smallest overlap gives the collision
 * normal and penetration depth; the contact point is the corner of the
 * "incident" box that digs deepest into the other one.
 *
 * Convention: heading h, forward = (sin h, cos h), left = (cos h, −sin h).
 */
export interface OBB {
  x: number;
  z: number;
  heading: number;
  /** Half length (along forward). */
  hl: number;
  /** Half width (along left). */
  hw: number;
}

export interface Contact {
  /** Unit normal pointing from A towards B. */
  nx: number;
  nz: number;
  depth: number;
  /** Contact point (world). */
  px: number;
  pz: number;
}

export function corners(o: OBB, out: number[] = []): number[] {
  const fx = Math.sin(o.heading), fz = Math.cos(o.heading);
  const lx = Math.cos(o.heading), lz = -Math.sin(o.heading);
  let k = 0;
  for (const sf of [1, -1]) {
    for (const sl of [1, -1]) {
      out[k++] = o.x + fx * o.hl * sf + lx * o.hw * sl;
      out[k++] = o.z + fz * o.hl * sf + lz * o.hw * sl;
    }
  }
  return out;
}

const ca: number[] = [];
const cb: number[] = [];

/** Projection half-extent of a box on an axis. */
function radius(o: OBB, ax: number, az: number): number {
  const fx = Math.sin(o.heading), fz = Math.cos(o.heading);
  return o.hl * Math.abs(fx * ax + fz * az) + o.hw * Math.abs(fz * ax - fx * az);
}

export function obbOverlap(a: OBB, b: OBB): Contact | null {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const axes = [
    [Math.sin(a.heading), Math.cos(a.heading)],
    [Math.cos(a.heading), -Math.sin(a.heading)],
    [Math.sin(b.heading), Math.cos(b.heading)],
    [Math.cos(b.heading), -Math.sin(b.heading)],
  ];
  let best = Infinity;
  let bx = 0, bz = 0, bIdx = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, az] = axes[i];
    const d = dx * ax + dz * az;
    const overlap = radius(a, ax, az) + radius(b, ax, az) - Math.abs(d);
    if (overlap <= 0) return null; // separating axis found
    if (overlap < best) {
      best = overlap;
      const s = d >= 0 ? 1 : -1;
      bx = ax * s;
      bz = az * s;
      bIdx = i;
    }
  }
  // Incident box: the one whose face is NOT the reference face.
  corners(a, ca);
  corners(b, cb);
  let px = 0, pz = 0;
  if (bIdx < 2) {
    // Reference face on A: deepest corner of B along −n.
    let m = Infinity;
    for (let k = 0; k < 4; k++) {
      const p = cb[k * 2] * bx + cb[k * 2 + 1] * bz;
      if (p < m) {
        m = p;
        px = cb[k * 2];
        pz = cb[k * 2 + 1];
      }
    }
    px -= (bx * best) / 2;
    pz -= (bz * best) / 2;
  } else {
    let m = -Infinity;
    for (let k = 0; k < 4; k++) {
      const p = ca[k * 2] * bx + ca[k * 2 + 1] * bz;
      if (p > m) {
        m = p;
        px = ca[k * 2];
        pz = ca[k * 2 + 1];
      }
    }
    px += (bx * best) / 2;
    pz += (bz * best) / 2;
  }
  return { nx: bx, nz: bz, depth: best, px, pz };
}
