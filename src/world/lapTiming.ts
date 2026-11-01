import { GhostRecorder, lapDelta, type GhostLap, type GhostPose } from './ghost';
import { LapTimer } from './lapTimer';
import { SECTOR_COUNT, SectorRecords, type SectorColor } from './sectors';

/** Saved timing of a circuit and car. */
export interface SavedTiming {
  best: number | null;
  sectors: readonly (number | null)[] | null;
  ghost: GhostLap | null;
}

/** What a step changed, for the caller to save and announce. */
export interface TimingEvents {
  /** A lap was completed ('best' when it is also the record). */
  lap: 'lap' | 'best' | null;
  /** An all-time sector record was beaten (save `records.best`). */
  sectorRecord: boolean;
  /** The completed lap became the reference lap and ghost (save `reference`). */
  reference: boolean;
}

/** One sector cell of the timing readout. */
export interface SectorCell {
  time: number | null;
  color: SectorColor | null;
}

/** How long the sectors of the lap just completed stay on screen (s). */
const SHOW_LAST = 4;

/**
 * Everything timed on a circuit, without rendering: lap and sector times,
 * sector colours, the reference lap (best lap with a recording) for the live
 * delta and the ghost, and the recording of the lap in progress. Fed with the
 * car's arc length and pose every simulation step, so a server can time a
 * race with the same code.
 */
export class LapTiming {
  readonly timer: LapTimer;
  readonly records: SectorRecords;
  /** Best lap with a recording: drives the delta and the ghost. */
  reference: GhostLap | null;
  private recorder = new GhostRecorder();
  /** Colour of each sector of the lap in progress, given when it closes. */
  private colors: (SectorColor | null)[] = new Array(SECTOR_COUNT).fill(null);
  private lastColors: (SectorColor | null)[] = new Array(SECTOR_COUNT).fill(null);
  private s = 0;
  /** Line that started the lap being recorded. */
  private line: number | null = null;

  constructor(lapLength: number, bounds: readonly [number, number], saved: SavedTiming) {
    this.timer = new LapTimer(lapLength, saved.best, bounds);
    this.records = new SectorRecords(saved.sectors);
    const g = saved.ghost;
    this.reference = g && Math.abs(g.lapLength - lapLength) < 1 ? g : null;
  }

  invalidate(): void {
    this.timer.invalidate();
  }

  /** @param leap s may jump this step (LapTimer.update): the car is in the pit lane. */
  step(dt: number, sPrev: number, s: number, pose: GhostPose, leap = false): TimingEvents {
    const timer = this.timer;
    const ev: TimingEvents = { lap: timer.update(dt, sPrev, s, leap), sectorRecord: false, reference: false };
    this.s = s;
    if (ev.lap) {
      const time = timer.last!;
      const sectors = timer.lastSectors!;
      this.lastColors = this.colors;
      // The last sector closes on the line.
      const k = SECTOR_COUNT - 1;
      this.lastColors[k] = sectors[k] === null ? null : this.records.color(k, sectors[k]!);
      ev.sectorRecord = this.records.commit(sectors, timer.lastValid);
      const lap = this.recorder.finish(time, timer.length);
      if (lap && timer.lastValid && (this.reference === null || time < this.reference.time)) {
        this.reference = lap;
        ev.reference = true;
      }
    }
    if (timer.lineS !== null && timer.current !== null) {
      if (timer.lineS !== this.line) {
        // A lap starts at the line (the out lap before it is not recorded).
        this.line = timer.lineS;
        this.recorder.begin(timer.current);
        this.colors = new Array(SECTOR_COUNT).fill(null);
      }
      this.recorder.step(dt, timer.current, sPrev - timer.lineS, s - timer.lineS, pose);
    }
    for (let i = 0; i < SECTOR_COUNT - 1; i++) {
      const t = timer.sectors[i];
      if (t !== null && this.colors[i] === null) this.colors[i] = this.records.color(i, t);
    }
    return ev;
  }

  /** Distance from the line in the lap in progress (null on the out lap). */
  get distance(): number | null {
    return this.timer.lineS === null ? null : this.s - this.timer.lineS;
  }

  /** Gap to the reference lap at the same point of the track (null without one, or on the out lap). */
  delta(): number | null {
    const d = this.distance;
    if (!this.reference || d === null || this.timer.current === null) return null;
    return lapDelta(this.reference, d, this.timer.current);
  }

  /**
   * The three sector cells to show: the lap in progress, or the lap just
   * completed during its first seconds. Sectors of an invalid lap show in
   * yellow (they set no record).
   */
  readout(): SectorCell[] {
    const t = this.timer;
    const showLast = t.lastSectors !== null && t.current !== null && t.current < SHOW_LAST && t.sectors[0] === null;
    const times = showLast ? t.lastSectors! : t.sectors;
    const colors = showLast ? this.lastColors : this.colors;
    const valid = showLast ? t.lastValid : t.valid;
    return times.map((time, i) => ({ time, color: time === null ? null : valid ? colors[i] : 'yellow' }));
  }
}
