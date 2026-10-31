import { describe, expect, it } from 'vitest';
import { EngineEventDetector, type EngineEvent, type EngineSample } from '../src/core/engineEvents';
import { EngineFx, type EngineFxFrame } from '../src/core/engineFx';
import { f1 } from '../src/modes/f1';

const REDLINE = 12800;

function feed(d: EngineEventDetector, frames: Partial<EngineSample>[]): EngineEvent[] {
  let last: EngineSample = { gear: 3, rpm: 9000, throttle: 1, shifting: false };
  const events: EngineEvent[] = [];
  for (const f of frames) {
    last = { ...last, ...f };
    events.push(...d.step(last));
  }
  return events;
}

/** n identical frames. */
const hold = (n: number, f: Partial<EngineSample>) => Array.from({ length: n }, () => f);

describe('engine sound events', () => {
  it('an upshift produces exactly one upshift event', () => {
    const d = new EngineEventDetector(REDLINE);
    const events = feed(d, [
      ...hold(10, { gear: 3, rpm: 12300, throttle: 1 }),
      // The shift: gear changes, drive cut for a few frames, revs drop.
      { gear: 4, rpm: 12000, throttle: 0, shifting: true },
      ...hold(4, { gear: 4, rpm: 10500, throttle: 0, shifting: true }),
      ...hold(10, { gear: 4, rpm: 10600, throttle: 1, shifting: false }),
    ]);
    expect(events).toEqual(['upshift']);
    expect(d.counts.upshift).toBe(1);
    expect(d.counts.overrun).toBe(0);
  });

  it('a downshift produces one downshift event', () => {
    const d = new EngineEventDetector(REDLINE);
    const events = feed(d, [
      ...hold(5, { gear: 5, rpm: 9000, throttle: 0 }),
      { gear: 4, rpm: 10300, throttle: 0, shifting: true },
      ...hold(5, { gear: 4, rpm: 10300, throttle: 0, shifting: false }),
    ]);
    expect(events).toEqual(['downshift']);
  });

  it('selecting reverse is not a downshift', () => {
    const d = new EngineEventDetector(REDLINE);
    expect(feed(d, [{ gear: 1, rpm: 4000, throttle: 0 }, { gear: -1, rpm: 4000, throttle: 0 }])).toEqual([]);
  });

  it('lifting off at high revs makes the exhaust pop, once', () => {
    const d = new EngineEventDetector(REDLINE);
    const events = feed(d, [...hold(10, { rpm: 11800, throttle: 1 }), ...hold(10, { rpm: 11500, throttle: 0 })]);
    expect(events).toEqual(['overrun']);
  });

  it('lifting off at low revs does not pop', () => {
    const d = new EngineEventDetector(REDLINE);
    const events = feed(d, [...hold(10, { rpm: 6000, throttle: 1 }), ...hold(10, { rpm: 5800, throttle: 0 })]);
    expect(events).toEqual([]);
    expect(d.counts.overrun).toBe(0);
  });

  it('the throttle cut of an upshift is not a lift-off', () => {
    const d = new EngineEventDetector(REDLINE);
    const events = feed(d, [
      ...hold(5, { gear: 6, rpm: 12300, throttle: 1 }),
      ...hold(4, { gear: 7, rpm: 11000, throttle: 0, shifting: true }),
      ...hold(5, { gear: 7, rpm: 11000, throttle: 1, shifting: false }),
    ]);
    expect(events).not.toContain('overrun');
  });

  it('the rev limiter is only detected at full throttle', () => {
    const part = new EngineEventDetector(REDLINE);
    expect(feed(part, hold(20, { rpm: REDLINE, throttle: 0.6 }))).toEqual([]);
    expect(part.atLimiter).toBe(false);

    const full = new EngineEventDetector(REDLINE);
    // Revs bouncing on the limiter: one event, and the state holds.
    const events = feed(full, [...hold(10, { rpm: REDLINE * 1.01, throttle: 1 }), ...hold(10, { rpm: REDLINE * 0.985, throttle: 1 })]);
    expect(events).toEqual(['limiter']);
    expect(full.atLimiter).toBe(true);
    feed(full, [{ rpm: REDLINE * 0.98, throttle: 0.5 }]);
    expect(full.atLimiter).toBe(false);
  });

  it('each car has its own sound state (several cars heard at once)', () => {
    const sound = f1.car.engine.sound;
    const frame = (gear: number, rpm: number, throttle: number): EngineFxFrame => ({ gear, rpm, throttle, shifting: false, redlineRpm: REDLINE, sound });
    const a = new EngineFx();
    const b = new EngineFx();
    // Without an audio context they only detect: car A shifts up and hits the limiter, car B cruises.
    a.update(1 / 60, frame(3, 12000, 1), false);
    b.update(1 / 60, frame(5, 9000, 0.5), false);
    a.update(1 / 60, frame(4, 12900, 1), false);
    const shape = a.update(1 / 60, frame(4, 12900, 1), false);
    b.update(1 / 60, frame(5, 9100, 0.5), false);
    expect(a.counts).toMatchObject({ upshift: 1, limiter: 1, pops: 0 });
    expect(b.counts).toMatchObject({ upshift: 0, limiter: 0 });
    expect(shape.chop).toBeGreaterThan(0);
  });

  it('reset forgets the previous gear but keeps the counters', () => {
    const d = new EngineEventDetector(REDLINE);
    feed(d, [{ gear: 3 }, { gear: 4 }]);
    d.reset();
    // A new session starts in first: not a downshift.
    expect(feed(d, [{ gear: 1, rpm: 4000, throttle: 0 }])).toEqual([]);
    expect(d.counts.upshift).toBe(1);
    d.resetCounts();
    expect(d.counts.upshift).toBe(0);
  });
});
