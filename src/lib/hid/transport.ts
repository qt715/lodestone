/** Raw HID reports on the VIA/Keychron interface are always 32 bytes, both directions. */
export const REPORT_SIZE = 32;

/** VIA answers commands it does not know with this id in byte 0. */
export const ID_UNHANDLED = 0xff;

export class HidError extends Error {}

export interface RequestOptions {
  /** Decide whether an incoming report answers this request. Defaults to {@link defaultMatch}. */
  match?: (reply: Uint8Array, request: Uint8Array) => boolean;
  timeoutMs?: number;
}

export interface Transport {
  readonly label: string;
  /**
   * Send one command (padded to 32 bytes) and resolve with the 32-byte reply.
   * Requests are serialized: the firmware answers one command at a time on a shared endpoint.
   */
  request(payload: ArrayLike<number>, options?: RequestOptions): Promise<Uint8Array>;
  /**
   * Send one 32-byte report in the same serialized queue without waiting for a reply
   * (used by `0xAD` live RGB streaming chunks with `no_reply` set).
   */
  send?(payload: ArrayLike<number>): Promise<void>;
  close(): Promise<void>;
}

/**
 * Keychron groups (0xA7 misc, 0xA8 RGB, 0xA9 analog) echo the sub-command in byte 1;
 * VIA echoes the command id in byte 0. Unknown commands come back as 0xFF.
 */
export function defaultMatch(reply: Uint8Array, request: Uint8Array): boolean {
  if (reply[0] === ID_UNHANDLED) return true;
  if (reply[0] !== request[0]) return false;
  if (request[0] >= 0xa7 && request[0] <= 0xa9) return reply[1] === request[1];
  return true;
}

export function toReport(payload: ArrayLike<number>): Uint8Array {
  if (payload.length > REPORT_SIZE) throw new HidError(`report too long: ${payload.length} bytes`);
  const report = new Uint8Array(REPORT_SIZE);
  report.set(Array.from(payload));
  return report;
}

interface Pending {
  request: Uint8Array;
  match: NonNullable<RequestOptions['match']>;
  resolve: (reply: Uint8Array) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Serializes requests and pairs them with replies; subclasses only move bytes. */
export abstract class QueuedTransport implements Transport {
  abstract readonly label: string;
  private queue: Promise<unknown> = Promise.resolve();
  private pending: Pending | null = null;
  protected closed = false;

  protected abstract write(report: Uint8Array): Promise<void>;
  protected abstract shutdown(): Promise<void>;

  request(payload: ArrayLike<number>, options: RequestOptions = {}): Promise<Uint8Array> {
    const request = toReport(payload);
    const run = () => this.sendRequest(request, options);
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  send(payload: ArrayLike<number>): Promise<void> {
    const report = toReport(payload);
    const run = () => {
      if (this.closed) return Promise.reject(new HidError('device is disconnected'));
      return this.write(report);
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private sendRequest(request: Uint8Array, { match = defaultMatch, timeoutMs = 1000 }: RequestOptions): Promise<Uint8Array> {
    if (this.closed) return Promise.reject(new HidError('device is disconnected'));
    const { promise, resolve, reject } = Promise.withResolvers<Uint8Array>();
    const timer = setTimeout(() => {
      this.pending = null;
      reject(new HidError(`no reply to command 0x${hex(request[0])}${request[0] >= 0xa7 ? ` 0x${hex(request[1])}` : ''}`));
    }, timeoutMs);
    this.pending = { request, match, resolve, reject, timer };
    this.write(request).catch((error: unknown) => {
      clearTimeout(timer);
      this.pending = null;
      reject(error instanceof Error ? error : new HidError(String(error)));
    });
    return promise;
  }

  /** Feed one incoming report. Reports nobody is waiting for are dropped. */
  protected deliver(reply: Uint8Array): void {
    const pending = this.pending;
    if (!pending || !pending.match(reply, pending.request)) return;
    clearTimeout(pending.timer);
    this.pending = null;
    pending.resolve(reply);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new HidError('device is disconnected'));
      this.pending = null;
    }
    await this.shutdown();
  }
}

export function hex(value: number, width = 2): string {
  return value.toString(16).toUpperCase().padStart(width, '0');
}
