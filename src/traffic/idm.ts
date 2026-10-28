/**
 * Intelligent Driver Model (Treiber et al., 2000).
 *
 *   a = a_max · [ 1 − (v / v0)^δ − (s* / s)² ]
 *   s* = s0 + max(0, v·T + v·Δv / (2·√(a_max·b)))
 *
 * The first term accelerates towards the desired speed v0; the second brakes
 * when the actual gap s is smaller than the desired dynamic gap s*, which
 * grows with speed (time headway T) and with the closing speed Δv. The
 * result is smooth, collision-free car following without explicit states.
 */
export interface IdmParams {
  /** Max acceleration (m/s²). */
  a: number;
  /** Comfortable deceleration (m/s²). */
  b: number;
  /** Desired time headway (s). */
  T: number;
  /** Jam distance (m). */
  s0: number;
  delta: number;
}

export const IDM_CAR: IdmParams = { a: 1.4, b: 2.2, T: 1.3, s0: 2.5, delta: 4 };
export const IDM_TRUCK: IdmParams = { a: 0.7, b: 1.6, T: 1.7, s0: 3.5, delta: 4 };

/** Hard physical limit applied after the model (emergency braking). */
export const IDM_MAX_DECEL = 9;

/**
 * @param v current speed
 * @param v0 desired speed
 * @param gap bumper-to-bumper distance to the leader (Infinity if none)
 * @param dv closing speed v − v_leader
 */
export function idmAccel(v: number, v0: number, gap: number, dv: number, p: IdmParams): number {
  const free = 1 - Math.pow(Math.max(0, v) / Math.max(v0, 0.1), p.delta);
  let interaction = 0;
  if (Number.isFinite(gap)) {
    const sStar = p.s0 + Math.max(0, v * p.T + (v * dv) / (2 * Math.sqrt(p.a * p.b)));
    interaction = (sStar / Math.max(gap, 0.2)) ** 2;
  }
  return Math.max(-IDM_MAX_DECEL, p.a * (free - interaction));
}
