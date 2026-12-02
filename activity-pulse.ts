export type PulseRender = () => void;
export type PulseOptions = { reducedMotion: boolean; pulseSpeed: 'slow' | 'normal' | 'fast' };

const speedIntervals = { slow: 700, normal: 450, fast: 250 } as const;

// One shared phase keeps active surfaces synchronized and avoids one timer per tool.
export class ActivityPulse {
  private sources = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private phase = 0;
  private readonly redraw: PulseRender;
  private readonly options: () => PulseOptions;
  private readonly fixedInterval?: number;

  constructor(redraw: PulseRender, optionsOrInterval: (() => PulseOptions) | number = 450) {
    this.redraw = redraw;
    if (typeof optionsOrInterval === 'number') this.fixedInterval = optionsOrInterval;
    this.options = typeof optionsOrInterval === 'function' ? optionsOrInterval : () => ({ reducedMotion: false, pulseSpeed: 'normal' });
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
    return this.active && !this.options().reducedMotion && this.phase ? alternate : base;
  }

  private startTimer() {
    if (this.timer || !this.active || this.options().reducedMotion) return;
    const interval = this.fixedInterval ?? speedIntervals[this.options().pulseSpeed];
    this.timer = setInterval(() => this.advance(), interval);
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.phase = 0;
  }
}
