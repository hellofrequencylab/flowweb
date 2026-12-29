// The runs fwd hosts: every `POST /v1/runs` pipeline runs here, under one abort signal. On stop,
// fwd stops taking runs, aborts the signal (the pipeline kills each vendor process group and ends
// the run as killed with an "interrupted" terminal event) and waits for every run to be recorded
// before it writes system.stopped.

export class RunHostStoppingError extends Error {
  readonly code = 'UNAVAILABLE';
  constructor(message = 'fwd is stopping; no new runs') {
    super(message);
    this.name = 'RunHostStoppingError';
  }
}

export class RunHost {
  private readonly ctrl = new AbortController();
  private readonly live = new Set<Promise<unknown>>();
  /** One controller per run in flight, so a kill switch can stop them without closing the host. */
  private readonly running = new Set<AbortController>();
  private accepting = true;

  /** Runs in flight (including their HTTP answer). */
  get size(): number {
    return this.live.size;
  }

  get stopping(): boolean {
    return !this.accepting;
  }

  /** Runs fn under the host's abort signal and tracks it until it settles. */
  track<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!this.accepting) return Promise.reject(new RunHostStoppingError());
    const own = new AbortController();
    const onHostAbort = () => own.abort(this.ctrl.signal.reason);
    if (this.ctrl.signal.aborted) onHostAbort();
    else this.ctrl.signal.addEventListener('abort', onHostAbort, { once: true });
    this.running.add(own);
    let p: Promise<T>;
    try {
      p = fn(own.signal);
    } catch (e) {
      p = Promise.reject(e);
    }
    const tracked = p.then(
      () => undefined,
      () => undefined,
    );
    this.live.add(tracked);
    void tracked.then(() => {
      this.live.delete(tracked);
      this.running.delete(own);
      this.ctrl.signal.removeEventListener('abort', onHostAbort);
    });
    return p;
  }

  /**
   * Aborts every run in flight with `reason` and keeps the host open (Aikido 1579651767). This is the
   * kill switch's half: a run already going is killed (the pipeline kills its vendor process group and
   * records it as killed), and a new one is refused by run-start's own kill-switch check rather than
   * by the host. Answers how many were aborted.
   */
  interrupt(reason: string): number {
    let n = 0;
    for (const c of this.running) {
      if (c.signal.aborted) continue;
      c.abort(reason);
      n++;
    }
    return n;
  }

  /**
   * Stops taking runs, aborts the ones in flight with `reason`, and waits up to timeoutMs for all of
   * them to settle. Returns how many were in flight and whether every one settled in time.
   */
  async drain(reason: string, timeoutMs: number): Promise<{ interrupted: number; settled: boolean }> {
    this.accepting = false;
    const interrupted = this.live.size;
    if (interrupted === 0) return { interrupted, settled: true };
    this.ctrl.abort(reason);
    let timer: NodeJS.Timeout | undefined;
    const settled = await Promise.race([
      Promise.all([...this.live]).then(() => true),
      new Promise<boolean>((ok) => {
        timer = setTimeout(() => ok(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    return { interrupted, settled };
  }
}
