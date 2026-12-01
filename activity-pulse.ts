export type PulseRender = () => void;

// One shared phase keeps active surfaces synchronized and avoids one timer per tool.
export class ActivityPulse {
  private sources = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private phase = 0;
  private readonly redraw: PulseRender;
  private readonly intervalMs: number;

  constructor(redraw: PulseRender, intervalMs = 450) {
    this.redraw = redraw;
    this.intervalMs = intervalMs;
  }

  get active() { return this.sources.size > 0; }
  get currentPhase() { return this.phase; }

  set(source: string, active: boolean) {
    if (active) this.sources.add(source);
    else this.sources.delete(source);
    if (this.sources.size > 0) this.startTimer();
    else this.stopTimer();
  }

  reset() {
    this.sources.clear();
    this.stopTimer();
  }

  // Exposed for deterministic tests; production advances from the interval.
  advance() {
    if (!this.active) return;
    this.phase = this.phase ? 0 : 1;
    this.redraw();
  }

  color(base: string, alternate = 'accent') {
    return this.active && this.phase ? alternate : base;
  }

  private startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this.advance(), this.intervalMs);
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.phase = 0;
  }
}
