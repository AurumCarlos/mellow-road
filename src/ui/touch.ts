import type { TouchInput } from '../core/input';

/**
 * Optional on-screen controls for touch devices: drag on the left half to
 * steer, buttons on the right for throttle, brake and handbrake.
 */
export class TouchControls {
  readonly el: HTMLDivElement;

  static supported(): boolean {
    return typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0) && window.matchMedia('(pointer: coarse)').matches;
  }

  constructor(parent: HTMLElement, t: TouchInput) {
    this.el = document.createElement('div');
    this.el.className = 'touch';
    this.el.innerHTML = `<div class="pad"><div class="knob"></div></div>`;
    const pad = this.el.querySelector('.pad') as HTMLDivElement;
    let startX = 0;
    let id = -1;
    pad.addEventListener('pointerdown', (e) => {
      id = e.pointerId;
      startX = e.clientX;
      t.active = true;
      pad.setPointerCapture(e.pointerId);
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      t.steer = Math.max(-1, Math.min(1, (e.clientX - startX) / 90));
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = -1;
      t.steer = 0;
    };
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);

    const button = (label: string, right: number, bottom: number, size: number, key: 'throttle' | 'brake' | 'handbrake') => {
      const b = document.createElement('div');
      b.className = 'btn';
      b.textContent = label;
      Object.assign(b.style, { right: `${right}px`, bottom: `${bottom}px`, width: `${size}px`, height: `${size}px` });
      b.addEventListener('pointerdown', (e) => {
        t.active = true;
        t[key] = 1;
        b.classList.add('on');
        b.setPointerCapture(e.pointerId);
      });
      const off = () => {
        t[key] = 0;
        b.classList.remove('on');
      };
      b.addEventListener('pointerup', off);
      b.addEventListener('pointercancel', off);
      this.el.appendChild(b);
    };
    button('gas', 30, 70, 96, 'throttle');
    button('brake', 140, 40, 76, 'brake');
    button('hand', 140, 130, 56, 'handbrake');
    parent.appendChild(this.el);
  }

  setVisible(v: boolean): void {
    this.el.style.display = v ? '' : 'none';
  }
}
