import type { AnalogApi, MatrixPos, RealtimeTravel } from '../../protocol/analog';

export interface PollerOptions {
  keys: readonly MatrixPos[];
  /** Key to sample more often than the sweep (the one whose graph is open). */
  focus: () => MatrixPos | null;
  /** Read the focused key again after this many sweep reads. */
  focusEvery?: number;
  /** A sweep that finishes sooner waits out the rest, leaving the transport idle for other panels. */
  minSweepMs?: number;
  onSample: (key: MatrixPos, travel: RealtimeTravel, at: number) => void;
  onError: (error: unknown) => void;
}

export interface PollerStats {
  /** Completed requests per second over the last sweep. */
  requestsPerSecond: number;
  /** Full-board refreshes per second. */
  sweepsPerSecond: number;
  /** Samples per second of the focused key. */
  focusPerSecond: number;
}

/**
 * Reads GET_REALTIME_TRAVEL for every key, one request at a time. The firmware answers one key per
 * report, so a board refresh costs one round trip per key; awaiting each request (instead of queueing
 * a whole sweep) lets commands from other panels slot in after at most one poll.
 * Pauses while the tab is hidden; stop() ends the loop after the in-flight request.
 */
export class TravelPoller {
  stats: PollerStats = { requestsPerSecond: 0, sweepsPerSecond: 0, focusPerSecond: 0 };
  private running = false;
  private wake: (() => void) | null = null;

  constructor(
    private readonly api: AnalogApi,
    private readonly opts: PollerOptions,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    document.addEventListener('visibilitychange', this.onVisibility);
    void this.loop();
  }

  stop(): void {
    this.running = false;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.wake?.();
  }

  private readonly onVisibility = () => {
    if (!document.hidden) this.wake?.();
  };

  private sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = () => {
      clearTimeout(timer);
      this.wake = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    this.wake = done;
    return promise;
  }

  private async read(key: MatrixPos): Promise<void> {
    const travel = await this.api.getRealtimeTravel(key);
    if (this.running) this.opts.onSample(key, travel, performance.now());
  }

  private async loop(): Promise<void> {
    const { keys, focus, focusEvery = 6, minSweepMs = 0 } = this.opts;
    try {
      while (this.running) {
        if (document.hidden) {
          // Woken by visibilitychange or stop(); the hour is only a backstop.
          await this.sleep(3_600_000);
          continue;
        }
        const start = performance.now();
        let requests = 0;
        let focused = 0;
        for (let i = 0; i < keys.length && this.running && !document.hidden; i++) {
          await this.read(keys[i]);
          requests++;
          const f = focus();
          if (f && (i + 1) % focusEvery === 0) {
            await this.read(f);
            requests++;
            focused++;
          }
        }
        const elapsed = performance.now() - start;
        if (elapsed > 0 && requests >= keys.length) {
          const seconds = Math.max(elapsed, minSweepMs) / 1000;
          this.stats = { requestsPerSecond: requests / (elapsed / 1000), sweepsPerSecond: 1 / seconds, focusPerSecond: focused / seconds };
        }
        if (this.running && elapsed < minSweepMs) await this.sleep(minSweepMs - elapsed);
      }
    } catch (error) {
      if (this.running) {
        this.stop();
        this.opts.onError(error);
      }
    }
  }
}
