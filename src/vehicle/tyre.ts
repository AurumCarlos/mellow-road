/**
 * Tyre model: simplified Pacejka "magic formula" with combined slip.
 *
 *   F(s) = D · sin(C · atan(B·s − E·(B·s − atan(B·s))))      with D = μ·Fz
 *
 * B sets the cornering stiffness, C the curve shape, E how fast the force
 * falls off after the peak. A strong fall-off is what makes a tyre "let go":
 * past the peak, more slip means less force, so a slide feeds itself.
 *
 * Combined slip (similarity method): the longitudinal slip ratio κ and the
 * slip angle α are each normalised by their own peak value, giving a slip
 * vector (κ/κp, α/αp). Its length ρ is fed through the lateral curve (at the
 * equivalent angle ρ·αp) and the resulting force is split along the slip
 * vector. A spinning or locked wheel therefore loses lateral grip naturally,
 * and pure cornering is exactly the plain lateral curve.
 */
export interface TyreParams {
  B: number;
  C: number;
  E: number;
  /** Peak friction coefficient. */
  mu: number;
  /** Grip loss per unit of relative overload (load sensitivity). */
  loadSens: number;
  /** Nominal load (N) at which μ applies unchanged. */
  nominalLoad: number;
  /** Slip ratio at peak longitudinal force. */
  kappaPeak: number;
  /** Relaxation length (m): distance the tyre needs to build lateral force. */
  relax: number;
  /** Fraction of peak force kept when fully sliding (locked or spinning). */
  slideFloor: number;
  /** Tread width (m): a wider tyre stores and sheds more heat (see tyreWear.ts). */
  width: number;
}

const clampAngle = (a: number): number => Math.max(-1.5, Math.min(1.5, a));

/** Normalised force in [-1, 1] for slip s (rad, or equivalent angle). */
export function pacejka(s: number, B: number, C: number, E: number): number {
  const x = B * s;
  return Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
}

const peakCache = new WeakMap<TyreParams, number>();

/** Slip angle (rad) at which the lateral curve peaks, found once by scanning. */
export function peakSlipAngle(t: TyreParams): number {
  let p = peakCache.get(t);
  if (p !== undefined) return p;
  let best = -Infinity;
  p = 0.1;
  for (let a = 0.005; a < 0.6; a += 0.0025) {
    const f = pacejka(a, t.B, t.C, t.E);
    if (f > best) {
      best = f;
      p = a;
    }
  }
  peakCache.set(t, p);
  return p;
}

/** Effective friction coefficient after load sensitivity: heavily loaded tyres grip less per newton. */
export function effectiveMu(t: TyreParams, fz: number): number {
  const over = fz / t.nominalLoad - 1;
  return t.mu * Math.max(0.5, 1 - t.loadSens * over);
}

export interface TyreForce {
  /** Longitudinal force along the wheel (N). */
  fx: number;
  /** Lateral force (N), opposing the slip angle. */
  fy: number;
  /** Normalised combined slip; > 1 means past the peak (sliding). */
  rho: number;
}

/**
 * @param kappa slip ratio (ω·r − v) / |v|: > 0 spinning, −1 locked
 * @param alpha slip angle (rad)
 * @param fMax μ·Fz available at this wheel
 */
export function combinedSlip(kappa: number, alpha: number, fMax: number, t: TyreParams, out: TyreForce = { fx: 0, fy: 0, rho: 0 }): TyreForce {
  const ap = peakSlipAngle(t);
  const sx = kappa / t.kappaPeak;
  const sy = alpha / ap;
  const rho = Math.hypot(sx, sy);
  out.rho = rho;
  if (rho < 1e-9) {
    out.fx = 0;
    out.fy = 0;
    return out;
  }
  // Past the peak the curve falls off, but a sliding tyre never drops below its sliding friction.
  const p = pacejka(rho * ap, t.B, t.C, t.E);
  const f = fMax * (rho > 1 ? Math.max(p, t.slideFloor) : p);
  let dx = sx / rho;
  let dy = sy / rho;
  if (rho > 1) {
    // A sliding tyre pushes against its actual slip velocity (κ, tan α), not
    // the peak-normalised one; blend towards it as the slide develops so a
    // locked wheel brakes straight whatever its steering angle.
    const tx = kappa;
    const ty = Math.tan(clampAngle(alpha));
    const tl = Math.hypot(tx, ty) || 1;
    const w = Math.min(1, rho - 1);
    dx = dx * (1 - w) + (tx / tl) * w;
    dy = dy * (1 - w) + (ty / tl) * w;
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;
  }
  out.fx = f * dx;
  out.fy = -f * dy;
  return out;
}
