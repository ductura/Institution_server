import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import {
  CROSSREF_GATE,
  createDatabases,
  createLayers,
  startServer,
  type Running,
} from "../index.ts";

import { createWorkSourceCheckRouteFor } from "./check.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const SOURCE = "00000000-0000-4000-8000-00000000c0a1";
const INSTANT = new Date("2026-11-20T10:00:00.000Z");
const DEVELOPMENT = {
  NODE_ENV: "development",
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  ["SOURCE_LOOKUP_CONTACT"]: "operater@example.invalid",
};
const RECORD = {
  id: SOURCE,
  type: "book",
  authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
  year: 2019,
  title: "Izmišljena knjiga o kućnom kompostiranju",
  place: "Izmišljeni grad",
  publisher: "Izmišljena naklada",
};
const row = (extra: object = {}) => ({
  id: SOURCE,
  record: RECORD,
  doi: "10.99999/izmisljeno",
  isbn: null,
  undated: false,
  requirement: null,
  createdAt: INSTANT,
  updatedAt: INSTANT,
  ...extra,
});
const CATALOGUE = {
  message: {
    title: ["Izmišljena knjiga o kućnom kompostiranju"],
    type: "book",
    author: [{ family: "Izmišljeni", given: "Autor" }],
    issued: { "date-parts": [[2019]] },
  },
};

let running: Running | undefined;
beforeEach(() => {
  CROSSREF_GATE.at = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function open(
  sources: object[],
  answer: (url: string) => Response | Promise<Response> = () => Response.json(CATALOGUE),
  env: NodeJS.ProcessEnv = DEVELOPMENT,
  account: { slug?: string; role?: string } = {},
) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => answer(String(input)));
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string) {
        const rows = sql.includes("institution.work_source_records(")
          ? sources
          : [
              {
                ["institution_slug"]: account.slug ?? "demo-fakultet",
                institutionDisplayName: null,
                homeOrg: null,
                displayName: null,
                roles: [account.role ?? "student"],
                userId: "00000000-0000-0000-0000-000000000001",
                institutionId: "00000000-0000-0000-0000-000000000002",
              },
            ];
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [createWorkSourceCheckRouteFor({ withActor }, env, fetcher)],
  });
  const check = (id = SOURCE, headers: Record<string, string> = {}) =>
    fetch(
      `http://127.0.0.1:${running?.port}/api/v1/student/assignments/${ASSIGNMENT}/sources/${id}/check`,
      {
        method: "POST",
        headers: { origin: ORIGIN, cookie: `__Host-ductus_session=${TOKEN}`, ...headers },
      },
    );
  return { check, fetcher };
}

describe("POST .../sources/{sourceId}/check", () => {
  it("answers found, and sends the catalogue nothing but the DOI", async () => {
    const { check, fetcher } = await open([row()]);
    const response = await check();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      sourceId: SOURCE,
      via: "doi",
      status: "found",
      differences: [],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://api.crossref.org/works/10.99999%2Fizmisljeno");
    expect(JSON.stringify(init)).not.toContain("kompostiranju");
    expect(init?.body).toBeUndefined();
  });

  it("checks an ISBN-only source against the book catalogue and sends it nothing but the ISBN", async () => {
    const isbn = "9780000000422";
    const book = {
      [`ISBN:${isbn}`]: {
        title: "Izmišljena knjiga o kućnom kompostiranju",
        authors: [{ name: "Autor Izmišljeni" }],
        ["publish_date"]: "2019",
      },
    };
    const { check, fetcher } = await open([row({ doi: null, isbn })], () => Response.json(book));
    const response = await check();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      sourceId: SOURCE,
      via: "isbn",
      status: "found",
      differences: [],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `https://openlibrary.org/api/books?bibkeys=ISBN%3A${isbn}&format=json&jscmd=data`,
    );
    expect(JSON.stringify(init)).not.toContain("kompostiranju");
    expect(init?.body).toBeUndefined();
  });

  it("names what does not match, with no verdict and no percentage", async () => {
    const other = {
      message: {
        ...CATALOGUE.message,
        title: ["Drugi naslov"],
        issued: { "date-parts": [[2001]] },
      },
    };
    const { check } = await open([row()], () => Response.json(other));
    await expect((await check()).json()).resolves.toEqual({
      sourceId: SOURCE,
      via: "doi",
      status: "mismatch",
      differences: ["title", "year"],
    });
  });

  it("answers not_found when the catalogue has no record, and no_identifier without a call", async () => {
    const missing = await open([row()], () => new Response("{}", { status: 404 }));
    await expect((await missing.check()).json()).resolves.toMatchObject({ status: "not_found" });
    await running?.close();
    const bare = await open([row({ doi: null })]);
    await expect((await bare.check()).json()).resolves.toEqual({
      sourceId: SOURCE,
      via: null,
      status: "no_identifier",
      differences: [],
    });
    expect(bare.fetcher).not.toHaveBeenCalled();
  });

  it("is 404 for an unknown source or malformed id, without calling the catalogue", async () => {
    const { check, fetcher } = await open([row()]);
    expect((await check("00000000-0000-4000-8000-00000000c0ff")).status).toBe(404);
    expect((await check("nije-id")).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is 404 for a work that is not the caller's (the list refuses)", async () => {
    const withActor: WithActor = async (_token, run) =>
      run({ query: async () => ({ rows: [], rowCount: 0 }) } as never);
    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [createWorkSourceCheckRouteFor({ withActor }, DEVELOPMENT, vi.fn<typeof fetch>())],
    });
    const response = await fetch(
      `http://127.0.0.1:${running.port}/api/v1/student/assignments/${ASSIGNMENT}/sources/${SOURCE}/check`,
      { method: "POST", headers: { origin: ORIGIN, cookie: `__Host-ductus_session=${TOKEN}` } },
    );
    expect(response.status).toBe(404);
  });

  it("refuses a missing cookie and a missing origin", async () => {
    const { check, fetcher } = await open([row()]);
    expect((await check(SOURCE, { cookie: "" })).status).toBe(401);
    expect((await check(SOURCE, { origin: "https://vanjski.example.invalid" })).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("answers a repeat within a second with 429 and Retry-After", async () => {
    const { check } = await open([row()]);
    expect((await check()).status).toBe(200);
    const limited = await check();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("1");
  });

  it.each([
    [{ role: "teacher" }, DEVELOPMENT, 403],
    [{ slug: "izmisljeni-fakultet" }, DEVELOPMENT, 403],
    [{}, { ...DEVELOPMENT, NODE_ENV: "production" }, 503],
    [{}, { ...DEVELOPMENT, DUCTUS_AUTH_PROVIDER: "aai-eduhr" }, 503],
  ] as const)("keeps egress closed for %j in %j", async (account, env, status) => {
    const { check, fetcher } = await open([row()], undefined, env, account);
    expect((await check()).status).toBe(status);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("a catalogue that does not answer", () => {
  it("is 503 unavailable, never a made-up fact", async () => {
    const { check } = await open([row()], () => new Response("{}", { status: 500 }));
    const response = await check();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "unavailable" });
  });

  it("is 503 timeout when the catalogue does not answer in time", async () => {
    const expired = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    try {
      const { check } = await open([row()]);
      const response = await check();
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ code: "timeout" });
    } finally {
      expired.mockRestore();
    }
  });
});
