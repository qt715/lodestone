/**
 * Boards that are configured with HID feature reports instead of VIA's raw HID output/input reports
 * (RongYuan Hall-effect boards: Keydous NJ98-CP and siblings). The backend only moves bytes; pacing,
 * replies and checksums live in the protocol module, written once for WebHID and the desktop shell.
 */
export const FEATURE_REPORT_SIZE = 64;

export type InputListener = (reportId: number, data: Uint8Array) => void;

export interface FeatureTransport {
  readonly label: string;
  /** One 64-byte feature report with report ID 0. */
  sendFeature(report: Uint8Array): Promise<void>;
  /** The board's current 64-byte feature report (report ID 0). */
  receiveFeature(): Promise<Uint8Array>;
  /**
   * Input reports from the board's vendor input collection (another USB interface of the same board).
   * Resolves with an unsubscribe function, or throws when that collection cannot be opened.
   */
  listen(listener: InputListener): Promise<() => void>;
  close(): Promise<void>;
}

/** Feature replies come back with or without the report ID byte depending on platform; keep the 64 payload bytes. */
export function featurePayload(bytes: Uint8Array): Uint8Array {
  const body = bytes.length === FEATURE_REPORT_SIZE + 1 && bytes[0] === 0 ? bytes.subarray(1) : bytes;
  const out = new Uint8Array(FEATURE_REPORT_SIZE);
  out.set(body.subarray(0, FEATURE_REPORT_SIZE));
  return out;
}
