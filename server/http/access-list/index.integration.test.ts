import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { institutionAccessListExportGet, institutionAccessListGet } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createAccessListRoutesFor, csvCell } from "./index.ts";

// PRISTUP-POPIS-SRV: GET /api/v1/institution/access-list and its CSV extract
// over the real HTTP stack, with the database answer stubbed. Who is an
// administrator and which institution is read are the database's (pgTAP 391-);
// here ZD401 and ZD403 must become 401 and 403, the query must be checked
// before the database is asked, the file must hold exactly the rows of the
// list, and only a success may be recorded. Every name is invented.
const LIST = "/api/v1/institution/access-list";
const EXPORT = `${LIST}/export?format=csv`;
const TOKEN = "A".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const IVA = "00000000-0000-4000-8000-0000000000a1";
const VESNA = "00000000-0000-4000-8000-0000000000a2";
const MARKO = "00000000-0000-4000-8000-0000000000a3";
const NOBODY = "00000000-0000-4000-8000-0000000000a4";

const list = vi.fn();
const record = vi.fn(() => ({ ok: true as const, value: {} as never }));
const withActor: WithActor = (token, run) =>
  run({
    query: (text: string, values?: readonly unknown[]) =>
      text.includes("app.current_actor()")
        ? Promise.resolve({ rows: [{ userId: IVA, institutionId: FAK_A }] })
        : list(token, values),
  } as ActorTransaction);
let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: createAccessListRoutesFor({ withActor }, { record, now: () => Date.UTC(2026, 11, 18) }),
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  list.mockReset();
  record.mockClear();
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const row = (
  personId: string,
  role: string,
  names: [string, string] | null,
  at: string,
  by: [string, [string, string] | null] | null,
) => ({
  personId,
  givenName: names?.[0] ?? null,
  familyName: names?.[1] ?? null,
  role,
  grantedAt: new Date(at),
  grantedBy: by?.[0] ?? null,
  grantedByGivenName: by?.[1]?.[0] ?? null,
  grantedByFamilyName: by?.[1]?.[1] ?? null,
});
// The database's own order is irrelevant: the reader sorts, so they come shuffled.
const ROWS = [
  row(NOBODY, "teacher", null, "2026-12-01T07:00:00.000Z", [IVA, ["Iva", "Admin"]]),
  row(VESNA, "teacher", ["Vesna", "Nastavnić"], "2026-10-05T10:00:00.000Z", [
    IVA,
    ["Iva", "Admin"],
  ]),
  row(IVA, "admin", ["Iva", "Admin"], "2026-09-01T08:00:00.000Z", null),
  row(MARKO, "network_engineer", ["Marko", "Mrežić"], "2026-11-02T09:30:00.000Z", [
    IVA,
    ["Iva", "Admin"],
  ]),
];
const dbError = (code: string) => Object.assign(new Error(code), { code });

it("answers who holds which role, administrators first, and records the read once", async () => {
  list.mockResolvedValue({ rows: ROWS });
  const response = await get(LIST);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as { entries: { personId: string; role: string }[] };
  expect(Value.Check(institutionAccessListGet.responses[0]!.body!, body)).toBe(true);
  expect(body.entries.map((entry) => [entry.role, entry.personId])).toEqual([
    ["admin", IVA],
    ["network_engineer", MARKO],
    ["teacher", VESNA],
    ["teacher", NOBODY],
  ]);
  expect(body.entries[0]).toEqual({
    personId: IVA,
    name: { givenName: "Iva", familyName: "Admin" },
    role: "admin",
    grantedAt: "2026-09-01T08:00:00.000Z",
    grantedBy: null,
  });
  expect(body.entries[3]!).toMatchObject({ name: null, grantedBy: { personId: IVA } });
  // No address, no identifier of the sign-in provider, no time of a login.
  expect(JSON.stringify(body)).not.toMatch(/email|oib|login|lastSeen|aai/iu);
  expect(list).toHaveBeenCalledWith(TOKEN, []);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      actorKind: "account",
      actorId: IVA,
      actorRole: "institution_admin",
      action: "log_read",
      subjectKind: "institution",
      subjectId: FAK_A,
    }),
  );
});

it("sends the file with exactly the rows and the order of the list, and records it once", async () => {
  list.mockResolvedValue({ rows: ROWS });
  const listed = (await (await get(LIST)).json()) as {
    entries: {
      personId: string;
      name: { givenName: string; familyName: string } | null;
      role: string;
      grantedAt: string;
      grantedBy: {
        personId: string;
        name: { givenName: string; familyName: string } | null;
      } | null;
    }[];
  };
  record.mockClear();
  const response = await get(EXPORT);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="popis-pristupa-2026-12-18.csv"',
  );
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  expect(text.startsWith("\uFEFF")).toBe(true);
  const lines = text.slice(1).split("\r\n");
  expect(lines.pop()).toBe("");
  expect(lines[0]).toBe(
    "personId;givenName;familyName;role;grantedAt;grantedById;grantedByGivenName;grantedByFamilyName",
  );
  // The same people, the same roles, the same order as the list.
  expect(lines.slice(1).map((line) => line.split(";").slice(0, 5))).toEqual(
    listed.entries.map((entry) => [
      entry.personId,
      entry.name?.givenName ?? "",
      entry.name?.familyName ?? "",
      entry.role,
      entry.grantedAt,
    ]),
  );
  expect(lines[1]).toBe(`${IVA};Iva;Admin;admin;2026-09-01T08:00:00.000Z;;;`);
  expect(lines[4]).toBe(`${NOBODY};;;teacher;2026-12-01T07:00:00.000Z;${IVA};Iva;Admin`);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ action: "log_read", subjectKind: "institution", subjectId: FAK_A }),
  );
  expect(institutionAccessListExportGet.responses[0]!.contentType).toBe("text/csv");
});

it("guards a cell a spreadsheet would read as a formula, and quotes the separator", () => {
  expect(csvCell("=1+1")).toBe("'=1+1");
  expect(csvCell("+1")).toBe("'+1");
  expect(csvCell("-1")).toBe("'-1");
  expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  expect(csvCell("\tx")).toBe("'\tx");
  expect(csvCell("a;b")).toBe('"a;b"');
  expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  expect(csvCell("Ana")).toBe("Ana");
});

it("guards a name that starts like a formula in the file", async () => {
  list.mockResolvedValue({
    rows: [row(IVA, "admin", ["=cmd|' /C calc'!A0", "Admin"], "2026-09-01T08:00:00.000Z", null)],
  });
  const text = await (await get(EXPORT)).text();
  expect(text).toContain(`${IVA};'=cmd|' /C calc'!A0;Admin;admin;`);
});

it("refuses without a session, across sites and to an account that is no administrator", async () => {
  expect((await get(LIST, {})).status).toBe(401);
  expect((await get(EXPORT, {})).status).toBe(401);
  expect((await get(LIST, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await get(EXPORT, { cookie: COOKIE, "sec-fetch-site": "same-site" })).status).toBe(403);
  expect(list).not.toHaveBeenCalled();
  list.mockRejectedValue(dbError("ZD403"));
  expect((await get(LIST)).status).toBe(403);
  expect((await get(EXPORT)).status).toBe(403);
  list.mockRejectedValue(dbError("ZD401"));
  expect((await get(LIST)).status).toBe(401);
  expect((await get(EXPORT)).status).toBe(401);
  expect(record).not.toHaveBeenCalled();
});

it("refuses a query before the database is asked", async () => {
  expect((await get(`${LIST}?role=teacher`)).status).toBe(422);
  expect((await get(`${LIST}/export`)).status).toBe(422);
  expect((await get(`${LIST}/export?format=xlsx`)).status).toBe(422);
  expect((await get(`${LIST}/export?format=csv&format=csv`)).status).toBe(422);
  expect((await get(`${LIST}/export?format=csv&role=teacher`)).status).toBe(422);
  expect(list).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
});

it("is 503 for a row it cannot vouch for, never a shorter list or file", async () => {
  for (const bad of [
    { ...ROWS[1]!, role: "owner" },
    { ...ROWS[1]!, personId: "not-a-uuid" },
    { ...ROWS[1]!, givenName: null },
    { ...ROWS[2]!, grantedByGivenName: "Iva" },
    { ...ROWS[1]!, grantedAt: "yesterday" },
  ]) {
    list.mockResolvedValue({ rows: [ROWS[2]!, bad] });
    expect((await get(LIST)).status).toBe(503);
    expect((await get(EXPORT)).status).toBe(503);
  }
  list.mockRejectedValue(new Error("connection lost"));
  expect((await get(LIST)).status).toBe(503);
  expect(record).not.toHaveBeenCalled();
});
