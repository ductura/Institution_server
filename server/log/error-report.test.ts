import { describe, expect, it, vi } from "vitest";

import { CANARY } from "./invented.fixture.ts";
import {
  ERROR_REPORT_CLIENT_BUDGET,
  buildEnvelope,
  createErrorReporter,
  createUncaughtCapture,
  exitAfterReports,
  installUncaughtCapture,
  UNCAUGHT_WINDOW_MS,
  type ErrorReportGroup,
} from "./index.ts";
import { redact, REDACTED } from "./redact.ts";

// DAN-1567. Invented values only; the canary stands for text that must never leave the process.

const SETTINGS = {
  endpoint: "https://monitor.example.invalid/api/7/envelope/",
  publicKey: "abcd1234abcd1234",
};
const GROUP: ErrorReportGroup = {
  origin: "uncaught_exception",
  errorClass: "type_error",
  site: "server/area/file.ts:12",
};

function reporter(over: Partial<Parameters<typeof createErrorReporter>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  let time = 0;
  const fetchFake = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  const r = createErrorReporter({
    settings: SETTINGS,
    release: "0.1.0",
    environment: "staging",
    fetch: fetchFake as unknown as typeof fetch,
    now: () => time,
    ...over,
  });
  return { r, calls, fetchFake, advance: (ms: number) => (time += ms) };
}

describe("without a DSN", () => {
  it("does nothing and never touches fetch or the network", async () => {
    const fetchFake = vi.fn();
    const global = vi.spyOn(globalThis, "fetch");
    const r = createErrorReporter({
      settings: null,
      release: "0.1.0",
      environment: "production",
      fetch: fetchFake as unknown as typeof fetch,
    });
    expect(r.report(GROUP)).toBe(false);
    expect(r.pending()).toBe(false);
    await r.drain(10);
    expect(fetchFake).not.toHaveBeenCalled();
    expect(global).not.toHaveBeenCalled();
    global.mockRestore();
  });
});

describe("the envelope", () => {
  it("holds only closed codes, the release and the environment", async () => {
    const { r, calls } = reporter();
    expect(r.report(GROUP)).toBe(true);
    await r.drain(100);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(SETTINGS.endpoint);
    expect(calls[0]!.init.headers).toMatchObject({
      "x-sentry-auth": expect.stringContaining("sentry_key=abcd1234abcd1234"),
    });
    const [header, item, event] = String(calls[0]!.init.body)
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(Object.keys(header).sort()).toEqual(["event_id", "sent_at"]);
    expect(item).toEqual({ type: "event" });
    expect(event).toMatchObject({
      release: "0.1.0",
      environment: "staging",
      tags: Object.fromEntries([
        ["origin", "uncaught_exception"],
        ["error_class", "type_error"],
        ["site", "server/area/file.ts:12"],
      ]),
    });
    for (const key of [
      "message",
      "exception",
      "request",
      "user",
      "extra",
      "breadcrumbs",
      "contexts",
    ]) {
      expect(event).not.toHaveProperty(key);
    }
  });

  it("never carries the canary or anything redact hides, whatever the caller passes", () => {
    const hostile = [
      CANARY,
      `Bearer ${CANARY}`,
      `https://s3.example.invalid/b?X-Amz-Signature=${CANARY}`,
      `${CANARY}@example.invalid`,
      "x".repeat(500),
      REDACTED,
    ];
    for (const value of hostile) {
      const text = buildEnvelope(
        { origin: value, errorClass: value, site: value },
        { release: value, environment: value, now: new Date(0) },
      );
      expect(text).not.toContain(CANARY);
      expect(text).not.toContain("example.invalid");
      expect(text).toContain('"origin":"other"');
      expect(text).toContain('"site":"unknown"');
      expect(text).toContain('"release":"unknown"');
      expect(text).toContain('"environment":"production"');
    }
  });

  it("is unchanged by redact: nothing it would hide is in an event", () => {
    const text = buildEnvelope(GROUP, {
      release: "0.1.0",
      environment: "staging",
      now: new Date(0),
    });
    const event = JSON.parse(text.split("\n")[2]!) as Record<string, unknown>;
    const rest = Object.fromEntries(Object.entries(event).filter(([key]) => key !== "event_id"));
    expect(redact(rest)).toEqual(rest);
  });

  it("refuses a site that is not a file of this repository, a page code or unknown", () => {
    for (const site of [
      "/etc/passwd:1",
      "server/x.ts:0",
      "../server/x.ts:1",
      `server/${CANARY}.ts:1 `,
    ]) {
      expect(
        buildEnvelope(
          { ...GROUP, site },
          { release: "1", environment: "production", now: new Date(0) },
        ),
      ).toContain('"site":"unknown"');
    }
    expect(
      buildEnvelope(
        { ...GROUP, site: "page:home" },
        { release: "1", environment: "production", now: new Date(0) },
      ),
    ).toContain('"site":"page:home"');
  });
});

describe("one send per group and window", () => {
  it("sends the same group once per UNCAUGHT_WINDOW_MS and another group at once", async () => {
    const { r, calls, advance } = reporter();
    expect(r.report(GROUP)).toBe(true);
    expect(r.report(GROUP)).toBe(false);
    expect(r.report({ ...GROUP, errorClass: "range_error" })).toBe(true);
    advance(UNCAUGHT_WINDOW_MS - 1);
    expect(r.report(GROUP)).toBe(false);
    advance(1);
    expect(r.report(GROUP)).toBe(true);
    await r.drain(100);
    expect(calls).toHaveLength(3);
  });
});

describe("room of the groups", () => {
  it("lets no number of browser groups silence a crash of the process", async () => {
    const { r, fetchFake, advance } = reporter({ windowMs: 60_000 });
    const word = (n: number) => String.fromCharCode(97 + (n % 26), 97 + (Math.floor(n / 26) % 26));
    let started = 0;
    for (let i = 0; i < 400; i += 1) {
      if (r.report({ origin: "client_error", errorClass: "other", site: `page:${word(i)}` })) {
        started += 1;
      }
    }
    expect(started).toBe(ERROR_REPORT_CLIENT_BUDGET);
    expect(r.report(GROUP)).toBe(true);
    expect(r.report({ ...GROUP, origin: "unhandled_rejection" })).toBe(true);
    await r.drain(100);
    expect(fetchFake).toHaveBeenCalledTimes(ERROR_REPORT_CLIENT_BUDGET + 2);
    // A new window renews the budget.
    advance(60_000);
    expect(r.report({ origin: "client_render", errorClass: "other", site: "page:zz" })).toBe(true);
    await r.drain(100);
  });

  it("sends at most 15 of 225 distinct client groups in one window and still sends uncaught_exception", async () => {
    const { r, fetchFake } = reporter({ windowMs: 60_000 });
    const origins = ["client_error", "client_unhandledrejection", "client_render"];
    const classes = ["type_error", "range_error", "other", "syntax_error", "reference_error"];
    let n = 0;
    for (const origin of origins) {
      for (const errorClass of classes) {
        for (let i = 0; i < 15; i += 1) {
          r.report({ origin, errorClass, site: `page:p${String.fromCharCode(97 + i)}` });
          n += 1;
        }
      }
    }
    expect(n).toBe(225);
    await r.drain(100);
    expect(fetchFake.mock.calls.length).toBeLessThanOrEqual(15);
    expect(r.report(GROUP)).toBe(true);
    await r.drain(100);
    expect(fetchFake.mock.calls.length).toBeLessThanOrEqual(16);
    expect(String(fetchFake.mock.calls.at(-1)?.[1]?.body)).toContain("uncaught_exception");
  });
});

describe("a failing send", () => {
  it("never throws, rejects or leaves the reporter pending", async () => {
    for (const fetchFake of [
      () => Promise.reject(new Error(CANARY)),
      () => {
        throw new Error(CANARY);
      },
      () => new Promise(() => undefined),
    ]) {
      const { r } = reporter({ fetch: fetchFake as unknown as typeof fetch, timeoutMs: 20 });
      expect(() => r.report(GROUP)).not.toThrow();
      await expect(r.drain(200)).resolves.toBeUndefined();
    }
  });

  it("does not stop the uncaught capture: the line, the raise and the exit still happen", async () => {
    const { r } = reporter({
      fetch: (() => Promise.reject(new Error(CANARY))) as unknown as typeof fetch,
    });
    const lines: string[] = [];
    const exits: number[] = [];
    const listeners: ((e: unknown) => void)[] = [];
    installUncaughtCapture(
      { on: (_e, l) => listeners.push(l), off: () => undefined },
      {
        exit: exitAfterReports(r, (code) => exits.push(code)),
        capture: createUncaughtCapture({
          log: (_l, e, f) => lines.push(`${e} ${JSON.stringify(f)}`),
          raise: (group) => void r.report(group),
        }),
      },
    );
    listeners[0]!(new TypeError(CANARY));
    await r.drain(100);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(exits).toEqual([1]);
  });

  it("waits for a send in flight before it exits, but only up to the limit", async () => {
    const slow = reporter({
      fetch: (() => new Promise(() => undefined)) as unknown as typeof fetch,
    });
    slow.r.report(GROUP);
    const exit = vi.fn();
    const result = exitAfterReports(slow.r, exit, 30)(1);
    expect(exit).not.toHaveBeenCalled();
    await result;
    expect(exit).toHaveBeenCalledWith(1);
    const idle = reporter();
    exitAfterReports(idle.r, exit, 30)(1);
    expect(exit).toHaveBeenCalledTimes(2);
  });
});
