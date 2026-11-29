import { randomBytes } from "node:crypto";

import { UNCAUGHT_ERROR_CLASSES, UNCAUGHT_ORIGINS, UNCAUGHT_WINDOW_MS } from "./uncaught.ts";

/**
 * Error monitoring (DAN-1567, baza-i-pogon §4.9): one Sentry envelope per
 * error group, sent to a GlitchTip or Sentry DSN with the platform `fetch`
 * and no dependency. The equivalent of `sendDefaultPii=false` and a
 * `beforeSend` that drops bodies is that the event is built here from closed
 * codes only: origin, error class and site, the release and the environment.
 * No message, stack, request, user, header or free text exists in it; a value
 * outside its closed list is replaced by `other` / `unknown` before it is
 * written, so even a bug upstream cannot put text of a work or a person in.
 *
 * Without a DSN `createErrorReporter` returns a reporter that does nothing
 * and never touches `fetch`. A send that fails, times out or throws is
 * dropped: it never reaches the caller and never stops the server.
 */

export const CLIENT_REPORT_ORIGINS = [
  "client_error",
  "client_unhandledrejection",
  "client_render",
] as const;
const ORIGINS: readonly string[] = [...UNCAUGHT_ORIGINS, ...CLIENT_REPORT_ORIGINS];
const CLASSES: readonly string[] = [...UNCAUGHT_ERROR_CLASSES];
// A file of this repository with a line, or a page code of the web as `page:<code>`, or `unknown`.
const SITE_RE =
  /^(?:(?:server|scripts|packages|dist)\/[A-Za-z0-9_./-]{1,160}\.(?:ts|js|mjs):[1-9][0-9]{0,6}|page:[a-z_]{1,32}|unknown)$/u;
const VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:[-+][0-9A-Za-z.-]{1,24})?$/u;

export const ERROR_REPORT_TIMEOUT_MS = 3_000;
export const ERROR_REPORT_MAX_GROUPS = 200;
/** The closed lists of client.error.post allow 3 x 5 x 15 = 225 groups; they never use the room of the server's own. */
export const ERROR_REPORT_MAX_CLIENT_GROUPS = 300;
/** Envelopes of all client_* groups together per window; process groups never spend it. */
export const ERROR_REPORT_CLIENT_BUDGET = 15;

export type ErrorReportGroup = {
  readonly origin: string;
  readonly errorClass: string;
  readonly site: string;
};

export type ErrorReporterOptions = {
  /** The envelope endpoint and public key (server/settings errorReportSettings); null: off. */
  readonly settings: { readonly endpoint: string; readonly publicKey: string } | null;
  readonly release: string;
  readonly environment: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly windowMs?: number;
  readonly timeoutMs?: number;
};

export type ErrorReporter = {
  /** Queues one group for sending; true when a send was started. Never throws. */
  report(group: ErrorReportGroup): boolean;
  /** True while a send is in flight. */
  pending(): boolean;
  /** Resolves when every send in flight ended or after `ms`, whichever is first. Never rejects. */
  drain(ms: number): Promise<void>;
};

const OFF: ErrorReporter = {
  report: () => false,
  pending: () => false,
  drain: () => Promise.resolve(),
};

/** The three codes as they are sent; anything outside its closed shape becomes `other` / `unknown`. */
export function closedGroup(group: ErrorReportGroup): ErrorReportGroup {
  const { origin, errorClass, site } = group;
  return {
    origin: typeof origin === "string" && ORIGINS.includes(origin) ? origin : "other",
    errorClass:
      typeof errorClass === "string" && CLASSES.includes(errorClass) ? errorClass : "other",
    site: typeof site === "string" && SITE_RE.test(site) ? site : "unknown",
  };
}

/** The envelope text: header, item header and the event, one JSON line each. */
export function buildEnvelope(
  group: ErrorReportGroup,
  context: { release: string; environment: string; now: Date },
): string {
  const closed = closedGroup(group);
  const eventId = randomBytes(16).toString("hex");
  const sentAt = context.now.toISOString();
  // The wire names are snake_case; built from pairs, not object literals.
  const event = Object.fromEntries([
    ["event_id", eventId],
    ["timestamp", sentAt],
    ["platform", "node"],
    ["level", "error"],
    ["release", VERSION_RE.test(context.release) ? context.release : "unknown"],
    [
      "environment",
      context.environment === "staging" || context.environment === "development"
        ? context.environment
        : "production",
    ],
    ["fingerprint", [closed.origin, closed.errorClass, closed.site]],
    [
      "tags",
      Object.fromEntries([
        ["origin", closed.origin],
        ["error_class", closed.errorClass],
        ["site", closed.site],
      ]),
    ],
  ]);
  const header = Object.fromEntries([
    ["event_id", eventId],
    ["sent_at", sentAt],
  ]);
  return [JSON.stringify(header), JSON.stringify({ type: "event" }), JSON.stringify(event)].join(
    "\n",
  );
}

export function createErrorReporter(options: ErrorReporterOptions): ErrorReporter {
  const { settings } = options;
  if (settings === null) return OFF;
  const send = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const windowMs = options.windowMs ?? UNCAUGHT_WINDOW_MS;
  const timeoutMs = options.timeoutMs ?? ERROR_REPORT_TIMEOUT_MS;
  const sent = new Map<string, number>();
  const sentClient = new Map<string, number>();
  let clientWindowStart = 0;
  let clientSpent = 0;
  const inFlight = new Set<Promise<void>>();

  return {
    report(group) {
      try {
        const closed = closedGroup(group);
        const key = `${closed.origin}:${closed.errorClass}:${closed.site}`;
        const at = now();
        // Browser reports have a room of their own: anonymous traffic can never
        // fill the one a crash of this process needs.
        const isClient = closed.origin.startsWith("client_");
        const book = isClient ? sentClient : sent;
        const max = isClient ? ERROR_REPORT_MAX_CLIENT_GROUPS : ERROR_REPORT_MAX_GROUPS;
        const last = book.get(key);
        if (last !== undefined && at - last < windowMs) return false;
        if (book.size >= max) {
          for (const [old, time] of book) if (at - time >= windowMs) book.delete(old);
          if (book.size >= max) return false;
        }
        if (isClient) {
          // One shared budget for every client group: a crowd of distinct groups cannot flood the DSN.
          if (clientSpent > 0 && at - clientWindowStart >= windowMs) clientSpent = 0;
          if (clientSpent === 0) clientWindowStart = at;
          if (clientSpent >= ERROR_REPORT_CLIENT_BUDGET) return false;
          clientSpent += 1;
        }
        book.set(key, at);
        const body = buildEnvelope(closed, {
          release: options.release,
          environment: options.environment,
          now: new Date(at),
        });
        const request = Promise.resolve()
          .then(() =>
            send(settings.endpoint, {
              method: "POST",
              headers: {
                "content-type": "application/x-sentry-envelope",
                "x-sentry-auth": `Sentry sentry_version=7, sentry_client=ductura-institution-server, sentry_key=${settings.publicKey}`,
              },
              body,
              redirect: "error",
              signal: AbortSignal.timeout(timeoutMs),
            }),
          )
          .then(() => undefined)
          .catch(() => undefined)
          .finally(() => inFlight.delete(request));
        inFlight.add(request);
        return true;
      } catch {
        return false;
      }
    },
    pending: () => inFlight.size > 0,
    drain(ms) {
      if (inFlight.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        void Promise.allSettled([...inFlight]).then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

/**
 * An `exit` for installUncaughtCapture: waits (at most `ms`) for a report in
 * flight, then exits. Without a report in flight it exits at once.
 */
export function exitAfterReports(
  reporter: ErrorReporter,
  exit: (code: 1) => unknown,
  ms = ERROR_REPORT_TIMEOUT_MS,
): (code: 1) => unknown {
  return (code) => {
    if (!reporter.pending()) return exit(code);
    return reporter.drain(ms).then(() => exit(code));
  };
}
