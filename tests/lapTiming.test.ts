import { describe, expect, it } from 'vitest';
import type { GhostPose } from '../src/world/ghost';
import { LapTimer, formatDelta, formatSector } from '../src/world/lapTimer';
import { LapTiming, type SavedTiming, type TimingEvents } from '../src/world/lapTiming';
import { SECTOR_OVERRIDES, SectorRecords, sectorBounds } from '../src/world/sectors';

const NONE: SavedTiming = { best: null, sectors: null, ghost: null };
const pose = (s: number): GhostPose => ({ x: s, y: 0, z: 0, heading: 0, steer: 0, roll: 0, pitch: 0, groundRoll: 0, groundPitch: 0 });

/**
 * Drives one lap on a straight unrolled track at a speed given by the
 * distance from the line; returns the events of the step that closed it.
 */
function driveLap(t: LapTiming, state: { s: number }, speed: (d: number) => number, opts: { dt?: number; invalidAt?: number; onStep?: () => void } = {}): TimingEvents {
  const dt = opts.dt ?? 1 / 120;
  const L = t.timer.length;
  const start = Math.floor(state.s / L) + 1;
  for (;;) {
    const prev = state.s;
    const d = ((prev % L) + L) % L;
    state.s += speed(d) * dt;
    if (opts.invalidAt !== undefined && d >= opts.invalidAt) t.invalidate();
    const ev = t.step(dt, prev, state.s, pose(state.s));
    opts.onStep?.();
    if (Math.floor(state.s / L) >= start) return ev;
  }
}

describe('sectors', () => {
  it('splits a lap in thirds unless the circuit has its own sectors', () => {
    expect(Object.keys(SECTOR_OVERRIDES)).toHaveLength(0);
    expect(sectorBounds('be-1925', 7000)).toEqual([7000 / 3, 14000 / 3]);
  });

  it('times sectors from mark to mark with sub-step precision', () => {
    // An odd step puts every mark inside a step.
    const dt = 1 / 97;
    const t = new LapTimer(1000);
    let s = -100;
    while (t.laps < 2) {
      const prev = s;
      s += 50 * dt;
      t.update(dt, prev, s);
    }
    for (const x of t.lastSectors!) expect(x).toBeCloseTo(20 / 3, 9);
    expect(t.last).toBeCloseTo(20, 9);
  });

  it('times sectors of different lengths and speeds', () => {
    const timing = new LapTiming(900, [200, 500], NONE);
    const state = { s: -50 };
    const v = (d: number) => (d < 200 ? 40 : d < 500 ? 20 : 80);
    driveLap(timing, state, v);
    driveLap(timing, state, v);
    // Within a step the speed is assumed constant: about a step of error where it jumps.
    const [s1, s2, s3] = timing.timer.lastSectors!;
    expect(s1).toBeCloseTo(5, 1);
    expect(s2).toBeCloseTo(15, 1);
    expect(s3).toBeCloseTo(5, 1);
    expect(s1! + s2! + s3!).toBeCloseTo(timing.timer.last!, 9);
  });

  it('colours sectors purple, green and yellow, and an invalid lap beats no record', () => {
    // 300 m sectors; all-time records of 9 s each.
    const timing = new LapTiming(900, [300, 600], { best: 27, sectors: [9, 9, 9], ghost: null });
    const state = { s: -10 };
    const lap = (secs: [number, number, number], invalidAt?: number) =>
      driveLap(timing, state, (d) => 300 / secs[Math.min(2, Math.floor(d / 300))], { invalidAt });
    const colours = () => timing.readout().map((c) => c.color);
    lap([10, 10, 10]); // out lap, to the line

    let ev = lap([10, 10, 10]);
    expect(colours()).toEqual(['green', 'green', 'green']);
    expect(ev.sectorRecord).toBe(false);

    ev = lap([9.5, 11, 8.5]);
    expect(colours()).toEqual(['green', 'yellow', 'purple']);
    expect(ev.sectorRecord).toBe(true);
    expect(timing.records.best[2]).toBeCloseTo(8.5, 1);

    // Much faster everywhere, but off the track in the last sector: shown, not recorded.
    ev = lap([8, 8, 8], 700);
    expect(colours()).toEqual(['yellow', 'yellow', 'yellow']);
    expect(timing.readout().every((c) => c.time !== null && c.time < 8.1)).toBe(true);
    expect(ev.sectorRecord).toBe(false);
    expect(ev.lap).toBe('lap');
    expect(timing.records.best[0]).toBe(9);
    expect(timing.records.session[0]).toBeCloseTo(9.5, 1);
    expect(timing.timer.best).toBe(27);
    expect(ev.reference).toBe(false);

    // While the lap is still clean, its sectors show their colours as they close.
    let seen: (string | null)[] = [];
    driveLap(timing, state, (d) => 300 / (d < 300 ? 8.9 : 12), {
      onStep: () => {
        if (timing.timer.sectors[0] !== null && seen.length === 0) seen = colours();
      },
    });
    expect(seen).toEqual(['purple', null, null]);
  });

  it('keeps record logic apart from timing', () => {
    const r = new SectorRecords([null, 20, Number.NaN]);
    expect(r.best).toEqual([null, 20, null]);
    expect(r.color(0, 30)).toBe('purple');
    expect(r.color(1, 21)).toBe('green');
    expect(r.commit([30, 21, 15], false)).toBe(false);
    expect(r.commit([30, 21, 15], true)).toBe(true);
    expect(r.color(1, 21)).toBe('yellow');
    expect(r.color(1, 20.5)).toBe('green');
    expect(r.color(1, 19)).toBe('purple');
  });
});

describe('live delta', () => {
  const L = 1000;
  const profile = (k: number) => (d: number) => k * (40 + 20 * Math.sin((2 * Math.PI * d) / L));

  it('is absent until a reference lap exists', () => {
    const timing = new LapTiming(L, [L / 3, (2 * L) / 3], NONE);
    const state = { s: -20 };
    driveLap(timing, state, profile(1));
    let any = false;
    driveLap(timing, state, profile(1), { onStep: () => (any ||= timing.timer.laps === 0 && timing.delta() !== null) });
    expect(any).toBe(false);
    expect(timing.reference).not.toBeNull();
  });

  it('is nil replaying the reference lap, negative when faster, positive when slower', () => {
    const timing = new LapTiming(L, [L / 3, (2 * L) / 3], NONE);
    const state = { s: -20 };
    driveLap(timing, state, profile(1));
    const ev = driveLap(timing, state, profile(1));
    expect(ev.reference).toBe(true);
    const ref = timing.reference!.time;

    let worst = 0;
    driveLap(timing, state, profile(1), { onStep: () => (worst = Math.max(worst, Math.abs(timing.delta()!))) });
    expect(worst).toBeLessThan(1e-3);

    const deltas: number[] = [];
    let ev2 = driveLap(timing, state, profile(1.05), { onStep: () => deltas.push(timing.delta()!) });
    expect(deltas[deltas.length >> 1]).toBeLessThan(-0.2);
    expect(deltas[deltas.length - 10]).toBeLessThan(-0.5);
    expect(ev2.reference).toBe(true);
    expect(timing.reference!.time).toBeLessThan(ref);

    deltas.length = 0;
    ev2 = driveLap(timing, state, profile(0.9), { onStep: () => deltas.push(timing.delta()!) });
    expect(deltas[deltas.length >> 1]).toBeGreaterThan(0.5);
    expect(ev2.reference).toBe(false);
  });

  it('formats sector times and gaps', () => {
    expect(formatDelta(-0.2144)).toBe('−0.214');
    expect(formatDelta(0.388)).toBe('+0.388');
    expect(formatDelta(-0.0004)).toBe('+0.000');
    expect(formatSector(31.2041)).toBe('31.204');
    expect(formatSector(62.5)).toBe('1:02.500');
  });
});
