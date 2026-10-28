/**
 * Rigid-body impulse response in the ground plane.
 *
 * Planar conventions (matching the vehicle model): the velocity of a point at
 * offset r from the centre of mass is v + ω·(r_z, −r_x), and the torque of a
 * force J applied at r is cross(r, J) = r_z·J_x − r_x·J_z. With these, the
 * normal impulse that makes the bodies bounce with restitution e is
 *
 *   j = −(1 + e)·(v_rel · n) / (1/m_a + 1/m_b + (r_a × n)²/I_a + (r_b × n)²/I_b)
 *
 * followed by a Coulomb-limited friction impulse along the tangent, which is
 * what makes cars rip and spin instead of simply bouncing.
 */
export interface Body {
  x: number;
  z: number;
  vx: number;
  vz: number;
  w: number;
  invMass: number;
  invInertia: number;
}

const cross = (rx: number, rz: number, nx: number, nz: number): number => rz * nx - rx * nz;

function applyImpulse(b: Body, rx: number, rz: number, jx: number, jz: number): void {
  b.vx += jx * b.invMass;
  b.vz += jz * b.invMass;
  b.w += cross(rx, rz, jx, jz) * b.invInertia;
}

/**
 * Resolves a contact between A and B (normal from A to B). Returns the
 * normal impulse magnitude (0 if the bodies were already separating).
 */
export function resolveContact(a: Body, b: Body, px: number, pz: number, nx: number, nz: number, e: number, mu: number): number {
  const rax = px - a.x, raz = pz - a.z;
  const rbx = px - b.x, rbz = pz - b.z;
  const relX = b.vx + b.w * rbz - (a.vx + a.w * raz);
  const relZ = b.vz - b.w * rbx - (a.vz - a.w * rax);
  const vn = relX * nx + relZ * nz;
  if (vn >= 0) return 0;
  const can = cross(rax, raz, nx, nz);
  const cbn = cross(rbx, rbz, nx, nz);
  const k = a.invMass + b.invMass + can * can * a.invInertia + cbn * cbn * b.invInertia;
  const j = (-(1 + e) * vn) / k;
  applyImpulse(a, rax, raz, -j * nx, -j * nz);
  applyImpulse(b, rbx, rbz, j * nx, j * nz);

  // Friction along the tangent of the new relative velocity.
  const rX = b.vx + b.w * rbz - (a.vx + a.w * raz);
  const rZ = b.vz - b.w * rbx - (a.vz - a.w * rax);
  const vn2 = rX * nx + rZ * nz;
  let tx = rX - vn2 * nx;
  let tz = rZ - vn2 * nz;
  const tl = Math.hypot(tx, tz);
  if (tl > 1e-6) {
    tx /= tl;
    tz /= tl;
    const cat = cross(rax, raz, tx, tz);
    const cbt = cross(rbx, rbz, tx, tz);
    const kt = a.invMass + b.invMass + cat * cat * a.invInertia + cbt * cbt * b.invInertia;
    let jt = -tl / kt;
    jt = Math.max(-mu * j, Math.min(mu * j, jt));
    applyImpulse(a, rax, raz, -jt * tx, -jt * tz);
    applyImpulse(b, rbx, rbz, jt * tx, jt * tz);
  }
  return j;
}

/** Pushes bodies apart along n in proportion to their inverse masses. */
export function separate(a: Body, b: Body, nx: number, nz: number, depth: number): void {
  const total = a.invMass + b.invMass;
  if (total <= 0) return;
  const d = Math.max(0, depth - 0.01);
  a.x -= nx * d * (a.invMass / total);
  a.z -= nz * d * (a.invMass / total);
  b.x += nx * d * (b.invMass / total);
  b.z += nz * d * (b.invMass / total);
}

/** An immovable body (guard rail). */
export function staticBody(x: number, z: number): Body {
  return { x, z, vx: 0, vz: 0, w: 0, invMass: 0, invInertia: 0 };
}
