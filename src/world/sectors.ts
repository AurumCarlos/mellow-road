/**
 * The three timing sectors of a circuit and the colours of their times, as on
 * an F1 timing screen adapted to solo play:
 *  - purple: best time ever set in that sector on this circuit with this car;
 *  - green: best time of the current session;
 *  - yellow: slower.
 * Only valid laps set records; an invalid lap shows its sectors in yellow.
 */

export const SECTOR_COUNT = 3;

export type SectorColor = 'purple' | 'green' | 'yellow';

/**
 * Real sector boundaries per circuit id: distances from the line (m) where
 * sectors 2 and 3 start. Circuits missing here are split in thirds.
 */
export const SECTOR_OVERRIDES: Readonly<Record<string, readonly [number, number]>> = {};

/** Distances from the line where sectors 2 and 3 start. */
export function sectorBounds(circuitId: string, lapLength: number): [number, number] {
  const o = SECTOR_OVERRIDES[circuitId];
  if (o && o[0] > 0 && o[0] < o[1] && o[1] < lapLength) return [o[0], o[1]];
  return [lapLength / 3, (2 * lapLength) / 3];
}

/** Best sector times: all-time (saved) and for this session. */
export class SectorRecords {
  /** All-time best of each sector (s), null when never set. */
  readonly best: (number | null)[];
  /** Best of each sector during this session. */
  readonly session: (number | null)[] = new Array(SECTOR_COUNT).fill(null);

  constructor(saved: readonly (number | null)[] | null = null) {
    this.best = new Array(SECTOR_COUNT).fill(null);
    if (saved) for (let i = 0; i < SECTOR_COUNT; i++) this.best[i] = validTime(saved[i]) ? saved[i] : null;
  }

  /** Colour of a sector time against the records set so far. */
  color(sector: number, t: number): SectorColor {
    const best = this.best[sector];
    if (best === null || t < best) return 'purple';
    const session = this.session[sector];
    if (session === null || t < session) return 'green';
    return 'yellow';
  }

  /**
   * Records the sectors of a completed lap; an invalid lap records nothing.
   * Returns true when an all-time record was beaten (to save them).
   */
  commit(times: readonly (number | null)[], valid: boolean): boolean {
    if (!valid) return false;
    let improved = false;
    for (let i = 0; i < SECTOR_COUNT; i++) {
      const t = times[i];
      if (!validTime(t)) continue;
      const session = this.session[i];
      if (session === null || t < session) this.session[i] = t;
      const best = this.best[i];
      if (best === null || t < best) {
        this.best[i] = t;
        improved = true;
      }
    }
    return improved;
  }
}

function validTime(t: number | null | undefined): t is number {
  return typeof t === 'number' && Number.isFinite(t) && t > 0;
}
