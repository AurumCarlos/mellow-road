import type { Settings } from '../core/settings';

type Key = keyof Settings;

interface Handlers {
  onChange: <K extends Key>(key: K, value: Settings[K]) => void;
  onSeed: (seed: string) => void;
  onResume: () => void;
  onMenu: () => void;
}

/** Discreet side panel (Escape). Every change applies live and is saved. */
export class SettingsPanel {
  readonly el: HTMLDivElement;
  private body: HTMLDivElement;
  private note: HTMLDivElement;
  private inputs = new Map<Key, HTMLInputElement | HTMLSelectElement>();
  private labels = new Map<Key, (v: number) => void>();
  private seedInput!: HTMLInputElement;

  constructor(
    parent: HTMLElement,
    private s: Settings,
    private h: Handlers,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'settings closed';
    this.el.innerHTML = `<h2>Settings</h2><div class="body"></div>
      <div class="buttons"><button class="ghost resume" type="button">Resume</button><button class="ghost to-menu" type="button">Change mode</button></div>
      <div class="note"></div>`;
    this.body = this.el.querySelector('.body') as HTMLDivElement;
    this.note = this.el.querySelector('.note') as HTMLDivElement;
    (this.el.querySelector('.resume') as HTMLButtonElement).onclick = () => h.onResume();
    (this.el.querySelector('.to-menu') as HTMLButtonElement).onclick = () => h.onMenu();
    this.build();
    parent.appendChild(this.el);
  }

  private section(title: string): void {
    const t = document.createElement('h3');
    t.textContent = title;
    this.body.appendChild(t);
  }

  private row(label: string, control: HTMLElement, val?: HTMLElement): void {
    const r = document.createElement('div');
    r.className = 'row';
    const l = document.createElement('label');
    l.textContent = label;
    r.append(l, control);
    if (val) r.appendChild(val);
    this.body.appendChild(r);
  }

  private range(key: Key, label: string, min: number, max: number, step: number, fmt: (v: number) => string): void {
    const i = document.createElement('input');
    i.type = 'range';
    i.min = String(min);
    i.max = String(max);
    i.step = String(step);
    i.value = String(this.s[key]);
    i.setAttribute('aria-label', label);
    const v = document.createElement('span');
    v.className = 'val';
    v.textContent = fmt(Number(i.value));
    i.oninput = () => {
      v.textContent = fmt(Number(i.value));
      this.h.onChange(key, Number(i.value) as never);
    };
    this.inputs.set(key, i);
    this.labels.set(key, (n) => (v.textContent = fmt(n)));
    this.row(label, i, v);
  }

  private check(key: Key, label: string): void {
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = Boolean(this.s[key]);
    i.setAttribute('aria-label', label);
    i.onchange = () => this.h.onChange(key, i.checked as never);
    this.inputs.set(key, i);
    this.row(label, i);
  }

  private select(key: Key, label: string, options: [string, string][]): void {
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', label);
    for (const [value, text] of options) {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      sel.appendChild(o);
    }
    sel.value = String(this.s[key]);
    sel.onchange = () => this.h.onChange(key, sel.value as never);
    this.inputs.set(key, sel);
    this.row(label, sel);
  }

  private build(): void {
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    const hour = (v: number) => `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`;

    this.section('Road');
    const seed = document.createElement('input');
    seed.type = 'text';
    seed.maxLength = 24;
    seed.value = this.s.seed;
    seed.setAttribute('aria-label', 'Seed');
    seed.style.width = '130px';
    const apply = document.createElement('button');
    apply.className = 'ghost';
    apply.type = 'button';
    apply.textContent = 'Apply';
    apply.onclick = () => this.h.onSeed(seed.value.trim() || 'mellow');
    seed.onkeydown = (e) => {
      if (e.key === 'Enter') apply.click();
    };
    this.seedInput = seed;
    this.row('Seed', seed, apply);

    this.section('Atmosphere');
    this.select('timeMode', 'Time', [
      ['cycle', 'Slow cycle'],
      ['fixed', 'Fixed'],
    ]);
    this.range('hour', 'Time of day', 0, 24, 0.25, hour);
    this.range('fog', 'Fog', 0, 1, 0.05, pct);
    this.select('weather', 'Weather', [
      ['clear', 'Clear'],
      ['mist', 'Mist'],
      ['rain', 'Light rain'],
    ]);

    this.section('Driving');
    this.range('traffic', 'Traffic density', 0, 2, 0.1, pct);
    this.range('assist', 'Driving aid', 0, 1, 0.05, pct);
    this.check('abs', 'ABS');
    this.check('autoGear', 'Automatic gearbox');
    this.check('padRumble', 'Gamepad vibration');
    this.select('racingLine', 'Racing line (circuits)', [
      ['off', 'Off'],
      ['corners', 'Corners only'],
      ['full', 'Full'],
    ]);
    this.select('view', 'Camera', [
      ['chase', 'Chase'],
      ['cockpit', 'Cockpit'],
    ]);

    this.section('Sound');
    this.range('volume', 'Volume', 0, 1, 0.05, pct);
    this.check('music', 'Ambient music');

    this.section('Display');
    this.select('quality', 'Graphics quality', [
      ['low', 'Low'],
      ['medium', 'Medium'],
      ['high', 'High'],
    ]);
    this.check('showStats', 'Near misses and distance');
    this.check('showDriftScore', 'Drift score');
    this.check('showMinimap', 'Minimap');
    this.check('showTyres', 'Tyres (F1 on circuits)');
    this.check('showGhost', 'Ghost (best lap)');
  }

  /** Reflects external changes (camera key, hour cycling, seed). */
  sync(s: Settings): void {
    this.s = s;
    for (const [key, el] of this.inputs) {
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(s[key]);
      else if (document.activeElement !== el) el.value = String(s[key]);
      this.labels.get(key)?.(Number(s[key]));
    }
    if (document.activeElement !== this.seedInput) this.seedInput.value = s.seed;
  }

  setStorageOk(ok: boolean): void {
    this.note.textContent = ok ? '' : 'Local storage unavailable: settings will not be saved.';
  }

  open(): void {
    this.el.classList.remove('closed');
  }
  close(): void {
    this.el.classList.add('closed');
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  get isOpen(): boolean {
    return !this.el.classList.contains('closed');
  }
}
