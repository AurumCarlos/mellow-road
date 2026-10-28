import { clamp, G } from '../core/math';
import type { CarParams } from '../modes/types';
import type { RoadPath, RoadPoint } from '../world/road';

const SIZE = 150; // CSS pixels
const BEHIND = 40; // metres of road shown behind the car
const STEP = 4; // metres between drawn points

/**
 * Small heading-up map in the top-right corner: a short stretch of road
 * behind and ahead of the car that fades out at its ends. The line ahead is
 * tinted by how hard you would have to brake for the coming corners (white:
 * fine, amber: brake, red: brake hard), so you can slow down in time.
 */
export class Minimap {
  readonly el: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private p: RoadPoint = { x: 0, z: 0, y: 0, h: 0 };
  private xs: number[] = [];
  private ys: number[] = [];
  private warn: number[] = [];
  private visible = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('canvas');
    this.el.className = 'minimap';
    this.el.setAttribute('aria-hidden', 'true');
    this.ctx = this.el.getContext('2d')!;
    this.resize();
    parent.appendChild(this.el);
    this.setVisible(false);
  }

  private resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(SIZE * dpr);
    if (dpr === this.dpr && this.el.width === px && this.el.height === px) return;
    this.dpr = dpr;
    this.el.width = Math.round(SIZE * dpr);
    this.el.height = Math.round(SIZE * dpr);
  }

  setVisible(v: boolean): void {
    if (v === this.visible) return;
    this.visible = v;
    this.el.style.opacity = v ? '1' : '0';
  }

  /**
   * Corner speed from the friction limit, including downforce: at speed v
   * the tyres can give μ·(m·g + ½ρ·ClA·v²), which must equal m·v²·κ.
   */
  private static cornerSpeed(kappa: number, car: CarParams): number {
    const mu = Math.min(car.front.mu, car.rear.mu) * 0.92;
    const aero = (mu * 0.5 * 1.225 * car.liftArea) / car.mass;
    const k = Math.abs(kappa) - aero;
    return k <= 1e-5 ? Infinity : Math.sqrt((mu * G) / k);
  }

  draw(road: RoadPath, s: number, x: number, z: number, heading: number, speed: number, car: CarParams): void {
    if (!this.visible) return;
    this.resize();
    const ctx = this.ctx;
    const W = this.el.width;
    const H = this.el.height;
    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Look further ahead when going fast; scale so that stretch fills ~70 % of the height.
    const ahead = clamp(speed * 5.5, 150, 450);
    const scale = (H * 0.7) / ahead;
    const cx = W / 2;
    const cy = H * 0.78;
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const lx = Math.cos(heading);
    const lz = -Math.sin(heading);

    // Project the centreline into the heading-up frame.
    const xs = this.xs;
    const ys = this.ys;
    const warn = this.warn;
    xs.length = ys.length = warn.length = 0;
    const mu = Math.min(car.front.mu, car.rear.mu);
    let carIndex = 0;
    for (let d = -BEHIND; d <= ahead; d += STEP) {
      road.sample(s + d, this.p);
      const dx = this.p.x - x;
      const dz = this.p.z - z;
      xs.push(cx - (dx * lx + dz * lz) * scale);
      ys.push(cy - (dx * fx + dz * fz) * scale);
      if (d <= 0) {
        carIndex = xs.length - 1;
        warn.push(0);
        continue;
      }
      // Deceleration needed to reach this point at its corner speed.
      const vc = Minimap.cornerSpeed(road.curvature(s + d), car);
      const need = vc >= speed ? 0 : (speed * speed - vc * vc) / (2 * d);
      warn.push(clamp(need / (mu * G * 0.75), 0, 1));
    }

    // Soft dark backdrop for contrast on a bright sky (it fades out with the rest).
    const glow = ctx.createRadialGradient(cx, H * 0.55, 0, cx, H * 0.55, W * 0.55);
    glow.addColorStop(0, 'rgba(12, 16, 24, 0.42)');
    glow.addColorStop(1, 'rgba(12, 16, 24, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Road band (width to scale, but never thinner than a few pixels).
    const band = Math.max(6 * dpr, road.params.width * scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(xs[0], ys[0]);
    for (let i = 1; i < xs.length; i++) ctx.lineTo(xs[i], ys[i]);
    ctx.strokeStyle = 'rgba(15, 18, 24, 0.55)';
    ctx.lineWidth = band + 3 * dpr;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(205, 210, 220, 0.5)';
    ctx.lineWidth = band;
    ctx.stroke();

    // Centre line ahead, tinted by the braking it asks for.
    ctx.lineWidth = 3 * dpr;
    for (let i = carIndex; i < xs.length - 1; i++) {
      const w = Math.max(warn[i], warn[i + 1]);
      // white → amber → red
      const r = 255;
      const g = Math.round(w < 0.5 ? 255 - w * 2 * 75 : 180 - (w - 0.5) * 2 * 120);
      const b = Math.round(w < 0.5 ? 255 - w * 2 * 200 : 55 - (w - 0.5) * 2 * 15);
      ctx.strokeStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.beginPath();
      ctx.moveTo(xs[i], ys[i]);
      ctx.lineTo(xs[i + 1], ys[i + 1]);
      ctx.stroke();
    }

    // The car: a small arrow pointing up.
    const a = 6 * dpr;
    ctx.beginPath();
    ctx.moveTo(cx, cy - a * 1.4);
    ctx.lineTo(cx + a, cy + a);
    ctx.lineTo(cx, cy + a * 0.45);
    ctx.lineTo(cx - a, cy + a);
    ctx.closePath();
    ctx.fillStyle = '#4f9dff';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.5 * dpr;
    ctx.fill();
    ctx.stroke();

    // Fade everything out towards the top, the bottom and the sides.
    ctx.globalCompositeOperation = 'destination-in';
    const v = ctx.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(0.3, 'rgba(0,0,0,1)');
    v.addColorStop(0.84, 'rgba(0,0,0,1)');
    v.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
    const h = ctx.createLinearGradient(0, 0, W, 0);
    h.addColorStop(0, 'rgba(0,0,0,0)');
    h.addColorStop(0.18, 'rgba(0,0,0,1)');
    h.addColorStop(0.82, 'rgba(0,0,0,1)');
    h.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = h;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
  }
}
