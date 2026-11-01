/**
 * The developer overlay (docs/specs/bord-de-piste.md §6): a few lines of
 * plain text in a corner, and what was last copied for the manual files.
 * Hidden until the developer key (`, ² on AZERTY) is pressed.
 */
export class DevPanel {
  readonly el: HTMLDivElement;
  private live: HTMLPreElement;
  private copied: HTMLPreElement;
  private shown = false;
  private wait = 0;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'dev-panel';
    this.el.style.display = 'none';
    this.live = document.createElement('pre');
    this.copied = document.createElement('pre');
    this.copied.className = 'copied';
    this.el.append(this.live, this.copied);
    parent.appendChild(this.el);
  }

  get visible(): boolean {
    return this.shown;
  }

  toggle(): boolean {
    this.shown = !this.shown;
    this.el.style.display = this.shown ? '' : 'none';
    this.wait = 0;
    return this.shown;
  }

  /** The live lines, refreshed ten times a second. */
  update(dt: number, lines: () => string[]): void {
    if (!this.shown) return;
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = 0.1;
    this.live.textContent = lines().join('\n');
  }

  /** Shows a message under the live lines (no copy). */
  note(text: string): void {
    this.copied.textContent = text;
  }

  /** Copies text to the clipboard (and the console, where the clipboard is refused), and shows it. */
  copy(label: string, text: string): void {
    console.log(`${label}:\n${text}`);
    this.copied.textContent = `${label} (copied):\n${text.length > 600 ? text.slice(0, 600) + '…' : text}`;
    void navigator.clipboard?.writeText(text).catch(() => {
      this.copied.textContent = `${label} (clipboard refused: see the console):\n${text.length > 600 ? text.slice(0, 600) + '…' : text}`;
    });
  }
}
