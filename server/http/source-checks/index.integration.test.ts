// The recorded source checks (R-8) on a real server with the real pipeline, over a
// fake transaction and fake catalogues: what leaves the server, what is recorded,
// and that a refused call asks and records nothing. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  CROSSREF_GATE,
  OPENALEX_GATE,
  type Running,
  startServer,
} from "../index.ts";

import { createSourceCheckRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const WORK = "izmisljeni-rad-0001";
const SOURCE = "00000000-0000-4000-8000-00000000c0b1";
const AT = new Date("2026-11-20T10:15:00.000Z");
const TITLE = "Izmišljena knjiga o kućnom kompostiranju";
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
  title: TITLE,
  place: "Lipovac",
  publisher: "Naklada Lipa",
};
const FOUND = {
  message: {
    items: [
      {
        ["DOI"]: "10.5555/izmisljeno",
        title: [TITLE],
        type: "book",
        author: [{ family: "Izmišljeni", given: "Autor" }],
        issued: { "date-parts": [[2019]] },
      },
    ],
  },
};

let running: Running | undefined;
beforeEach(() => {
  CROSSREF_GATE.at = 0;
  OPENALEX_GATE.at = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Scene = {
  readonly subject?: object | null;
  readonly recorded?: { code: string };
  readonly listed?: readonly object[] | { code: string };
  readonly answer?: () => Response | Promise<Response>;
  readonly env?: NodeJS.ProcessEnv;
  readonly account?: { slug?: string; role?: string };
};

async function open(scene: Scene = {}) {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => (scene.answer ?? (() => Response.json(FOUND)))());
  const recorded: unknown[][] = [];
  const answerTo = (sql: string, values: readonly unknown[]): readonly object[] => {
    if (sql.includes("resolve_work_ref")) return [{ id: "pravi-rad", ["shown_id"]: values[0] }];
    if (sql.includes("source_check_subject")) {
      if (scene.subject === null) throw { code: "ZD403" };
      return [{ record: RECORD, doi: null, ...scene.subject }];
    }
    if (sql.includes("record_source_check")) {
      if (scene.recorded !== undefined) throw scene.recorded;
      recorded.push([...values]);
      return [{ ["checked_at"]: AT }];
    }
    if (sql.includes("work_source_checks")) {
      const { listed = [] } = scene;
      if ("code" in listed) throw listed;
      return listed;
    }
    return [
      {
        ["institution_slug"]: scene.account?.slug ?? "demo-fakultet",
        institutionDisplayName: null,
        homeOrg: null,
        displayName: null,
        roles: [scene.account?.role ?? "student"],
        userId: "00000000-0000-0000-0000-000000000001",
        institutionId: "00000000-0000-0000-0000-000000000002",
      },
    ];
  };
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string, values: readonly unknown[] = []) {
        const rows = answerTo(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createSourceCheckRoutesFor({ withActor }, scene.env ?? DEVELOPMENT, fetcher),
  });
  const at = `http://127.0.0.1:${running.port}/api/v1/works`;
  const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
  return {
    fetcher,
    recorded,
    check: (source = SOURCE, work = WORK, headers: Record<string, string> = cookie) =>
      fetch(`${at}/${work}/sources/${source}/checks`, {
        method: "POST",
        headers: { origin: ORIGIN, ...headers },
      }),
    list: (work = WORK, headers: Record<string, string> = cookie) =>
      fetch(`${at}/${work}/source-checks`, { headers }),
  };
}

describe("work.source-checks.post", () => {
  it("records what the catalogue answered, and sends it nothing of the work", async () => {
    const { check, fetcher, recorded } = await open();
    const response = await check();
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      sourceId: SOURCE,
      checkedAt: AT.toISOString(),
      outcome: "found",
      retraction: null,
    });
    expect(recorded).toEqual([["pravi-rad", SOURCE, "found", null]]);
    expect(fetcher).toHaveBeenCalled();
    const sent = decodeURIComponent(JSON.stringify(fetcher.mock.calls).replace(/\+/gu, " "));
    for (const absent of [TOKEN, WORK, "pravi-rad", SOURCE, "Lipovac", "Naklada Lipa"]) {
      expect(sent).not.toContain(absent);
    }
  });

  it("records not_found when the catalogues know nothing like it", async () => {
    const nothing = { message: { items: [] }, results: [], meta: { count: 0 } };
    const { check, recorded } = await open({ answer: () => Response.json(nothing) });
    const body = (await (await check()).json()) as { outcome: string };
    expect(["not_found", "not_indexed"]).toContain(body.outcome);
    expect(recorded).toEqual([["pravi-rad", SOURCE, body.outcome, null]]);
  });

  it("records unavailable when the catalogue does not answer", async () => {
    const { check, recorded } = await open({
      answer: () => new Response("", { status: 500 }),
    });
    const response = await check();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ outcome: "unavailable", retraction: null });
    expect(recorded).toEqual([["pravi-rad", SOURCE, "unavailable", null]]);
  });

  it("answers 429 with Retry-After and records nothing when the call is too soon", async () => {
    const { check, fetcher, recorded } = await open();
    CROSSREF_GATE.at = Date.now() + 60_000;
    const response = await check();
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(fetcher).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it.each<[string, number, Scene, string?, string?, Record<string, string>?]>([
    ["no session", 401, {}, SOURCE, WORK, {}],
    ["a malformed source", 404, {}, "nije-uuid"],
    ["a malformed work", 404, {}, SOURCE, "%20rad"],
    ["a source that is not the caller's", 404, { subject: null }],
    ["a web source without a DOI", 422, { subject: { record: { ...RECORD, type: "web" } } }],
    ["another institution", 403, { account: { slug: "drugi-fakultet" } }],
    ["an account that is no student", 403, { account: { role: "teacher" } }],
    ["production", 503, { env: { ...DEVELOPMENT, NODE_ENV: "production" } }],
    ["no contact", 503, { env: { ...DEVELOPMENT, ["SOURCE_LOOKUP_CONTACT"]: "nije-adresa" } }],
  ])("%s answers %i and asks and records nothing", async (_name, status, scene, ...call) => {
    const { check, fetcher, recorded } = await open(scene);
    expect((await check(...call)).status).toBe(status);
    expect(fetcher).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it.each([
    ["ZD403", 404],
    ["ZD422", 422],
    ["ZD401", 401],
    ["08006", 503],
  ])("answers a write refused with %s as %i", async (code, status) => {
    const { check } = await open({ recorded: { code } });
    expect((await check()).status).toBe(status);
  });
});

describe("work.source-checks.get", () => {
  type Vector = {
    name: string;
    request: { params: { documentId: string }; headers?: Record<string, string> };
    response: { status: number; body: { checks?: Record<string, unknown>[] } };
  };
  const { vectors } = JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.source-checks.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] };
  const FAILURE: Record<number, string> = { 401: "ZD401", 404: "ZD403", 503: "08006" };
  const stored = (check: Record<string, unknown>) =>
    Object.fromEntries([
      ["source_id", check.sourceId],
      ["checked_at", new Date(String(check.checkedAt))],
      ["outcome", check.outcome],
      ["retraction", check.retraction],
    ]);

  // The second factor is refused by the gate before the route (its own tests).
  it.each(vectors.filter((v) => v.response.status !== 403).map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, { request, response }) => {
      const code = FAILURE[response.status];
      const { list } = await open({
        listed: code === undefined ? (response.body.checks ?? []).map(stored) : { code },
      });
      const got = await list(request.params.documentId, request.headers ?? {});
      expect(got.status).toBe(response.status);
      expect(await got.json()).toEqual(
        code === undefined
          ? response.body
          : { ...response.body, requestId: got.headers.get("x-request-id") },
      );
    },
  );

  it("refuses a malformed work, and does not send an answer outside the contract", async () => {
    const check = { sourceId: "nije-uuid", checkedAt: AT, outcome: "weak", retraction: null };
    const { list } = await open({ listed: [stored(check)] });
    expect((await list("%20rad")).status).toBe(404);
    expect((await list()).status).toBe(503);
  });
});
