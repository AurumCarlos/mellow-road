import { usefulTemperature, type TyreCompound, type TyreSet } from '../vehicle/tyreWear';

type Rgb = [number, number, number];
const COLD: Rgb = [70, 140, 235];
const GOOD: Rgb = [80, 200, 110];
const WARM: Rgb = [245, 160, 50];
const HOT: Rgb = [230, 55, 45];

const mix = (a: Rgb, b: Rgb, t: number): string => {
  const k = Math.min(1, Math.max(0, t));
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(',')})`;
};
const IN_WINDOW = mix(GOOD, GOOD, 0);

/** Colour of a tyre at temperature t: blue when cold, green in the window, orange then red when overheating. */
export function tyreColor(t: number, c: TyreCompound): string {
  const [lo, hi] = c.window;
  if (t < lo) return mix(GOOD, COLD, (lo - t) / 20);
  if (t <= hi) return IN_WINDOW;
  if (t <= hi + 10) return mix(GOOD, WARM, (t - hi) / 10);
  return mix(WARM, HOT, (t - hi - 10) / 15);
}

// Top view, nose up: [x, y, width, height] of each tyre in wheel order FL, FR, RL, RR.
const TYRES: [number, number, number, number][] = [
  [44, 22, 13, 24],
  [103, 22, 13, 24],
  [42, 98, 16, 28],
  [102, 98, 16, 28],
];
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Tyre indicator (like the F1 games' car status): the car seen from above,
 * each tyre coloured by its temperature with its wear beside it, and the
 * compound letter in its colour. It shows the tyres of whichever car it is
 * given, not necessarily the local player's.
 */
export class TyreWidget {
  readonly el: HTMLDivElement;
  private tyres: SVGRectElement[] = [];
  private wear: SVGTextElement[] = [];
  private badge: SVGCircleElement;
  private letter: SVGTextElement;
  private shown: TyreSet | null = null;
  private wait = 0;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'tyre-widget';
    this.el.style.opacity = '0';
    this.el.setAttribute('aria-hidden', 'true');
    this.el.innerHTML = `<svg viewBox="0 0 160 148">
      <path class="body" d="M66 8h28v8h-6l-2 22c6 2 10 8 12 18l2 26c8 2 12 6 12 12v14c0 6-4 10-10 10h-6v8h18v10H46v-10h18v-8h-6c-6 0-10-4-10-10v-14c0-6 4-10 12-12l2-26c2-10 6-16 12-18l-2-22h-6z"/>
      <circle class="badge" cx="80" cy="74" r="11"/><text class="letter" x="80" y="78.5"></text>
    </svg>`;
    const svg = this.el.querySelector('svg') as SVGSVGElement;
    this.badge = svg.querySelector('.badge') as SVGCircleElement;
    this.letter = svg.querySelector('.letter') as SVGTextElement;
    TYRES.forEach(([x, y, w, h], k) => {
      const r = document.createElementNS(SVG_NS, 'rect');
      r.setAttribute('x', String(x));
      r.setAttribute('y', String(y));
      r.setAttribute('width', String(w));
      r.setAttribute('height', String(h));
      r.setAttribute('rx', '3');
      r.setAttribute('class', 'tyre');
      const t = document.createElementNS(SVG_NS, 'text');
      const left = k % 2 === 0;
      t.setAttribute('x', String(left ? x - 5 : x + w + 5));
      t.setAttribute('y', String(y + h / 2 + 4));
      t.setAttribute('text-anchor', left ? 'end' : 'start');
      t.setAttribute('class', 'wear');
      svg.append(r, t);
      this.tyres.push(r);
      this.wear.push(t);
    });
    parent.appendChild(this.el);
  }

  setVisible(v: boolean): void {
    this.el.style.opacity = v ? '1' : '0';
  }

  /** Shows a car's tyres; redrawn a few times a second, enough for values that change over seconds. */
  update(dt: number, set: TyreSet): void {
    this.wait -= dt;
    if (this.wait > 0 && set === this.shown) return;
    this.wait = 0.15;
    if (set !== this.shown) {
      this.shown = set;
      this.badge.style.stroke = set.compound.color;
      this.letter.style.fill = set.compound.color;
      this.letter.textContent = set.compound.letter;
    }
    set.tyres.forEach((s, k) => {
      this.tyres[k].style.fill = tyreColor(usefulTemperature(s), set.compound);
      this.wear[k].textContent = `${Math.floor(s.wear * 100)}%`;
    });
  }
}
