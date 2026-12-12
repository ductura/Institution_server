import type { WithActor } from "./with-actor.ts";

/**
 * KONZ-UREDJAJ-TRAJNI-SRV: the device label identity.open_session stored on
 * the session (from the device cookie and the account), or null for a session
 * opened before it, or for no session at all. An error is the caller's.
 */
export type DeviceLabelReader = (token: string) => Promise<string | null>;

export const SESSION_DEVICE_LABEL_SQL = "SELECT app.session_device_label() AS label";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A reader over `withActor`; the token is only presented, never a parameter of the statement. */
export function createDeviceLabelReader(withActor: WithActor): DeviceLabelReader {
  return async (token) => {
    const row = await withActor(
      token,
      async (tx) => (await tx.query<{ label: unknown }>(SESSION_DEVICE_LABEL_SQL)).rows[0],
    );
    const label = typeof row?.label === "string" ? row.label.toLowerCase() : null;
    return label !== null && UUID.test(label) ? label : null;
  };
}
