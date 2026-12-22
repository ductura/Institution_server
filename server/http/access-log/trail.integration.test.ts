import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { institutionWorkAccessGet } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkAccessTrailRouteFor } from "./trail.ts";

// NF-A-TRAG-PRISTUPA-SRV: GET /api/v1/institution/work-access over the real
// HTTP stack, with the database answer stubbed. Who is an administrator, the
// institution and the 404 of another institution's work or person are the
// database's (pgTAP 345-); here ZD401, ZD403 and ZD404 must become 401, 403
// and 404, the query must be checked before the database is asked, and only a
// success may be recorded. Every name, work and course is invented.
const PATH = "/api/v1/institution/work-access";
const TOKEN = "A".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ADMIN = "00000000-0000-4000-8000-000000000103";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const VESNA = "00000000-0000-4000-8000-000000000101";
const K1 = "00000000-0000-4000-8000-0000000000c1";

const page = vi.fn();
const record = vi.fn(() => ({ ok: true as const, value: {} as never }));
const withActor: WithActor = (token, run) =>
  run({
    query: (text: string, values?: readonly unknown[]) =>
      text.includes("app.current_actor()")
        ? Promise.resolve({ rows: [{ userId: ADMIN, institutionId: FAK_A }] })
        : page(token, values),
  } as ActorTransaction);
let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createWorkAccessTrailRouteFor({ withActor: withRefs(withActor) }, { record })],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  page.mockReset();
  record.mockClear();
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const row = (at: string, id: string, role = "teacher", reader: string | null = VESNA) => ({
  entryId: id,
  openedAt: new Date(at),
  surface: "live_view",
  readerRole: role,
  readerId: reader,
  readerGivenName: reader === null ? null : "Vesna",
  readerFamilyName: reader === null ? null : "Nastavnić",
  documentId: "doc-ana-z1",
  assignmentTitle: "Izmišljeni esej",
  ownerGivenName: "Ana",
  ownerFamilyName: "Studentić",
  courseId: K1,
  courseName: "Izmišljeni kolegij",
  academicYear: "2026/2027",
});
const ID = (n: number) => `00000000-0000-4000-8000-0000000e${String(n).padStart(4, "0")}`;
const dbError = (code: string) => Object.assign(new Error(code), { code });

it("answers a page of who opened which work and when, and records the read once", async () => {
  page.mockResolvedValue({
    rows: [
      row("2026-12-04T07:15:00.000Z", ID(2), "peer_reviewer", null),
      row("2026-12-01T10:05:00.000Z", ID(1)),
    ],
  });
  const response = await get(PATH);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as Record<string, unknown>;
  expect(Value.Check(institutionWorkAccessGet.responses[0]!.body!, body)).toBe(true);
  expect(body).toEqual({
    entries: [
      {
        id: ID(2),
        at: "2026-12-04T07:15:00.000Z",
        readerRole: "peer_reviewer",
        surface: "live_view",
        reader: null,
        work: {
          documentId: "doc-ana-z1",
          assignmentTitle: "Izmišljeni esej",
          owner: { givenName: "Ana", familyName: "Studentić" },
        },
        course: { id: K1, name: "Izmišljeni kolegij", academicYear: "2026/2027" },
      },
      {
        id: ID(1),
        at: "2026-12-01T10:05:00.000Z",
        readerRole: "teacher",
        surface: "live_view",
        reader: { id: VESNA, name: { givenName: "Vesna", familyName: "Nastavnić" } },
        work: {
          documentId: "doc-ana-z1",
          assignmentTitle: "Izmišljeni esej",
          owner: { givenName: "Ana", familyName: "Studentić" },
        },
        course: { id: K1, name: "Izmišljeni kolegij", academicYear: "2026/2027" },
      },
    ],
    page: 1,
    pageSize: 50,
    nextPage: null,
  });
  // No total, no count, no duration anywhere in the answer.
  expect(JSON.stringify(body)).not.toMatch(/total|count|duration|visits/iu);
  expect(page).toHaveBeenCalledWith(TOKEN, [null, null, null, null, 51, 0]);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      actorKind: "account",
      actorId: ADMIN,
      actorRole: "institution_admin",
      action: "log_read",
      subjectKind: "institution",
      subjectId: FAK_A,
    }),
  );
});

it("passes the filters and the page to the database and says whether a next page exists", async () => {
  page.mockResolvedValue({
    rows: Array.from({ length: 51 }, (_, i) => row("2026-12-01T10:05:00.000Z", ID(i))),
  });
  const response = await get(
    `${PATH}?documentId=doc-ana-z1&personId=${VESNA}&since=2026-12-01T00:00:00.000Z&until=2026-12-08T00:00:00.000Z&page=3`,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { entries: unknown[]; page: number; nextPage: number };
  expect(body.entries).toHaveLength(50);
  expect(body.page).toBe(3);
  expect(body.nextPage).toBe(4);
  expect(page).toHaveBeenCalledWith(TOKEN, [
    "doc-ana-z1",
    VESNA,
    "2026-12-01T00:00:00.000Z",
    "2026-12-08T00:00:00.000Z",
    51,
    100,
  ]);
});

it("answers a page after the last as an empty page", async () => {
  page.mockResolvedValue({ rows: [] });
  const response = await get(`${PATH}?page=9`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ entries: [], page: 9, pageSize: 50, nextPage: null });
});

it("is 401 without a session and 403 cross-site, before the database", async () => {
  expect((await get(PATH, {})).status).toBe(401);
  expect((await get(PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(page).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD404", 404, "not_found"],
  ["XX000", 503, "unavailable"],
])("turns %s of the database into %i and records nothing", async (code, status, error) => {
  page.mockRejectedValue(dbError(code));
  const response = await get(`${PATH}?documentId=doc-druge-ustanove`);
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
  expect(record).not.toHaveBeenCalled();
});

it.each([
  ["an unknown parameter", "?sort=reader"],
  ["a repeated parameter", "?page=1&page=2"],
  ["page 0", "?page=0"],
  ["a page past the bound", "?page=100000"],
  ["an uppercase person id", "?personId=00000000-0000-4000-8000-0000000000AB"],
  ["a person id that is not one", "?personId=vesna"],
  ["an empty work id", "?documentId="],
  ["a day that does not exist", "?since=2026-02-30T00:00:00.000Z"],
  ["an instant without milliseconds", "?since=2026-12-01T00:00:00Z"],
  ["since not before until", "?since=2026-12-08T00:00:00.000Z&until=2026-12-01T00:00:00.000Z"],
  ["since equal to until", "?since=2026-12-08T00:00:00.000Z&until=2026-12-08T00:00:00.000Z"],
])("is 422 for %s and never asks the database", async (_, search) => {
  const response = await get(`${PATH}${search}`);
  expect(response.status).toBe(422);
  expect(page).not.toHaveBeenCalled();
});

it.each([
  ["an unknown role", { readerRole: "dean" }, 200],
  ["a named peer reviewer", { readerRole: "peer_reviewer" }, 503],
  ["half a name", { readerFamilyName: null }, 503],
  ["an opening not on a whole minute", { openedAt: new Date("2026-12-01T10:05:30.000Z") }, 503],
  ["a broken course year", { academicYear: "2026" }, 503],
])("a row with %s is %i, never a shorter page", async (_, change, status) => {
  page.mockResolvedValue({
    rows: [
      row("2026-12-01T10:10:00.000Z", ID(2)),
      { ...row("2026-12-01T10:05:00.000Z", ID(1)), ...change },
    ],
  });
  const response = await get(PATH);
  expect(response.status).toBe(status);
  if (status === 200) {
    const body = (await response.json()) as { entries: { readerRole: string; reader: unknown }[] };
    // A reader in a role this server does not know is not identified.
    expect(body.entries[1]).toMatchObject({ readerRole: "unknown", reader: null });
  } else {
    expect(record).not.toHaveBeenCalled();
  }
});
