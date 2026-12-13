// NF-A-UVOZ-NASTAVNIKA-SRV: the three teacher import routes on a real server with the real
// pipeline, over a fake TeacherImports port. The file is read by the route; only the rows the
// file does not rule out reach the port. Every 200 body is checked against the contract.
// All values are invented.
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";

import { ROUTES } from "../contracts/index.ts";
import type {
  TeacherImportConfirmOutcome,
  TeacherImportPreviewOutcome,
  TeacherImportReadOutcome,
  TeacherImportRow,
} from "../database/index.ts";
import { ROSTER_IMPORT_MAX_ROWS } from "../institution/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import {
  createTeacherImportRoutes,
  parseTeacherImportBody,
  teacherConfirmAnswer,
  teacherPreviewAnswer,
} from "./teacher-imports.ts";
import { type Running, startServer } from "./start.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = "__Host-ductus_session=izmisljeni-token-admina-0000000000000000001";
const IMPORT = "6e2d3c4b-5a6f-4b7c-8d9e-0f1a2b3c4d51";
const PERSON = "7f3e4d5c-6b7a-4c8d-9e0f-1a2b3c4d5e62";
const BASE = "/api/v1/institution/admin/teacher-imports";
const bodyOf = (id: string) => ROUTES.find((route) => route.id === id)!.responses[0]!.body;
const PREVIEW_SCHEMA = bodyOf("institution.teacher-imports.post");
const CONFIRM_SCHEMA = bodyOf("institution.teacher-import-confirm.post");
const READ_SCHEMA = bodyOf("institution.teacher-import.get");

const CSV = [
  "identifikator;ime;prezime;katedra",
  "nova.nastavnica@fakultet.invalid;Nova;Nastavnica;A",
  "vec.uvezen@fakultet.invalid;Već;Uvezen;A",
  "drugo.ime@fakultet.invalid;Krivo;Ime;B",
  "bez-domene;Netko;Bezdomeni;B",
  "NOVA.nastavnica@fakultet.invalid;Nova;Nastavnica;A",
  "bez.imena@fakultet.invalid;;Prezime;B",
  "",
].join("\r\n");

let server: Running | undefined;
const previews: [string, readonly TeacherImportRow[]][] = [];
const confirms: [string, string][] = [];
const reads: [string, string][] = [];
const activity: string[] = [];
let previewAnswer: (rows: readonly TeacherImportRow[]) => TeacherImportPreviewOutcome | never;
let confirmAnswer: () => TeacherImportConfirmOutcome;
let readAnswer: () => TeacherImportReadOutcome;

async function start() {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createTeacherImportRoutes({
      imports: {
        preview: async (token, rows) => {
          previews.push([token, rows]);
          return previewAnswer(rows);
        },
        confirm: async (token, importId) => {
          confirms.push([token, importId]);
          return confirmAnswer();
        },
        read: async (token, importId) => {
          reads.push([token, importId]);
          return readAnswer();
        },
      },
      recordActivity: async (token) => {
        activity.push(token);
      },
      timeoutMs: 300,
    }),
  });
}
afterEach(async () => {
  previews.length = 0;
  confirms.length = 0;
  reads.length = 0;
  activity.length = 0;
  await server?.close();
  server = undefined;
});

const writeHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  cookie: COOKIE,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
  ...extra,
});
async function post(path: string, body: unknown, headers = writeHeaders()) {
  const got = await fetch(`http://127.0.0.1:${server!.port}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: got.status, body: (await got.json()) as Record<string, unknown> };
}
async function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  const got = await fetch(`http://127.0.0.1:${server!.port}${path}`, { headers });
  return { status: got.status, body: (await got.json()) as Record<string, unknown> };
}
const refusal = (status: string) => ({ status, reason: "database_error" }) as never;
const previewed = (statuses: readonly string[]): TeacherImportPreviewOutcome => ({
  status: "previewed",
  importId: IMPORT,
  expiresAt: "2026-12-13T10:30:00.000Z",
  statuses: statuses as never,
});
const RECORD: TeacherImportReadOutcome = {
  status: "read",
  importId: IMPORT,
  createdAt: "2026-12-13T10:00:00.000Z",
  rowCount: 3,
  confirmedAt: "2026-12-13T10:05:00.000Z",
  imported: 2,
  alreadyImported: 1,
  candidates: [
    {
      identifier: "ana.izmisljena@fakultet.invalid",
      givenName: "Ana",
      familyName: "Izmišljena",
      personId: null,
    },
    {
      identifier: "marko.izmisljeni@fakultet.invalid",
      givenName: "Marko",
      familyName: "Izmišljeni",
      personId: PERSON,
    },
  ],
};

describe("POST /api/v1/institution/admin/teacher-imports", () => {
  it("sends the database only the rows the file does not rule out and answers every row", async () => {
    previewAnswer = (rows) =>
      previewed(rows.map((_, at) => ["new", "already_imported", "name_mismatch"][at]!));
    await start();
    const got = await post(BASE, { csv: CSV });
    expect(got.status).toBe(200);
    expect(Value.Check(PREVIEW_SCHEMA as never, got.body)).toBe(true);
    // Duplicate, invalid identifier and missing name never reach the database.
    expect(previews).toEqual([
      [
        expect.any(String),
        [
          expect.objectContaining({ identifier: "nova.nastavnica@fakultet.invalid" }),
          expect.objectContaining({ identifier: "vec.uvezen@fakultet.invalid" }),
          expect.objectContaining({ identifier: "drugo.ime@fakultet.invalid" }),
        ],
      ],
    ]);
    expect(got.body).toMatchObject({
      importId: IMPORT,
      expiresAt: "2026-12-13T10:30:00.000Z",
      counts: { new: 1, alreadyImported: 1, unsuitable: 4 },
    });
    const rows = got.body.rows as { line: number; status: string; reason: string | null }[];
    expect(rows.map((row) => [row.line, row.status, row.reason])).toEqual([
      [2, "new", null],
      [3, "already_imported", null],
      [4, "unsuitable", "name_mismatch"],
      [5, "unsuitable", "invalid_identifier"],
      [6, "unsuitable", "duplicate"],
      [7, "unsuitable", "missing_name"],
    ]);
    expect(activity).toEqual([expect.any(String)]);
  });

  it("answers a file with a header only: nobody, and 200", async () => {
    previewAnswer = (rows) => previewed(rows.map(() => "new"));
    await start();
    const got = await post(BASE, { csv: "Prezime,Ime,Identifikator\n" });
    expect(got.status).toBe(200);
    expect(Value.Check(PREVIEW_SCHEMA as never, got.body)).toBe(true);
    expect(got.body).toMatchObject({
      counts: { new: 0, alreadyImported: 0, unsuitable: 0 },
      rows: [],
    });
  });

  it.each([
    ["forbidden", 403],
    ["unauthenticated", 401],
    ["invalid", 422],
    ["unavailable", 503],
  ])("answers the port's %s as %i", async (status, code) => {
    previewAnswer = () => refusal(status);
    await start();
    const got = await post(BASE, { csv: CSV });
    expect(got.status).toBe(code);
    expect(activity).toEqual([]);
  });

  it("is 503 when the port throws", async () => {
    previewAnswer = () => {
      throw new Error("boom");
    };
    await start();
    expect((await post(BASE, { csv: CSV })).status).toBe(503);
  });

  it("is 401 without a cookie and 403 from another site, before the port", async () => {
    await start();
    const noCookie = Object.fromEntries(
      Object.entries(writeHeaders()).filter(([name]) => name !== "cookie"),
    );
    expect((await post(BASE, { csv: CSV }, noCookie)).status).toBe(401);
    const cross = writeHeaders({ "sec-fetch-site": "cross-site" });
    expect((await post(BASE, { csv: CSV }, cross)).status).toBe(403);
    expect(previews).toEqual([]);
  });

  it("is 415 for another content type", async () => {
    await start();
    const got = await post(BASE, { csv: CSV }, writeHeaders({ "content-type": "text/plain" }));
    expect(got.status).toBe(415);
    expect(previews).toEqual([]);
  });

  it.each([
    ["an extra key", { csv: "x", extra: 1 }],
    ["no csv", {}],
    ["a csv that is no string", { csv: 1 }],
    ["a source as the roster import has", { source: "merlin", csv: "x" }],
    ["an array", []],
    ["null", null],
  ])("is 422 for %s, before the port", async (_, body) => {
    await start();
    expect((await post(BASE, body)).status).toBe(422);
    expect(previews).toEqual([]);
  });

  const tooMany = `identifikator;ime;prezime\n${Array.from(
    { length: ROSTER_IMPORT_MAX_ROWS + 1 },
    (_, at) => `s${at}@f.invalid;A;B`,
  ).join("\n")}`;
  it.each([
    ["roster_columns_missing", "ime;prezime\r\nAna;Izmišljena\r\n"],
    ["roster_too_many_rows", tooMany],
    [
      "roster_malformed",
      'identifikator;ime;prezime\r\n"ana.izmisljena@fakultet.invalid;Ana;Izmišljena\r\n',
    ],
  ])("is 422 %s for the file, before the port", async (code, csv) => {
    await start();
    const got = await post(BASE, { csv });
    expect([got.status, got.body.code]).toEqual([422, code]);
    expect(previews).toEqual([]);
  });
});

describe("POST /api/v1/institution/admin/teacher-imports/{importId}/confirm", () => {
  const confirmed: TeacherImportConfirmOutcome = {
    status: "confirmed",
    imported: 2,
    alreadyImported: 1,
    alreadyConfirmed: false,
  };

  it("passes the import id in lower case, answers the counts and takes only {}", async () => {
    confirmAnswer = () => confirmed;
    await start();
    const got = await post(`${BASE}/${IMPORT.toUpperCase()}/confirm`, {});
    expect([got.status, got.body]).toEqual([
      200,
      { imported: 2, alreadyImported: 1, alreadyConfirmed: false },
    ]);
    expect(Value.Check(CONFIRM_SCHEMA as never, got.body)).toBe(true);
    expect(confirms).toEqual([[expect.any(String), IMPORT]]);
    expect(activity).toEqual([expect.any(String)]);
    for (const body of [{ x: 1 }, [], null]) {
      expect((await post(`${BASE}/${IMPORT}/confirm`, body)).status).toBe(422);
    }
    expect(confirms).toHaveLength(1);
  });

  it.each([
    ["forbidden", 403],
    ["unauthenticated", 401],
    ["not_found", 404],
    ["expired", 410],
    ["unavailable", 503],
  ])("answers the port's %s as %i", async (status, code) => {
    confirmAnswer = () => refusal(status);
    await start();
    const got = await post(`${BASE}/${IMPORT}/confirm`, {});
    expect(got.status).toBe(code);
    expect(activity).toEqual([]);
  });

  it("is 422 for a malformed id and 503 when the port throws", async () => {
    confirmAnswer = () => {
      throw new Error("boom");
    };
    await start();
    expect((await post(`${BASE}/nije-uuid/confirm`, {})).status).toBe(422);
    expect(confirms).toEqual([]);
    expect((await post(`${BASE}/${IMPORT}/confirm`, {})).status).toBe(503);
  });

  it("is 401 without a cookie and 415 for another content type", async () => {
    await start();
    const noCookie = Object.fromEntries(
      Object.entries(writeHeaders()).filter(([name]) => name !== "cookie"),
    );
    expect((await post(`${BASE}/${IMPORT}/confirm`, {}, noCookie)).status).toBe(401);
    const text = writeHeaders({ "content-type": "text/plain" });
    expect((await post(`${BASE}/${IMPORT}/confirm`, {}, text)).status).toBe(415);
    expect(confirms).toEqual([]);
  });
});

describe("GET /api/v1/institution/admin/teacher-imports/{importId}", () => {
  it("answers the record with its candidates, the id in lower case", async () => {
    readAnswer = () => RECORD;
    await start();
    const got = await get(`${BASE}/${IMPORT.toUpperCase()}`);
    expect(got.status).toBe(200);
    expect(Value.Check(READ_SCHEMA as never, got.body)).toBe(true);
    expect(got.body).toMatchObject({
      importId: IMPORT,
      rowCount: 3,
      imported: 2,
      alreadyImported: 1,
      candidates: [{ personId: null }, { personId: PERSON }],
    });
    expect(Object.keys(got.body)).not.toContain("status");
    expect(reads).toEqual([[expect.any(String), IMPORT]]);
  });

  it("answers an import not yet confirmed with nulls", async () => {
    readAnswer = () => ({
      ...RECORD,
      confirmedAt: null,
      imported: null,
      alreadyImported: null,
      candidates: [],
    });
    await start();
    const got = await get(`${BASE}/${IMPORT}`);
    expect(got.status).toBe(200);
    expect(Value.Check(READ_SCHEMA as never, got.body)).toBe(true);
    expect(got.body).toMatchObject({ confirmedAt: null, imported: null, candidates: [] });
  });

  it.each([
    ["forbidden", 403],
    ["unauthenticated", 401],
    ["not_found", 404],
    ["unavailable", 503],
  ])("answers the port's %s as %i", async (status, code) => {
    readAnswer = () => refusal(status);
    await start();
    expect((await get(`${BASE}/${IMPORT}`)).status).toBe(code);
  });

  it("is 503 when the port throws", async () => {
    readAnswer = () => {
      throw new Error("boom");
    };
    await start();
    expect((await get(`${BASE}/${IMPORT}`)).status).toBe(503);
  });

  it("is 401 without a cookie, 403 from another site, 422 for a bad id or any query, before the port", async () => {
    readAnswer = () => RECORD;
    await start();
    expect((await get(`${BASE}/${IMPORT}`, {})).status).toBe(401);
    const cross = { cookie: COOKIE, "sec-fetch-site": "cross-site" };
    expect((await get(`${BASE}/${IMPORT}`, cross)).status).toBe(403);
    expect((await get(`${BASE}/nije-uuid`)).status).toBe(422);
    expect((await get(`${BASE}/${IMPORT}?x=1`)).status).toBe(422);
    expect(reads).toEqual([]);
  });
});

describe("parseTeacherImportBody", () => {
  it("takes exactly {csv}", () => {
    expect(parseTeacherImportBody({ csv: "a" })).toEqual({ csv: "a" });
    for (const value of [null, [], "x", {}, { csv: 1 }, { csv: "a", source: "isvu" }]) {
      expect(parseTeacherImportBody(value)).toBeNull();
    }
  });
});

describe("the answers", () => {
  it("never count a row the database did not answer as new", () => {
    const row = {
      line: 2,
      identifier: "a@f.invalid",
      givenName: "A",
      familyName: "B",
      problem: null,
    };
    const answer = teacherPreviewAnswer([row as never], previewed([]) as never);
    expect(answer.counts).toEqual({ new: 0, alreadyImported: 0, unsuitable: 1 });
    expect(answer.rows[0]).toMatchObject({ status: "unsuitable", reason: "name_mismatch" });
  });

  it("answers the counts of a confirmation without its status", () => {
    expect(
      teacherConfirmAnswer({
        status: "confirmed",
        imported: 1,
        alreadyImported: 2,
        alreadyConfirmed: true,
      }),
    ).toEqual({ imported: 1, alreadyImported: 2, alreadyConfirmed: true });
  });
});
