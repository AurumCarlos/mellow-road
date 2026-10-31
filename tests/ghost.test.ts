import { describe, expect, it } from 'vitest';
import { wrapAngle } from '../src/core/math';
import { TyreSet, TYRE_COMPOUNDS } from '../src/vehicle/tyreWear';
import { GHOST_VERSION, GhostRecorder, fromBase64, ghostPoseAt, parseGhost, sampleCount, serializeGhost, toBase64, type GhostLap, type GhostPose } from '../src/world/ghost';
import { stint, track } from './lapBot';

const blank = (): GhostPose => ({ x: 0, y: 0, z: 0, heading: 0, steer: 0, roll: 0, pitch: 0, groundRoll: 0, groundPitch: 0 });

/** A lap of a 150 m radius ring at a varying speed, with a hill and some body movement. */
function ringPose(t: number, out = blank()): GhostPose {
  const R = 150;
  const a = (40 * t + 3 * Math.sin(t)) / R; // distance / R
  out.x = R * Math.sin(a);
  out.z = R * Math.cos(a) + 1000;
  out.y = 12 * Math.sin(a * 2) - 3;
  out.heading = wrapAngle(a + Math.PI / 2);
  out.steer = 0.08 + 0.02 * Math.sin(t * 3);
  out.roll = 0.03 * Math.sin(t * 2);
  out.pitch = -0.01 * Math.cos(t * 1.5);
  out.groundRoll = 0.05;
  out.groundPitch = -0.04 * Math.cos(a * 2);
  return out;
}
const ringDist = (t: number) => 40 * t + 3 * Math.sin(t);

function recordRing(): GhostLap {
  const rec = new GhostRecorder();
  const dt = 1 / 120;
  const t0 = 0.003;
  rec.begin(t0);
  let t = t0;
  let d = ringDist(t);
  const lapLength = 2 * Math.PI * 150;
  while (d < lapLength) {
    const prev = d;
    rec.step(dt, t, prev, d, ringPose(t));
    t += dt;
    d = ringDist(t);
  }
  return rec.finish(t - dt, lapLength)!;
}

describe('ghost', () => {
  it('replays the recorded trajectory within the quantisation', () => {
    const g = recordRing();
    expect(g.version).toBe(GHOST_VERSION);
    expect(g.interval).toBeCloseTo(6 / 120, 12);
    const got = blank();
    let worstPos = 0, worstHead = 0, worstAtt = 0, checked = 0;
    for (let t = g.t0; t < g.time - 0.1; t += 0.0123) {
      expect(ghostPoseAt(g, t, got)).toBe(true);
      const want = ringPose(t);
      const e = Math.hypot(got.x - want.x, got.y - want.y, got.z - want.z);
      worstPos = Math.max(worstPos, e);
      worstHead = Math.max(worstHead, Math.abs(wrapAngle(got.heading - want.heading)));
      for (const k of ['steer', 'roll', 'pitch', 'groundRoll', 'groundPitch'] as const) worstAtt = Math.max(worstAtt, Math.abs(got[k] - want[k]));
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
    // 1 cm steps on position, 1e-4 rad on heading, 0.005 rad on attitude, plus the interpolation between samples.
    expect(worstPos).toBeLessThan(0.02);
    expect(worstHead).toBeLessThan(1e-3);
    expect(worstAtt).toBeLessThan(0.005);
    expect(ghostPoseAt(g, g.t0 - 0.01, got)).toBe(false);
    expect(ghostPoseAt(g, g.time + 1, got)).toBe(false);
  });

  it('survives a round trip through its stored form', () => {
    const g = recordRing();
    const text = serializeGhost(g);
    const back = parseGhost(text)!;
    expect(back).not.toBeNull();
    expect(back.time).toBe(g.time);
    expect(back.t0).toBe(g.t0);
    expect(back.interval).toBe(g.interval);
    expect(back.lapLength).toBe(g.lapLength);
    expect(Array.from(back.samples)).toEqual(Array.from(g.samples));
    expect(Array.from(back.splits)).toEqual(Array.from(g.splits));
    expect(JSON.parse(text).version).toBe(GHOST_VERSION);

    expect(parseGhost(null)).toBeNull();
    expect(parseGhost('{oops')).toBeNull();
    expect(parseGhost(text.replace('"version":1', '"version":99'))).toBeNull();
    const cut = JSON.parse(text);
    cut.samples = cut.samples.slice(0, 40);
    expect(parseGhost(JSON.stringify(cut))).toBeNull();
  });

  it('encodes base64 like the browser', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 300]) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
      expect(toBase64(b)).toBe(btoa(String.fromCharCode(...b)));
      expect(Array.from(fromBase64(toBase64(b)))).toEqual(Array.from(b));
    }
  });

  for (const [id, name] of [
    ['be-1925', 'Spa'],
    ['mc-1929', 'Monaco'],
  ] as const) {
    it(`keeps a lap of ${name} to a few tens of kB`, () => {
      const { road } = track(id);
      const rec = new GhostRecorder(12); // the bot steps at 240 Hz: 20 samples/s
      const p = blank();
      let t = 0, prev = 0;
      rec.begin(0);
      const laps = stint(id, new TyreSet(TYRE_COMPOUNDS.soft), {
        laps: 1,
        onStep: (s, _tyres, car, dt) => {
          const at = road.sample(s);
          p.x = car.x;
          p.z = car.z;
          p.y = at.y;
          p.heading = car.heading;
          p.steer = car.steer;
          p.roll = car.roll;
          p.pitch = car.pitch;
          p.groundRoll = Math.atan(road.bank(s));
          p.groundPitch = -Math.atan(road.slope(s));
          rec.step(dt, t, prev, s, p);
          prev = s;
          t += dt;
        },
      });
      const g = rec.finish(laps[0].time, road.lapLength)!;
      const text = serializeGhost(g);
      console.log(`${name}: ${(road.lapLength / 1000).toFixed(2)} km, lap ${laps[0].time.toFixed(2)} s, ${sampleCount(g)} samples, ghost ${(text.length / 1024).toFixed(1)} kB`);
      expect(text.length).toBeLessThan(40 * 1024);
      // The delta reference covers the whole lap.
      expect(g.splits.length).toBe(Math.floor(road.lapLength / 5) + 1);
    });
  }
});
