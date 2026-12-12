import type { DeviceLabelReader } from "../database/index.ts";
import type { ActionRecorder, DrainableActionRecorder } from "../log/index.ts";
import { deviceLabel } from "../session/index.ts";

/**
 * KONZ-UREDJAJ-TRAJNI-SRV: the "from where" of an action record. The label
 * identity.open_session stored on the session (one per account and browser,
 * from the device cookie) when there is one; for a session opened before it,
 * or when the read fails, the label of the session token (v1, one per
 * session). Either way the server derives it, never the request. Without a
 * reader (tests that do not look, a server without the database port) the v1
 * label is written at once, as before. The read and the write are held by the
 * recorder, so the shutdown's drain waits for them and their rows are not lost.
 */
export function withDeviceLabel(
  reader: DeviceLabelReader | undefined,
  token: string | undefined,
  write: (label: string | null) => unknown,
  recorder?: ActionRecorder | DrainableActionRecorder,
): void {
  const hold = (work: PromiseLike<unknown>): void => {
    if (recorder !== undefined && "hold" in recorder) recorder.hold(work);
  };
  if (reader === undefined || token === undefined) {
    const done = write(deviceLabel(token));
    if (isThenable(done)) hold(done);
    return;
  }
  hold(
    Promise.resolve()
      .then(() => reader(token))
      .then(
        (label) => label ?? deviceLabel(token),
        () => deviceLabel(token),
      )
      .then(write)
      .catch(() => undefined),
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}
