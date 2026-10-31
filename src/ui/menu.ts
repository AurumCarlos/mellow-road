import { TYRE_WEAR_LEVELS, type RaceRules, type TyreWearLevel } from '../core/raceRules';
import { loadBestLap } from '../core/settings';
import { MODE_ORDER, MODES } from '../modes';
import type { ModeId } from '../modes/types';
import { CIRCUITS, type CircuitData } from '../world/circuitData';
import { CITIES, loadCity } from '../world/cityScenery';
import { loadTrackside } from '../world/tracksideData';
import { formatLap } from '../world/lapTimer';
import { TYRE_COMPOUNDS, type CompoundId } from '../vehicle/tyreWear';

/** What the player picks for the race beside the place and the car: the starting tyres, and (as host) the rules. */
export interface RaceChoice {
  compound: CompoundId;
  rules: RaceRules;
}

const SEED_WORDS = ['mist', 'dawn', 'cedar', 'lake', 'hill', 'sand', 'rain', 'willow', 'vale', 'amber', 'moon', 'moss'];

/**
 * Start screen as a side panel over the running scene: where to drive (endless
 * road or a circuit, drawn from its centreline), which car, then "Drive".
 */
export class Menu {
  readonly el: HTMLDivElement;
  private seedInput: HTMLInputElement;
  private trackSelect: HTMLSelectElement;
  private endlessBtn: HTMLButtonElement;
  private circuitBtn: HTMLButtonElement;
  private endlessBox: HTMLDivElement;
  private circuitBox: HTMLDivElement;
  private trackInfo: HTMLDivElement;
  private trackMap: SVGSVGElement;
  private keys: HTMLDivElement;
  private cards = new Map<ModeId, HTMLButtonElement>();
  private tyreBox: HTMLElement;
  private compoundBtns = new Map<CompoundId, HTMLButtonElement>();
  private wearSelect: HTMLSelectElement;
  private onCircuit: boolean;
  private mode: ModeId;
  private race: RaceChoice;

  constructor(
    parent: HTMLElement,
    seed: string,
    track: string,
    mode: ModeId,
    race: RaceChoice,
    private onStart: (mode: ModeId, seed: string, track: string, race: RaceChoice) => void,
  ) {
    this.mode = mode;
    this.race = { compound: race.compound, rules: { ...race.rules } };
    this.el = document.createElement('div');
    this.el.className = 'menu';
    this.el.innerHTML = `
      <div class="menu-panel">
        <header>
          <h1>MELLOW ROAD</h1>
          <p class="lede">Hit the road, with no goal but the next one.</p>
        </header>

        <section>
          <h2><span>1</span>Place</h2>
          <div class="seg" role="group" aria-label="Place">
            <button type="button" data-place="endless">Endless road</button>
            <button type="button" data-place="circuit">Circuit</button>
          </div>
          <div class="place endless">
            <p class="note">A road generated forever. No timer, no game over.</p>
            <div class="seed-row">
              <label>Seed<input type="text" maxlength="24" spellcheck="false" /></label>
              <button class="ghost dice" type="button" title="Random seed">Random</button>
            </div>
          </div>
          <div class="place circuit">
            <select aria-label="Circuit"></select>
            <div class="track-card">
              <svg class="track-map" aria-hidden="true"></svg>
              <div class="track-info"></div>
            </div>
          </div>
        </section>

        <section>
          <h2><span>2</span>Car</h2>
          <div class="cars" role="radiogroup" aria-label="Car"></div>
        </section>

        <section class="tyres">
          <h2><span>3</span>Tyres</h2>
          <div class="seg compounds" role="group" aria-label="Starting tyres"></div>
          <label class="rules-row">Tyre wear (race rule)<select class="wear-level" aria-label="Tyre wear"></select></label>
        </section>

        <button class="go" type="button">Drive <kbd>Enter</kbd></button>

        <footer>
          <button class="ghost keys-toggle" type="button" aria-expanded="false">Controls</button>
          <div class="pad-status"></div>
        </footer>
        <div class="keys hidden">
          <table>
            <thead><tr><th></th><th>Keyboard</th><th>Gamepad</th></tr></thead>
            <tbody>
              <tr><td>Steer</td><td><kbd>←</kbd><kbd>→</kbd> <kbd>A</kbd><kbd>D</kbd></td><td>left stick, D-pad</td></tr>
              <tr><td>Throttle, brake</td><td><kbd>↑</kbd><kbd>↓</kbd> <kbd>W</kbd><kbd>S</kbd></td><td>RT, LT</td></tr>
              <tr><td>Handbrake</td><td><kbd>Space</kbd></td><td>A</td></tr>
              <tr><td>Camera</td><td><kbd>C</kbd></td><td>Y</td></tr>
              <tr><td>Back to the road</td><td><kbd>R</kbd></td><td>B</td></tr>
              <tr><td>Gears (manual)</td><td><kbd>E</kbd><kbd>Q</kbd></td><td>RB, LB</td></tr>
              <tr><td>Hide the HUD</td><td><kbd>H</kbd></td><td>Back</td></tr>
              <tr><td>Settings</td><td><kbd>Esc</kbd></td><td>Start</td></tr>
            </tbody>
          </table>
        </div>
      </div>`;
    const $ = <T extends Element>(sel: string) => this.el.querySelector(sel) as T;
    this.seedInput = $('input');
    this.seedInput.value = seed;
    this.trackSelect = $('select');
    this.endlessBtn = $('[data-place="endless"]');
    this.circuitBtn = $('[data-place="circuit"]');
    this.endlessBox = $('.place.endless');
    this.circuitBox = $('.place.circuit');
    this.trackInfo = $('.track-info');
    this.trackMap = $('.track-map');
    this.keys = $('.keys');
    this.tyreBox = $('section.tyres');
    this.wearSelect = $('.wear-level');

    $<HTMLButtonElement>('.dice').addEventListener('click', () => {
      this.seedInput.value = `${SEED_WORDS[Math.floor(Math.random() * SEED_WORDS.length)]}-${Math.floor(Math.random() * 1000)}`;
    });
    $<HTMLButtonElement>('.go').addEventListener('click', () => this.start());
    const keysToggle = $<HTMLButtonElement>('.keys-toggle');
    keysToggle.addEventListener('click', () => {
      const open = this.keys.classList.toggle('hidden') === false;
      keysToggle.setAttribute('aria-expanded', String(open));
      if (open) this.keys.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    // Enter starts from anywhere but a focused button or list, which handle it themselves.
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !this.visible) return;
      if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return;
      e.preventDefault();
      this.start();
    });

    for (const [label, current] of [
      ['F1 calendar', true],
      ['Historic circuits', false],
    ] as const) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const c of CIRCUITS.filter((c) => c.current === current)) {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = c.name === c.country ? c.name : `${c.name} · ${c.country}`;
        group.appendChild(o);
      }
      this.trackSelect.appendChild(group);
    }
    this.onCircuit = CIRCUITS.some((c) => c.id === track);
    this.trackSelect.value = this.onCircuit ? track : CIRCUITS[0].id;
    this.trackSelect.addEventListener('change', () => this.refresh());
    this.endlessBtn.addEventListener('click', () => this.setPlace(false));
    this.circuitBtn.addEventListener('click', () => this.setPlace(true));

    const cars = $<HTMLDivElement>('.cars');
    for (const id of MODE_ORDER) {
      const card = document.createElement('button');
      card.className = 'car';
      card.type = 'button';
      card.setAttribute('role', 'radio');
      card.addEventListener('click', () => {
        this.mode = id;
        this.refresh();
      });
      // A second click on the chosen car is as good as "Drive".
      card.addEventListener('dblclick', () => this.start());
      cars.appendChild(card);
      this.cards.set(id, card);
    }

    // Softest first, as on a tyre allocation board.
    const compounds = $<HTMLDivElement>('.compounds');
    for (const c of Object.values(TYRE_COMPOUNDS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = c.name;
      b.style.setProperty('--dot', c.color);
      b.addEventListener('click', () => {
        this.race.compound = c.id;
        this.refresh();
      });
      compounds.appendChild(b);
      this.compoundBtns.set(c.id, b);
    }
    for (const l of TYRE_WEAR_LEVELS) {
      const o = document.createElement('option');
      o.value = l.id;
      o.textContent = l.label;
      this.wearSelect.appendChild(o);
    }
    this.wearSelect.value = this.race.rules.tyreWear;
    this.wearSelect.addEventListener('change', () => (this.race.rules.tyreWear = this.wearSelect.value as TyreWearLevel));
    this.refresh();
    parent.appendChild(this.el);
  }

  private get track(): string {
    return this.onCircuit ? this.trackSelect.value : '';
  }

  private start(): void {
    this.onStart(this.mode, this.seedInput.value.trim() || 'mellow', this.track, { compound: this.race.compound, rules: { ...this.race.rules } });
  }

  private setPlace(circuit: boolean): void {
    this.onCircuit = circuit;
    this.refresh();
  }

  /** Updates the place toggle, circuit card and car list for the current choice. */
  private refresh(): void {
    const c = this.onCircuit ? CIRCUITS.find((c) => c.id === this.trackSelect.value) : undefined;
    // Fetch the circuit's city and trackside while the player picks a car, so they are there from the first frame.
    if (c) {
      void loadCity(c.id);
      void loadTrackside(c.id);
    }
    this.endlessBtn.setAttribute('aria-pressed', String(!c));
    this.circuitBtn.setAttribute('aria-pressed', String(!!c));
    this.endlessBox.classList.toggle('hidden', !!c);
    this.circuitBox.classList.toggle('hidden', !c);
    if (c) {
      this.trackInfo.innerHTML =
        `<div class="track-name">${c.name}</div>` +
        `<dl><dt>Country</dt><dd>${c.country}</dd>` +
        `<dt>Lap</dt><dd>${(c.length / 1000).toFixed(3)} km</dd>` +
        `<dt>First GP</dt><dd>${c.firstGp}</dd></dl>` +
        (CITIES[c.id] ? '<div class="credit">Buildings © OpenStreetMap contributors</div>' : '');
      drawTrack(this.trackMap, c);
    }
    for (const [id, card] of this.cards) {
      const m = MODES[id];
      const best = c ? loadBestLap(c.id, id) : null;
      const chosen = id === this.mode;
      card.setAttribute('aria-checked', String(chosen));
      card.classList.toggle('chosen', chosen);
      card.innerHTML =
        `<div class="car-head"><span class="name">${m.label}</span>` +
        (best !== null ? `<span class="record">${formatLap(best)}</span>` : '') +
        `</div><div class="tag">${c ? m.carTagline : m.tagline}</div>`;
    }
    // Tyre choice only for a car with several compounds (the others run road tyres that do not wear).
    const offered = MODES[this.mode].compounds;
    this.tyreBox.classList.toggle('hidden', offered.length < 2);
    for (const [id, b] of this.compoundBtns) {
      b.classList.toggle('hidden', !offered.includes(id));
      b.setAttribute('aria-pressed', String(id === this.race.compound));
    }
  }

  /** Shows which gamepad is connected (null = none). */
  setPad(name: string | null): void {
    const el = this.el.querySelector('.pad-status') as HTMLDivElement;
    el.textContent = name ? `Gamepad: ${name}` : '';
  }

  show(seed?: string): void {
    if (seed !== undefined) this.seedInput.value = seed;
    this.refresh();
    this.el.classList.remove('hidden');
    requestAnimationFrame(() => this.el.classList.remove('fade'));
  }

  hide(): void {
    this.el.classList.add('fade');
    setTimeout(() => {
      if (this.el.classList.contains('fade')) this.el.classList.add('hidden');
    }, 800);
  }

  get visible(): boolean {
    return !this.el.classList.contains('fade');
  }
}

/** Draws the circuit's centreline (north up) with a dot on the start line. */
function drawTrack(svg: SVGSVGElement, c: CircuitData): void {
  const p = c.pts;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    minX = Math.min(minX, p[i]);
    maxX = Math.max(maxX, p[i]);
    minZ = Math.min(minZ, p[i + 1]);
    maxZ = Math.max(maxZ, p[i + 1]);
  }
  const pad = Math.max(maxX - minX, maxZ - minZ) * 0.06;
  // z points south, as SVG's y does, so the outline is drawn as on a map.
  svg.setAttribute('viewBox', `${minX - pad} ${minZ - pad} ${maxX - minX + 2 * pad} ${maxZ - minZ + 2 * pad}`);
  const n = p.length / 2;
  const step = Math.max(1, Math.floor(n / 400));
  let d = '';
  for (let i = 0; i < n; i += step) d += `${i ? 'L' : 'M'}${p[2 * i].toFixed(1)} ${p[2 * i + 1].toFixed(1)}`;
  const start = pointAt(p, c.startAt);
  svg.innerHTML =
    `<path d="${d}Z" vector-effect="non-scaling-stroke" />` +
    `<circle cx="${start[0]}" cy="${start[1]}" r="${(maxX - minX + maxZ - minZ) * 0.018}" />`;
}

/** Point `dist` metres along a closed flat polyline. */
function pointAt(p: number[], dist: number): [number, number] {
  const n = p.length / 2;
  let left = dist;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = p[2 * j] - p[2 * i];
    const dz = p[2 * j + 1] - p[2 * i + 1];
    const len = Math.hypot(dx, dz);
    if (left <= len) {
      const t = len > 0 ? left / len : 0;
      return [p[2 * i] + dx * t, p[2 * i + 1] + dz * t];
    }
    left -= len;
  }
  return [p[0], p[1]];
}
