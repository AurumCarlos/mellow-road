/**
 * Lap timing on a circuit, driven by the car's unrolled arc length s (which
 * keeps growing lap after lap). A lap counts when s passes a new multiple of
 * the lap length; the crossing time is interpolated within the step. Going
 * back over the line, cutting the track or using the soft respawn voids the
 * lap in progress (it still counts, without a time).
 */
export class LapTimer {
  /** Laps completed. */
  laps = 0;
  /** Time of the lap in progress (null before the first crossing). */
  current: number | null = null;
  last: number | null = null;
  lastValid = false;
  best: number | null;
  valid = true;
  private top: number | null = null;

  constructor(
    readonly length: number,
    best: number | null = null,
  ) {
    this.best = best;
  }

  invalidate(): void {
    this.valid = false;
  }

  /** Returns 'lap' when a lap was completed this step, 'best' when it is also a new record. */
  update(dt: number, sPrev: number, s: number): 'lap' | 'best' | null {
    if (this.current !== null) this.current += dt;
    // A jump far beyond what the car can travel in one step means the track was cut.
    const cut = Math.abs(s - sPrev) > 40;
    if (cut) this.valid = false;
    const idx = Math.floor(s / this.length);
    if (this.top === null) this.top = Math.floor(sPrev / this.length);
    if (idx < this.top) this.valid = false;
    if (idx <= this.top) return null;
    this.top = idx;
    // Fraction of this step spent before the line.
    const line = idx * this.length;
    const f = s > sPrev ? Math.min(1, Math.max(0, (line - sPrev) / (s - sPrev))) : 1;
    let result: 'lap' | 'best' | null = null;
    if (this.current !== null) {
      const t = this.current - dt * (1 - f);
      this.laps++;
      this.last = t;
      this.lastValid = this.valid;
      result = 'lap';
      if (this.valid && (this.best === null || t < this.best)) {
        this.best = t;
        result = 'best';
      }
    }
    this.current = dt * (1 - f);
    // Reaching the line by cutting across starts a lap that cannot count either.
    this.valid = !cut;
    return result;
  }
}

/** m:ss.mmm */
export function formatLap(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
