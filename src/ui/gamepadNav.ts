import type { Action } from '../core/input';

/**
 * Lets a gamepad (or any directional input) drive an HTML panel: up/down
 * (and left/right on buttons) move a highlight between controls, left/right
 * adjust sliders, lists and checkboxes, confirm activates. The highlight only
 * appears once the pad is used, so mouse users never see it.
 */
export class GamepadNav {
  private index = 0;
  private shown = false;

  constructor(private root: HTMLElement) {}

  private items(): HTMLElement[] {
    return Array.from(this.root.querySelectorAll<HTMLElement>('button, input, select')).filter(
      (el) => !(el as HTMLInputElement).disabled && el.offsetParent !== null && !(el instanceof HTMLInputElement && el.type === 'text'),
    );
  }

  reset(): void {
    this.index = 0;
    this.shown = false;
    this.paint();
  }

  private paint(): void {
    const items = this.items();
    items.forEach((el, i) => el.classList.toggle('pad-focus', this.shown && i === this.index));
    const cur = items[this.index];
    if (this.shown && cur) cur.scrollIntoView({ block: 'nearest' });
  }

  private move(d: number): void {
    const n = this.items().length;
    if (n) this.index = (this.index + d + n) % n;
  }

  private adjust(el: HTMLElement, d: number): boolean {
    if (el instanceof HTMLInputElement && el.type === 'range') {
      const step = Number(el.step) || 1;
      el.value = String(Math.min(Number(el.max), Math.max(Number(el.min), Number(el.value) + d * step)));
      el.dispatchEvent(new Event('input'));
      return true;
    }
    if (el instanceof HTMLSelectElement) {
      const n = el.options.length;
      el.selectedIndex = (el.selectedIndex + d + n) % n;
      el.dispatchEvent(new Event('change'));
      return true;
    }
    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      el.checked = !el.checked;
      el.dispatchEvent(new Event('change'));
      return true;
    }
    return false;
  }

  /** Returns true when the action was consumed. */
  handle(a: Action): boolean {
    if (a !== 'up' && a !== 'down' && a !== 'left' && a !== 'right' && a !== 'confirm') return false;
    const items = this.items();
    if (!items.length) return false;
    this.index = Math.min(this.index, items.length - 1);
    if (!this.shown) {
      // First press only reveals where the highlight is.
      this.shown = true;
      this.paint();
      return true;
    }
    const el = items[this.index];
    if (a === 'up') this.move(-1);
    else if (a === 'down') this.move(1);
    else if (a === 'left' || a === 'right') {
      if (!this.adjust(el, a === 'left' ? -1 : 1)) this.move(a === 'left' ? -1 : 1);
    } else if (el instanceof HTMLButtonElement) el.click();
    else this.adjust(el, 1);
    this.paint();
    return true;
  }
}
