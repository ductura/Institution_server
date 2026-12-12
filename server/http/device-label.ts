import type { DeviceLabelReader } from "../database/index.ts";
import { deviceLabel } from "../session/index.ts";

/**
 * KONZ-UREDJAJ-TRAJNI-SRV: the "from where" of an action record. The label
 * identity.open_session stored on the session (one per account and browser,
 * from the device cookie) when there is one; for a session opened before it,
 * or when the read fails, the label of the session token (v1, one per
 * session). Either way the server derives it, never the request. Without a
 * reader (tests that do not look, a server without the database port) the v1
 * label is written at once, as before.
 */
export function withDeviceLabel(
  reader: DeviceLabelReader | undefined,
  token: string | undefined,
  write: (label: string | null) => void,
): void {
  if (reader === undefined || token === undefined) {
    write(deviceLabel(token));
    return;
  }
  void reader(token)
    .then(
      (label) => label ?? deviceLabel(token),
      () => deviceLabel(token),
    )
    .then(write)
    .catch(() => undefined);
}
