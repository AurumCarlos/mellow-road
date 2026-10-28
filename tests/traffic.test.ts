import { describe, expect, it } from 'vitest';
import { IDM_CAR, idmAccel } from '../src/traffic/idm';
import { obbOverlap, type OBB } from '../src/traffic/sat';
import { resolveContact, staticBody, type Body } from '../src/traffic/impulse';

describe('IDM', () => {
  it('accelerates on a free road and settles at the desired speed', () => {
    expect(idmAccel(0, 30, Infinity, 0, IDM_CAR)).toBeCloseTo(IDM_CAR.a);
    expect(Math.abs(idmAccel(30, 30, Infinity, 0, IDM_CAR))).toBeLessThan(1e-9);
  });

  it('brakes hard when closing in on a stopped car', () => {
    expect(idmAccel(30, 33, 40, 30, IDM_CAR)).toBeLessThan(-6);
  });

  it('follows at an equilibrium gap without collision', () => {
    // Follower starts fast behind a steady leader; simulate.
    let x = 0, v = 35;
    let lx = 80;
    const lv = 25;
    let minGap = Infinity;
    for (let i = 0; i < 6000; i++) {
      const dt = 0.01;
      const gap = lx - x - 4.5;
      minGap = Math.min(minGap, gap);
      v = Math.max(0, v + idmAccel(v, 36, gap, v - lv, IDM_CAR) * dt);
      x += v * dt;
      lx += lv * dt;
    }
    const gap = lx - x - 4.5;
    expect(minGap).toBeGreaterThan(5);
    expect(v).toBeCloseTo(lv, 1);
    expect(gap).toBeGreaterThan(IDM_CAR.s0 + lv * IDM_CAR.T * 0.9);
  });
});

describe('SAT', () => {
  const box = (x: number, z: number, heading = 0): OBB => ({ x, z, heading, hl: 2.3, hw: 0.9 });

  it('detects separation', () => {
    expect(obbOverlap(box(0, 0), box(3, 0))).toBeNull();
    expect(obbOverlap(box(0, 0), box(0, 5))).toBeNull();
  });

  it('finds the minimum translation axis and normal direction', () => {
    const c = obbOverlap(box(0, 0), box(1.6, 0.5))!;
    expect(c).not.toBeNull();
    expect(c.nx).toBeCloseTo(1);
    expect(c.nz).toBeCloseTo(0);
    expect(c.depth).toBeCloseTo(0.2);
  });

  it('handles rotated boxes (a diagonal corner hit)', () => {
    const a = box(0, 0);
    const b = box(0, 4.2, Math.PI / 4);
    const c = obbOverlap(a, b)!;
    expect(c).not.toBeNull();
    expect(c.nz).toBeGreaterThan(0.5);
    // Contact point near the front face of A.
    expect(c.pz).toBeGreaterThan(1.8);
    expect(c.pz).toBeLessThan(3);
  });
});

describe('impulse response', () => {
  const body = (x: number, z: number, vx: number, vz: number, m = 1400, I = 2300): Body => ({ x, z, vx, vz, w: 0, invMass: 1 / m, invInertia: 1 / I });

  it('conserves linear and angular momentum', () => {
    const a = body(0, 0, 0, 30);
    const b = body(0.8, 4.4, 0, 20, 1600, 2800);
    const L0 = (bd: Body) => [bd.vx / bd.invMass, bd.vz / bd.invMass];
    const ang = (bd: Body) => bd.w / bd.invInertia + (bd.x * bd.vz - bd.z * bd.vx) / bd.invMass * -1;
    const p0 = [L0(a)[0] + L0(b)[0], L0(a)[1] + L0(b)[1]];
    const h0 = ang(a) + ang(b);
    const j = resolveContact(a, b, 0.5, 2.2, 0, 1, 0.3, 0.5);
    expect(j).toBeGreaterThan(0);
    const p1 = [L0(a)[0] + L0(b)[0], L0(a)[1] + L0(b)[1]];
    expect(p1[0]).toBeCloseTo(p0[0], 6);
    expect(p1[1]).toBeCloseTo(p0[1], 6);
    expect(ang(a) + ang(b)).toBeCloseTo(h0, 4);
    // Rear-ended car speeds up, hitting car slows, off-centre hit induces yaw.
    expect(b.vz).toBeGreaterThan(20);
    expect(a.vz).toBeLessThan(30);
    expect(Math.abs(a.w)).toBeGreaterThan(0.01);
    expect(Math.abs(b.w)).toBeGreaterThan(0.01);
  });

  it('does nothing when bodies separate', () => {
    const a = body(0, 0, 0, 10);
    const b = body(0, 4.4, 0, 20);
    expect(resolveContact(a, b, 0, 2.2, 0, 1, 0.3, 0.5)).toBe(0);
  });

  it('bounces off a static wall without energy gain', () => {
    const a = body(0, 0, 10, 30);
    const wall = staticBody(1, 0);
    const e0 = a.vx ** 2 + a.vz ** 2;
    resolveContact(a, wall, 0.9, 0, 1, 0, 0.2, 0.3);
    expect(a.vx).toBeLessThan(0);
    expect(a.vx ** 2 + a.vz ** 2 + (a.w ** 2 / a.invInertia) * a.invMass).toBeLessThan(e0);
  });
});
