import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import {
  CROSSREF_GATE,
  createDatabases,
  createLayers,
  startServer,
  type Running,
} from "../index.ts";

import { createWorkSourceExistenceRouteFor, referenceOfSource } from "./existence.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const SOURCE = "00000000-0000-4000-8000-00000000c0b1";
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
  doi: null,
  isbn: null,
  undated: false,
  requirement: null,
  createdAt: INSTANT,
  updatedAt: INSTANT,
  ...extra,
});
const hit = (title: string, year = 2019) => ({
  title: [title],
  type: "book",
  author: [{ family: "Izmišljeni", given: "Autor" }],
  issued: { "date-parts": [[year]] },
});
const FOUND = { message: { items: [hit("Izmišljena knjiga o kućnom kompostiranju")] } };
const NOTHING = { message: { items: [] } };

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
  answer: (url: string) => Response | Promise<Response> = () => Response.json(FOUND),
  env: NodeJS.ProcessEnv = DEVELOPMENT,
  account: { slug?: string; role?: string } = {},
) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => answer(String(input)));
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string) {
        const rows = sql.includes("institution.work_source_entries(")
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
    routes: [createWorkSourceExistenceRouteFor({ withActor }, env, fetcher)],
  });
  const ask = (id = SOURCE, headers: Record<string, string> = {}) =>
    fetch(
      `http://127.0.0.1:${running?.port}/api/v1/student/assignments/${ASSIGNMENT}/sources/${id}/existence`,
      {
        method: "POST",
        headers: { origin: ORIGIN, cookie: `__Host-ductus_session=${TOKEN}`, ...headers },
      },
    );
  return { ask, fetcher };
}

describe("POST .../sources/{sourceId}/existence", () => {
  it("answers found, and sends the catalogue only the title, family names and year", async () => {
    const { ask, fetcher } = await open([row()]);
    const response = await ask();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      sourceId: SOURCE,
      outcome: "found",
      matchedTitle: "Izmišljena knjiga o kućnom kompostiranju",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    const sent = new URL(String(url));
    expect(sent.origin + sent.pathname).toBe("https://api.crossref.org/works");
    expect(sent.searchParams.get("query.bibliographic")).toBe(
      "Izmišljena knjiga o kućnom kompostiranju Izmišljeni 2019",
    );
    // Not the given name, the publisher, the place, the student or the work.
    const everything = `${String(url)} ${JSON.stringify(init)}`;
    for (const absent of ["Autor", "naklada", "grad", TOKEN, ASSIGNMENT, SOURCE]) {
      expect(decodeURIComponent(everything.replace(/\+/gu, " "))).not.toContain(absent);
    }
    expect(init?.body).toBeUndefined();
  });

  it("answers probable for a close title, with no score on the wire", async () => {
    const close = { message: { items: [hit("Knjiga o kompostiranju", 2020)] } };
    const { ask } = await open([row()], () => Response.json(close));
    const body = (await (await ask()).json()) as Record<string, unknown>;
    expect(body).toEqual({
      sourceId: SOURCE,
      outcome: "probable",
      matchedTitle: "Knjiga o kompostiranju",
    });
    expect(body).not.toHaveProperty("score");
  });

  it("answers not_found for a miss, never a word about fabrication, and no matched title", async () => {
    const { ask } = await open([row()], () =>
      Response.json({ message: { items: [hit("Posve drugo")] } }),
    );
    await expect((await ask()).json()).resolves.toEqual({ sourceId: SOURCE, outcome: "not_found" });
  });

  it("answers not_indexed for a domestic source the catalogue does not hold", async () => {
    const domestic = row({
      record: { ...RECORD, title: "Izmišljeni diplomski rad o kompostu", place: "Zagreb" },
    });
    const { ask } = await open([domestic], () => Response.json(NOTHING));
    await expect((await ask()).json()).resolves.toEqual({
      sourceId: SOURCE,
      outcome: "not_indexed",
    });
  });

  it("answers has_identifier for a source with a DOI or ISBN, without a call", async () => {
    const doi = await open([row({ doi: "10.99999/izmisljeno" })]);
    await expect((await doi.ask()).json()).resolves.toEqual({
      sourceId: SOURCE,
      outcome: "has_identifier",
    });
    expect(doi.fetcher).not.toHaveBeenCalled();
    await running?.close();
    const isbn = await open([row({ isbn: "9780000000422" })]);
    await expect((await isbn.ask()).json()).resolves.toMatchObject({ outcome: "has_identifier" });
    expect(isbn.fetcher).not.toHaveBeenCalled();
  });

  it.each(["legislation", "caseLaw", "archival", "interview"])(
    "answers unchecked for a source of type %s, and sends nothing of it",
    async (type) => {
      const record = { id: SOURCE, type, title: "Naslov dovoljno dug za pretragu kataloga" };
      const { ask, fetcher } = await open([row({ record })]);
      await expect((await ask()).json()).resolves.toEqual({
        sourceId: SOURCE,
        outcome: "unchecked",
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("answers unchecked for a title too short to search, without a call", async () => {
    const { ask, fetcher } = await open([row({ record: { ...RECORD, title: "A b" } })]);
    await expect((await ask()).json()).resolves.toEqual({ sourceId: SOURCE, outcome: "unchecked" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is 404 for an unknown source or malformed id, without calling the catalogue", async () => {
    const { ask, fetcher } = await open([row()]);
    expect((await ask("00000000-0000-4000-8000-00000000c0ff")).status).toBe(404);
    expect((await ask("nije-id")).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is 404 for a work that is not the caller's (the list refuses), without a call", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const withActor: WithActor = async (_token, run) =>
      run({ query: async () => ({ rows: [], rowCount: 0 }) } as never);
    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [createWorkSourceExistenceRouteFor({ withActor }, DEVELOPMENT, fetcher)],
    });
    const response = await fetch(
      `http://127.0.0.1:${running.port}/api/v1/student/assignments/${ASSIGNMENT}/sources/${SOURCE}/existence`,
      { method: "POST", headers: { origin: ORIGIN, cookie: `__Host-ductus_session=${TOKEN}` } },
    );
    expect(response.status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a missing cookie and a foreign origin", async () => {
    const { ask, fetcher } = await open([row()]);
    expect((await ask(SOURCE, { cookie: "" })).status).toBe(401);
    expect((await ask(SOURCE, { origin: "https://vanjski.example.invalid" })).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("answers a repeat within a second with 429 and Retry-After", async () => {
    const { ask } = await open([row()]);
    expect((await ask()).status).toBe(200);
    const limited = await ask();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("1");
  });

  it.each([
    [{ role: "teacher" }, DEVELOPMENT, 403],
    [{ slug: "izmisljeni-fakultet" }, DEVELOPMENT, 403],
    [{}, { ...DEVELOPMENT, NODE_ENV: "production" }, 503],
    [{}, { ...DEVELOPMENT, DUCTUS_AUTH_PROVIDER: "aai-eduhr" }, 503],
    [{}, { ...DEVELOPMENT, ["SOURCE_LOOKUP_CONTACT"]: "nije-adresa" }, 503],
  ] as const)("keeps egress closed for %j in %j", async (account, env, status) => {
    const { ask, fetcher } = await open([row()], undefined, env, account);
    expect((await ask()).status).toBe(status);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is 503 unavailable when the catalogue fails, never a made-up outcome", async () => {
    const { ask } = await open([row()], () => new Response("{}", { status: 500 }));
    const response = await ask();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "unavailable" });
  });

  it("is 503 timeout when the catalogue does not answer in time", async () => {
    const expired = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    try {
      const { ask } = await open([row()]);
      const response = await ask();
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ code: "timeout" });
    } finally {
      expired.mockRestore();
    }
  });
});

describe("referenceOfSource", () => {
  it("takes family and organization names, and the year only when there is one", () => {
    const reference = referenceOfSource({
      record: {
        id: SOURCE,
        type: "article",
        authors: [
          { kind: "person", family: "Izmišljena", given: "Ana" },
          { kind: "organization", name: "Izmišljeni zavod" },
        ],
        title: "Izmišljeni članak",
        journal: "Izmišljeni zbornik",
      },
    } as never);
    expect(reference).toEqual({
      title: "Izmišljeni članak",
      authors: ["Izmišljena", "Izmišljeni zavod"],
      publisher: "Izmišljeni zbornik",
    });
  });
});
