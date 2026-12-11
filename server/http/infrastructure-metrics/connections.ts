// SRV-INFRA-METRIKE: the state of each connection of the infrastructure view,
// in closed words only. The databases come from the registry's health()
// (main, logs, legal), storage and signing from the readiness check of the
// entry point (the same one /api/v1/ready uses). The web process does not
// open the job queue (only the worker does, server/database/queue), so the
// queue is nije_provjereno unless the readiness report carries it.
//
// One read answers every caller for `reuseMs`, and only one read runs at a
// time, so many open boards do not multiply the checks. A source that throws,
// rejects or does not answer within `deadlineMs` gives nedostupno for its
// connections; the read never rejects.
import type {
  InfrastructureConnections,
  InfrastructureConnectionState,
} from "../../contracts/index.ts";
import type { HealthReport } from "../../database/index.ts";

/** The words a source may give; anything else reads as nedostupno. */
const WORDS: ReadonlySet<unknown> = new Set(["ok", "nedostupno", "nije_konfigurirano"]);

export type ReadinessCapabilities = {
  readonly capabilities: Partial<Record<"database" | "storage" | "signing" | "queue", string>>;
};

export type ConnectionSources = {
  readonly health: () => Promise<HealthReport>;
  /** The readiness check of the entry point; without it storage and signing are nije_provjereno. */
  readonly readiness?: () => Promise<ReadinessCapabilities>;
  /** How long one read answers every caller; 5 s by default. */
  readonly reuseMs?: number;
  /** How long a source may take; 2.5 s by default. */
  readonly deadlineMs?: number;
  /** For tests: a monotonic clock in ms. */
  readonly monotonic?: () => number;
};

export const CONNECTIONS_REUSE_MS = 5_000;
export const CONNECTIONS_DEADLINE_MS = 2_500;

const DOWN: unique symbol = Symbol("down");

/** Own data property `key` of `value`, or undefined (no getter, no inherited key). */
function own(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function word(
  value: unknown,
  missing: InfrastructureConnectionState,
): InfrastructureConnectionState {
  if (value === undefined) return missing;
  return WORDS.has(value) ? (value as InfrastructureConnectionState) : "nedostupno";
}

async function within<T>(source: () => Promise<T>, deadlineMs: number): Promise<T | typeof DOWN> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof DOWN>((resolve) => {
    timer = setTimeout(() => resolve(DOWN), deadlineMs);
  });
  const answer: Promise<T | typeof DOWN> = Promise.resolve()
    .then(source)
    .catch((): typeof DOWN => DOWN);
  return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
}

/** The connection read of the view; never rejects. */
export function createConnectionsReader(
  sources: ConnectionSources,
): () => Promise<InfrastructureConnections> {
  if (typeof sources.health !== "function") throw new RangeError("health must be a function");
  const reuseMs = sources.reuseMs ?? CONNECTIONS_REUSE_MS;
  const deadlineMs = sources.deadlineMs ?? CONNECTIONS_DEADLINE_MS;
  const monotonic = sources.monotonic ?? (() => performance.now());
  let last: { at: number; value: InfrastructureConnections } | undefined;
  let running: Promise<InfrastructureConnections> | undefined;

  async function readOnce(): Promise<InfrastructureConnections> {
    const readiness = sources.readiness;
    const [health, ready] = await Promise.all([
      within(sources.health, deadlineMs),
      readiness === undefined ? Promise.resolve(undefined) : within(readiness, deadlineMs),
    ]);
    const database = (name: string): InfrastructureConnectionState =>
      health === DOWN ? "nedostupno" : word(own(health, name), "nedostupno");
    const capabilities = ready === DOWN ? undefined : own(ready, "capabilities");
    const capability = (name: string): InfrastructureConnectionState =>
      ready === DOWN ? "nedostupno" : word(own(capabilities, name), "nije_provjereno");
    return {
      mainDatabase: database("main"),
      logsDatabase: database("logs"),
      legalDatabase: database("legal"),
      storage: capability("storage"),
      signing: capability("signing"),
      queue:
        ready === DOWN ? "nije_provjereno" : word(own(capabilities, "queue"), "nije_provjereno"),
    };
  }

  return () => {
    if (last !== undefined && monotonic() - last.at < reuseMs) return Promise.resolve(last.value);
    if (running !== undefined) return running;
    running = readOnce()
      .then((value) => {
        last = { at: monotonic(), value };
        return value;
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
}
