import { ID_UNHANDLED, QueuedTransport } from '../hid/transport';
import type { KeyboardDefinition } from '../device/layout';

/**
 * Handles one command and returns the reply. Firmware replies are the request buffer edited in place,
 * so handlers receive a 32-byte copy of the request and may mutate and return it.
 */
export type MockHandler = (report: Uint8Array) => Uint8Array | void;

/**
 * In-browser stand-in for the K2 HE firmware: same commands, same reply bytes, state in memory.
 * Used by unit tests and by the "demo keyboard" button so every panel works without hardware.
 * Each protocol domain installs its handlers from its own module (see ./index.ts).
 */
export class MockKeyboard extends QueuedTransport {
  readonly label = 'Demo keyboard (simulated)';
  private readonly handlers = new Map<number, MockHandler>();
  /** Simulated key travel in 0.1 mm, [row][col]; live-travel views and the analog mock read it. */
  readonly travel: number[][];

  constructor(readonly definition: KeyboardDefinition) {
    super();
    this.travel = Array.from({ length: definition.rows }, () => new Array<number>(definition.cols).fill(0));
  }

  /** Register the handler for a command id (byte 0). */
  on(command: number, handler: MockHandler): void {
    this.handlers.set(command, handler);
  }

  /** Whether the layout has a switch at this matrix position. */
  hasKey(row: number, col: number): boolean {
    return this.definition.keys.some((k) => k.row === row && k.col === col);
  }

  protected async write(report: Uint8Array): Promise<void> {
    const handler = this.handlers.get(report[0]);
    let reply: Uint8Array | void;
    if (handler) {
      reply = handler(report.slice());
    } else {
      reply = report.slice();
      reply[0] = ID_UNHANDLED;
    }
    if (reply) setTimeout(() => this.deliver(reply), 1);
  }

  protected async shutdown(): Promise<void> {}
}
