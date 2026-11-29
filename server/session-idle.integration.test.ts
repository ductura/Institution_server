// MAIN-FIX-ISTEK (Ductus#2063 c.7256306678, Codex finding on SRV#1055 at
// server/http/start.ts:77): the real entry point hands startServer an idle
// tracker that reads network.session_idle_minutes. Before the fix server.ts
// passed no `idle`, so every session expired after 30 minutes whatever the
// setting said; the case "60 is still alive after 31 minutes" fails then.
//
// The test starts the real server/server.ts in this process, as
// operator-routes.integration.test.ts does, and records what main() hands to
// startServer. The reader is the real createIdleMinutesFor (cache included)
// over a fake withActor that answers settings.session_idle_minutes() from an
// invented table of tokens; that main() builds it over databases.main is
// checked. The clock is performance.now(), the monotonic clock of the tracker
// and of the cache, set by the test. Requests go over HTTP to a mounted route
// that needs a session; only the idle check of the running server is
// asserted, not what the route answers behind it (its database is invalid).
import { request as httpRequest } from "node:http";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type * as httpModule from "./http/index.ts";
import type { Route, StartOptions } from "./http/index.ts";

const MINUTE_MS = 60_000;
// Invented session tokens in the format of identity.open_session (43 base64url characters).
const TOKEN_60 = "a".repeat(43);
const TOKEN_UNSET = "b".repeat(43);
const TOKEN_OUT = "c".repeat(43);

const state = vi.hoisted(() => ({
  minutes: new Map<string, number | null>(),
  readers: [] as unknown[],
  queries: [] as string[],
}));

type Running = Awaited<ReturnType<typeof httpModule.startServer>>;
const started: { options: StartOptions; running: Running }[] = [];
let recording = false;

vi.mock("./http/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof httpModule>();
  // settings.session_idle_minutes() for the invented sessions; any other token has no session.
  const fakeWithActor = (async (token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string) {
        state.queries.push(sql);
        if (!state.minutes.has(token)) {
          throw Object.assign(new Error("not authenticated"), { code: "ZD401" });
        }
        return { rows: [{ minutes: state.minutes.get(token) }], rowCount: 1 };
      },
    })) as never;
  return {
    ...real,
    startServer: async (options: StartOptions) => {
      const running = await real.startServer(options);
      if (recording) started.push({ options, running });
      return running;
    },
    createIdleMinutesFor: (
      withActor: unknown,
      options?: Parameters<typeof real.createIdleMinutesFor>[1],
    ) => {
      state.readers.push(withActor);
      return real.createIdleMinutesFor(fakeWithActor, options);
    },
    installShutdown: () => undefined,
    createMetricsSampling: (options: Parameters<typeof real.createMetricsSampling>[0]) => ({
      ...real.createMetricsSampling(options),
      start: () => undefined,
    }),
  };
});

const ORIGIN = "https://ductura.invalid";
const ENV = {
  APP_DATABASE_URL: "postgres://app:x@db.invalid:5432/ductura",
  APP_ORIGIN: ORIGIN,
  PORT: "0",
  HOST: "127.0.0.1",
};
const saved = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));

let clock = 0;
const at = (minutes: number) => {
  clock = minutes * MINUTE_MS;
};

function code(port: number, path: string, token: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const headers = {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      cookie: `__Host-ductus_session=${token}`,
    };
    const req = httpRequest(
      { host: "127.0.0.1", port, method: "GET", path, headers, agent: false },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
        res.on("end", () => {
          try {
            resolve((JSON.parse(body) as { code?: string }).code);
          } catch {
            resolve(undefined);
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** A mounted GET route without parameters that needs a session (so it is idle-checked). */
const sessionRoute = (routes: readonly Route[]): Route | undefined =>
  routes.find(
    ({ contract }) =>
      contract.method === "GET" &&
      contract.access !== "anyone" &&
      contract.access !== "identity_provider" &&
      !contract.path.includes("{") &&
      !contract.path.startsWith("/api/v1/ops"),
  );

beforeAll(async () => {
  Object.assign(process.env, ENV);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    recording = true;
    await import("./server.ts");
  } finally {
    recording = false;
    log.mockRestore();
  }
  vi.spyOn(performance, "now").mockImplementation(() => clock);
}, 30_000);

afterEach(() => {
  state.queries.length = 0;
});

afterAll(async () => {
  vi.restoreAllMocks();
  for (const { running } of started) await running.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("the idle limit of the real entry point", () => {
  it("hands startServer a tracker whose reader is built over main's withActor", () => {
    expect(started).toHaveLength(1);
    const { options } = started[0]!;
    expect(options.idle).toBeDefined();
    expect(state.readers).toEqual([options.databases.main.withActor]);
    expect(sessionRoute(options.routes)).toBeDefined();
  });

  it("with the setting at 60 a session is alive after 31 minutes and expires at 60", async () => {
    state.minutes.set(TOKEN_60, 60);
    const { options, running } = started[0]!;
    const path = sessionRoute(options.routes)!.contract.path;
    at(0);
    options.idle!.touch(TOKEN_60);
    at(31);
    expect(await code(running.port, path, TOKEN_60)).not.toBe("session_idle_expired");
    expect(state.queries).toEqual(["SELECT settings.session_idle_minutes() AS minutes"]);
    at(59);
    expect(await code(running.port, path, TOKEN_60)).not.toBe("session_idle_expired");
    at(60);
    expect(await code(running.port, path, TOKEN_60)).toBe("session_idle_expired");
  });

  it("without the setting the limit is 30 minutes", async () => {
    state.minutes.set(TOKEN_UNSET, null);
    const { options, running } = started[0]!;
    const path = sessionRoute(options.routes)!.contract.path;
    at(1_000);
    options.idle!.touch(TOKEN_UNSET);
    at(1_029);
    expect(await code(running.port, path, TOKEN_UNSET)).not.toBe("session_idle_expired");
    at(1_030);
    expect(await code(running.port, path, TOKEN_UNSET)).toBe("session_idle_expired");
  });

  it("a session the database refuses, or a value out of bounds, gets 30 minutes", async () => {
    state.minutes.set(TOKEN_OUT, 500);
    const { options, running } = started[0]!;
    const path = sessionRoute(options.routes)!.contract.path;
    const unknown = "d".repeat(43);
    at(2_000);
    options.idle!.touch(TOKEN_OUT);
    options.idle!.touch(unknown);
    at(2_030);
    expect(await code(running.port, path, TOKEN_OUT)).toBe("session_idle_expired");
    expect(await code(running.port, path, unknown)).toBe("session_idle_expired");
  });
});
