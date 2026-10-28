import { describe, expect, it } from 'vitest';
import { keyboardBot } from './bot';
import { approach } from '../src/core/math';
import { drift } from '../src/modes/drift';
import { f1 } from '../src/modes/f1';
import { highway } from '../src/modes/highway';
import { CarPhysics } from '../src/vehicle/carPhysics';

/** Effective aid at the default "Aide à la conduite" (70 %) for a mode. */
const defaultHelp = (scale: number) => Math.min(1, 0.7 * scale);
const SEEDS = ['douce', 'aube-12', 'lac-7'];

describe('driving aids, played like a keyboard player', () => {
  it('F1: entering corners 50 % too fast understeers instead of spinning', () => {
    for (const seed of SEEDS) {
      const raw = keyboardBot(f1, 60, { seed, aggression: 1.5, assists: { help: 0 } });
      const aided = keyboardBot(f1, 60, { seed, aggression: 1.5, assists: { help: defaultHelp(f1.assistScale) } });
      console.log(`F1 ${seed}: spins without aid ${raw.spins}, with aid ${aided.spins} (max slip ${((aided.maxBeta * 180) / Math.PI).toFixed(0)}°)`);
      expect(aided.spins).toBe(0);
      expect(aided.distance).toBeGreaterThan(raw.distance * 0.95);
    }
  });

  it('Drift: a keyboard player holding the throttle drifts most of the time without spinning', () => {
    for (const seed of SEEDS) {
      const raw = keyboardBot(drift, 60, { seed, drift: true, assists: { help: 0 } });
      const aided = keyboardBot(drift, 60, { seed, drift: true, assists: { help: defaultHelp(drift.assistScale) } });
      console.log(`Drift ${seed}: spins without aid ${raw.spins}, with aid ${aided.spins}; sliding ${aided.driftTime.toFixed(0)} s of 60, off road ${aided.offroadTime.toFixed(1)} s`);
      expect(aided.spins).toBe(0);
      expect(aided.driftTime).toBeGreaterThan(35);
      expect(aided.offroadTime).toBeLessThan(10);
    }
  });

  it('Highway: with the default aid a violent flick slides progressively instead of spinning', () => {
    const help = defaultHelp(highway.assistScale);
    const slip = [90, 150, 180, 200].map((kmh) => {
      const car = new CarPhysics(highway.car);
      car.reset(0, 0, 0, kmh / 3.6);
      car.gearbox.gear = 5;
      let s = 0;
      let max = 0;
      const dt = 1 / 240;
      for (let i = 0; i < 960; i++) {
        const t = i * dt;
        s = approach(s, t < 0.45 ? 1 : t < 0.9 ? -1 : 0, 6 * dt);
        car.step(dt, { steer: s, throttle: 0.2, brake: 0, handbrake: 0 }, { abs: true, autoGear: true, help });
        max = Math.max(max, Math.abs(car.slipAngle));
      }
      return (max * 180) / Math.PI;
    });
    console.log('highway flick with default aid, max slip at 90/150/180/200 km/h:', slip.map((v) => v.toFixed(0)).join(' / '));
    for (let k = 1; k < slip.length; k++) expect(slip[k]).toBeGreaterThanOrEqual(slip[k - 1] - 0.5);
    expect(slip[2]).toBeGreaterThan(8);
    expect(slip[3]).toBeLessThan(40);
  });
});
