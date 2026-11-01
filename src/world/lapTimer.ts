/**
 * Lap timing on a circuit, driven by the car's unrolled arc length s (which
 * keeps growing lap after lap). A lap counts when s passes a new multiple of
 * the lap length; the crossing time is interpolated within the step. Going
 * back over the line, cutting the track or using the soft respawn voids the
 * lap in progress (it still counts, without a time).
 *
 * The lap is split in sectors at fixed distances from the line (`bounds`,
 * thirds by default); each sector time is interpolated at its boundary the
 * same way as the line.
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
  /** Arc length of the line that started the lap in progress (null before the first crossing). */
  lineS: number | null = null;
  /** Sector times of the lap in progress (null until each sector is closed). */
  sectors: (number | null)[];
  /** Sector times of the last completed lap (null for a sector missed by cutting the track). */
  lastSectors: (number | null)[] | null = null;
  /** Distances from the line where sectors 2, 3, … start. */
  readonly bounds: readonly number[];
  private top: number | null = null;
  private nextSector = 0;
  private sectorStart = 0;

  constructor(
    readonly length: number,
    best: number | null = null,
    bounds: readonly number[] = [length / 3, (2 * length) / 3],
  ) {
    this.best = best;
    this.bounds = bounds;
    this.sectors = new Array(bounds.length + 1).fill(null);
  }

  invalidate(): void {
    this.valid = false;
  }

  /**
   * Returns 'lap' when a lap was completed this step, 'best' when it is also a new record.
   * @param leap s may jump this step without cutting the track: the car is in a pit lane that runs inside a
   * corner, where its nearest point of the lap sweeps round it
   */
  update(dt: number, sPrev: number, s: number, leap = false): 'lap' | 'best' | null {
    if (this.current !== null) this.current += dt;
    // A jump far beyond what the car can travel in one step means the track was cut.
    const cut = !leap && Math.abs(s - sPrev) > 40;
    if (cut) this.valid = false;
    const idx = Math.floor(s / this.length);
    if (this.top === null) this.top = Math.floor(sPrev / this.length);
    if (idx < this.top) this.valid = false;
    if (idx <= this.top) {
      this.closeSectors(dt, sPrev, s);
      return null;
    }
    this.top = idx;
    const line = idx * this.length;
    let result: 'lap' | 'best' | null = null;
    if (this.current !== null) {
      const t = crossingTime(this.current, dt, sPrev, s, line);
      this.laps++;
      this.last = t;
      this.lastValid = this.valid;
      result = 'lap';
      if (this.valid && (this.best === null || t < this.best)) {
        this.best = t;
        result = 'best';
      }
      // The last sector ends on the line; a sector skipped by a cut has no time.
      if (this.nextSector === this.bounds.length) this.sectors[this.bounds.length] = t - this.sectorStart;
      this.lastSectors = this.sectors;
    }
    this.current = sinceCrossing(dt, sPrev, s, line);
    this.lineS = line;
    this.sectors = new Array(this.bounds.length + 1).fill(null);
    this.nextSector = 0;
    this.sectorStart = 0;
    // Reaching the line by cutting across starts a lap that cannot count either.
    this.valid = !cut;
    return result;
  }

  private closeSectors(dt: number, sPrev: number, s: number): void {
    if (this.current === null || this.lineS === null) return;
    while (this.nextSector < this.bounds.length) {
      const mark = this.lineS + this.bounds[this.nextSector];
      if (s < mark) break;
      const t = crossingTime(this.current, dt, sPrev, s, mark);
      this.sectors[this.nextSector] = t - this.sectorStart;
      this.sectorStart = t;
      this.nextSector++;
    }
  }
}

/**
 * Time spent past a mark crossed during the last step, the car going from
 * sPrev to s in dt (linear within the step).
 */
export function sinceCrossing(dt: number, sPrev: number, s: number, mark: number): number {
  const f = s > sPrev ? Math.min(1, Math.max(0, (mark - sPrev) / (s - sPrev))) : 1;
  return dt * (1 - f);
}

/** Clock time of a mark crossed during the last step, `tEnd` being the clock at the end of the step. */
export function crossingTime(tEnd: number, dt: number, sPrev: number, s: number, mark: number): number {
  return tEnd - sinceCrossing(dt, sPrev, s, mark);
}

/** m:ss.mmm */
export function formatLap(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

/** Sector time: ss.mmm, or m:ss.mmm past a minute. */
export function formatSector(t: number): string {
  return t < 60 ? t.toFixed(3) : formatLap(t);
}

/** Gap to the reference lap: "−0.214" / "+0.388" (typographic minus). */
export function formatDelta(d: number): string {
  const ms = Math.round(d * 1000);
  return `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(3)}`;
}
