import { describe, expect, it } from 'vitest';
import { CROSSFADE_WIDTH, ENGINE_BANKS, ENGINE_SMOOTHING, bankMix, dominantLoop, engineLevels } from '../src/core/audio';
import { EngineFx } from '../src/core/engineFx';
import { f1 } from '../src/modes/f1';
import { CarPhysics, type Controls } from '../src/vehicle/carPhysics';

describe('F1 engine bank', () => {
  const loops = ENGINE_BANKS.f1;
  const e = f1.car.engine;

  it('keeps the loudest loop near its recorded speed from idle to the redline', () => {
    let lo = Infinity;
    let hi = 0;
    for (let rpm = e.idleRpm; rpm <= e.redlineRpm; rpm += 25) {
      const top = dominantLoop(loops, rpm, e.sound.cylinders, CROSSFADE_WIDTH.f1)!;
      lo = Math.min(lo, top.rate);
      hi = Math.max(hi, top.rate);
    }
    console.log('F1 bank: loudest loop plays at', lo.toFixed(3), 'to', hi.toFixed(3), '× its recorded speed');
    expect(lo).toBeGreaterThanOrEqual(0.8);
    expect(hi).toBeLessThanOrEqual(1.25);
  });

  it('crossfades with constant power', () => {
    for (let rpm = e.idleRpm; rpm <= e.redlineRpm; rpm += 100) {
      const power = bankMix(loops, rpm, e.sound.cylinders, CROSSFADE_WIDTH.f1).reduce((s, m) => s + m.weight * m.weight, 0);
      expect(power).toBeCloseTo(1, 6);
    }
  });

  it('ships every loop', () => {
    const files = Object.keys(import.meta.glob('../public/sounds/*.mp3')).map((f) => f.replace(/^.*\/|\.mp3$/g, ''));
    expect(loops.length).toBeGreaterThanOrEqual(5);
    for (const l of loops) expect(files).toContain(l.file);
  });
});

describe('F1 gearshifts sound continuous', () => {
  const p = f1.car;
  const sound = p.engine.sound;
  const FPS = 60;

  /**
   * Drives the F1 car at 240 Hz and feeds its sound 60 times a second, as the
   * game does. Returns, per sound frame, the gear, the loudest loop's weight
   * and the engine level in dB: the bus and recording gains, smoothed with
   * the time constants the audio engine applies to them.
   */
  function drive(startKmh: number, gear: number, ctl: (kmh: number) => Partial<Controls>, until: (kmh: number) => boolean) {
    const car = new CarPhysics(p);
    car.reset(0, 0, 0, startKmh / 3.6);
    car.gearbox.gear = gear;
    car.rpm = car.gearbox.wheelRpm(car.vx);
    const fx = new EngineFx();
    const frames: { t: number; gear: number; top: number; db: number }[] = [];
    let bus = 1;
    let smp = engineLevels({ throttle: 1, level: 1, chop: 0 }).samples;
    const dt = 1 / 240;
    for (let i = 0; i < 240 * 20 && !until(car.vx * 3.6); i++) {
      car.step(dt, { steer: 0, throttle: 0, brake: 0, handbrake: 0, ...ctl(car.vx * 3.6) }, { abs: true, autoGear: true, help: 0 });
      if (i % (240 / FPS)) continue;
      const shape = fx.update(1 / FPS, { gear: car.gearbox.gear, shifting: car.gearbox.shifting, rpm: car.rpm, throttle: car.throttleOut, redlineRpm: p.engine.redlineRpm, sound }, false);
      const target = engineLevels(shape);
      bus += (target.bus - bus) * (1 - Math.exp(-1 / FPS / ENGINE_SMOOTHING.bus));
      smp += (target.samples - smp) * (1 - Math.exp(-1 / FPS / ENGINE_SMOOTHING.load));
      const mix = bankMix(ENGINE_BANKS.f1, car.rpm, sound.cylinders, CROSSFADE_WIDTH.f1);
      frames.push({ t: i * dt, gear: car.gearbox.gear, top: Math.max(...mix.map((m) => m.weight)), db: 20 * Math.log10(bus * smp) });
    }
    return frames;
  }

  /** For each gearshift: how deep the level dips below its value just before, and for how long more than 2 dB. */
  function shifts(frames: ReturnType<typeof drive>) {
    const out: { t: number; up: boolean; dip: number; under: number; mixed: number }[] = [];
    for (let i = 1; i < frames.length; i++) {
      if (frames[i].gear === frames[i - 1].gear) continue;
      const before = frames[i - 1].db;
      const after = frames.slice(i, i + 0.2 * FPS);
      const around = frames.slice(Math.max(0, i - 0.05 * FPS), i + 0.2 * FPS);
      out.push({
        t: frames[i].t,
        up: frames[i].gear > frames[i - 1].gear,
        dip: before - Math.min(...after.map((f) => f.db)),
        under: (after.filter((f) => f.db < before - 2).length * 1000) / FPS,
        // Lowest weight of the loudest loop: below 1, two loops overlap.
        mixed: Math.min(...around.map((f) => f.top)),
      });
    }
    return out;
  }

  it('upshifts under full throttle from 80 to 300 km/h barely dip and never sweep a crossfade', () => {
    const s = shifts(drive(80, 3, () => ({ throttle: 1 }), (kmh) => kmh >= 300)).filter((x) => x.up);
    console.log('F1 upshifts:', s.map((x) => `${x.t.toFixed(2)}s -${x.dip.toFixed(1)} dB ${x.under.toFixed(0)} ms`).join(' | '));
    expect(s.length).toBeGreaterThanOrEqual(6);
    for (const x of s) {
      expect(x.dip).toBeLessThan(4);
      expect(x.under).toBeLessThanOrEqual(25);
      expect(x.mixed).toBeGreaterThan(0.99);
    }
  });

  it('downshifts under full braking from 300 to 90 km/h never sweep a crossfade', () => {
    const s = shifts(drive(300, 8, () => ({ brake: 1 }), (kmh) => kmh <= 90)).filter((x) => !x.up);
    expect(s.length).toBeGreaterThanOrEqual(5);
    for (const x of s) expect(x.mixed).toBeGreaterThan(0.99);
  });
});
