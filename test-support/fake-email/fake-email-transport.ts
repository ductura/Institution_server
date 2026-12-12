// In-memory mail transport for tests and local runs (POG-EMAIL-TRANSAKCIJSKI).
// Production code never imports test-support (docs/server-map.md §2).
import type { EmailTransport, OutgoingEmail } from "../../server/external/email/index.ts";

export type FakeEmailTransport = EmailTransport & {
  /** Messages accepted so far, oldest first; copies, so a test cannot change the outbox. */
  readonly outbox: () => readonly OutgoingEmail[];
  /** The next `send` calls fail with this fault until `null` is set again. */
  failWith(fault: "rejected" | "unavailable" | null): void;
};

/** Never touches the network. */
export function createFakeEmailTransport(): FakeEmailTransport {
  const sent: OutgoingEmail[] = [];
  let failure: "rejected" | "unavailable" | null = null;
  return {
    send(message) {
      if (failure !== null) return Promise.resolve({ ok: false, fault: failure });
      sent.push({ ...message });
      return Promise.resolve({ ok: true });
    },
    outbox: () => sent.map((message) => ({ ...message })),
    failWith(fault) {
      failure = fault;
    },
  };
}
