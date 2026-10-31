import { describe, expect, it } from 'vitest';
import { ENGINE_BANKS, bankMix, dominantLoop } from '../src/core/audio';
import { f1 } from '../src/modes/f1';

describe('F1 engine bank', () => {
  const loops = ENGINE_BANKS.f1;
  const e = f1.car.engine;

  it('keeps the loudest loop near its recorded speed from idle to the redline', () => {
    let lo = Infinity;
    let hi = 0;
    for (let rpm = e.idleRpm; rpm <= e.redlineRpm; rpm += 25) {
      const top = dominantLoop(loops, rpm, e.sound.cylinders)!;
      lo = Math.min(lo, top.rate);
      hi = Math.max(hi, top.rate);
    }
    console.log('F1 bank: loudest loop plays at', lo.toFixed(3), 'to', hi.toFixed(3), '× its recorded speed');
    expect(lo).toBeGreaterThanOrEqual(0.8);
    expect(hi).toBeLessThanOrEqual(1.25);
  });

  it('crossfades with constant power', () => {
    for (let rpm = e.idleRpm; rpm <= e.redlineRpm; rpm += 100) {
      const power = bankMix(loops, rpm, e.sound.cylinders).reduce((s, m) => s + m.weight * m.weight, 0);
      expect(power).toBeCloseTo(1, 6);
    }
  });

  it('ships every loop', () => {
    const files = Object.keys(import.meta.glob('../public/sounds/*.mp3')).map((f) => f.replace(/^.*\/|\.mp3$/g, ''));
    expect(loops.length).toBeGreaterThanOrEqual(5);
    for (const l of loops) expect(files).toContain(l.file);
  });
});
