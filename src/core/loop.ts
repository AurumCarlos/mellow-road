/**
 * Fixed-timestep loop with an accumulator. Simulation runs at `hz`
 * regardless of the display rate; rendering receives the interpolation
 * factor between the last two simulation states.
 */
export class Loop {
  private acc = 0;
  private last = 0;
  private raf = 0;
  private running = false;
  readonly dt: number;

  constructor(
    hz: number,
    private step: (dt: number) => void,
    private render: (alpha: number, frameDt: number) => void,
  ) {
    this.dt = 1 / hz;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      // Clamp long frames (tab switch) to avoid a spiral of death.
      const frame = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.acc += frame;
      let steps = 0;
      while (this.acc >= this.dt && steps < 12) {
        this.step(this.dt);
        this.acc -= this.dt;
        steps++;
      }
      if (steps === 12) this.acc = 0;
      this.render(this.acc / this.dt, frame);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }
}
