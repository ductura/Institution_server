import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  ADMIN_ACTION_KINDS,
  ADMIN_ACTION_KINDS_SECOND,
  adminActionsGet,
  adminActionsPageGet,
  adminActionsSecondPageGet,
} from "../../contracts/index.ts";
import {
  ADMIN_ACTION_LOG_KINDS_SECOND,
  type ActorTransaction,
  type WithActor,
} from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  createAdminActionLogPageRouteFor,
  createAdminActionLogRouteFor,
  createAdminActionLogSecondPageRouteFor,
} from "./index.ts";

// NF-A-DNEVNIK-IMENA-SRV: GET /api/v1/institution/admin-actions/page and the
// actorName of GET /api/v1/institution/admin-actions over the real HTTP
// stack, with the database answer stubbed. Who is an administrator is the
// database's (pgTAP 233-, 328-); here ZD401 and ZD403 must become 401 and 403.
// Every name is invented.
const PAGE_PATH = "/api/v1/institution/admin-actions/page";
const LIST_PATH = "/api/v1/institution/admin-actions";
const SECOND_PATH = "/api/v1/institution/admin-actions-v2/page";
const TOKEN = "A".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const query = vi.fn();
const withActor: WithActor = (token, run) =>
  run({ query: query.bind(null, token) } as ActorTransaction);
let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createAdminActionLogRouteFor({ withActor }),
      createAdminActionLogPageRouteFor({ withActor }),
      createAdminActionLogSecondPageRouteFor({ withActor }),
    ],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  query.mockReset();
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const row = (
  at: string,
  actorRole: string,
  action: string,
  actorName: string | null,
  total = 2,
) => ({
  at: new Date(at),
  actorRole,
  action,
  subjectRole: action.startsWith("role_") ? "teacher" : null,
  outcome: "completed",
  actorName,
  total: String(total),
});
const ROWS = [
  row("2026-11-22T10:30:00.000Z", "institution_admin", "role_confirmed", "Iva Izmišljena"),
  row("2026-11-21T15:00:00.000Z", "operator", "hold_released", null),
];
const dbError = (code: string) => Object.assign(new Error(code), { code });

it("answers the first page with who acted, and asks the database for exactly that page", async () => {
  query.mockResolvedValue({ rows: ROWS });
  const response = await get(PAGE_PATH);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as Record<string, unknown>;
  expect(Value.Check(adminActionsPageGet.responses[0]!.body!, body)).toBe(true);
  expect(body).toEqual({
    entries: [
      {
        at: "2026-11-22T10:30:00.000Z",
        actorRole: "institution_admin",
        action: "role_confirmed",
        subjectRole: "teacher",
        outcome: "completed",
        actorName: "Iva Izmišljena",
      },
      {
        at: "2026-11-21T15:00:00.000Z",
        actorRole: "operator",
        action: "hold_released",
        subjectRole: null,
        outcome: "completed",
        actorName: null,
      },
    ],
    page: 1,
    pageSize: 50,
    total: 2,
  });
  expect(query).toHaveBeenCalledTimes(1);
  const [token, sql, params] = query.mock.calls[0]!;
  expect(token).toBe(TOKEN);
  expect(sql).toMatch(/FROM app\.admin_action_log\(\)/u);
  // No kind the published contract lacks reaches the page (SRV-ADMIN-2B, OP-PRAVA-ALATI,
  // NF-A-MENTOR-PRIJENOS-SRV, NF-A-UVOZ-NASTAVNIKA-SRV, NF-A-OBAVIJEST-SRV, PRISTUP-ODLAZAK-SRV).
  expect(sql).toMatch(
    /action NOT IN \('roster_import_confirmed', 'tool_repair_completed', 'mentorship_transferred', 'teacher_import_confirmed', 'institution_announcement_sent', 'person_offboarded', 'role_expiry_set', 'role_expiry_cleared', 'thesis_stage_changed', 'thesis_form_changed', 'problem_report_status_changed', 'institution_setting_changed', 'course_group_created', 'course_group_teacher_assigned', 'mentor_substitution_ended', 'course_setting_changed'\)/u,
  );
  expect(params).toEqual([null, null, null, 50, 0]);
});

it("passes the filter and the page to the database", async () => {
  query.mockResolvedValue({
    rows: [
      row("2026-11-03T08:00:00.000Z", "institution_admin", "role_confirmed", "Iva Izmišljena", 51),
    ],
  });
  const response = await get(
    `${PAGE_PATH}?action=role_confirmed&since=2026-11-01T00:00:00.000Z&until=2026-12-01T00:00:00.000Z&page=2`,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { page: number; total: number; entries: unknown[] };
  expect([body.page, body.total, body.entries.length]).toEqual([2, 51, 1]);
  expect(query.mock.calls[0]![2]).toEqual([
    "role_confirmed",
    "2026-11-01T00:00:00.000Z",
    "2026-12-01T00:00:00.000Z",
    50,
    50,
  ]);
});

it("answers an empty first page as 200 and a page after the last as 404", async () => {
  query.mockResolvedValue({ rows: [] });
  const empty = await get(PAGE_PATH);
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ entries: [], page: 1, pageSize: 50, total: 0 });
  const past = await get(`${PAGE_PATH}?page=3`);
  expect(past.status).toBe(404);
  expect(((await past.json()) as { code: string }).code).toBe("not_found");
});

it("is 401 without a session and 401 or 403 as the database decides", async () => {
  const none = await get(PAGE_PATH, {});
  expect(none.status).toBe(401);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(dbError("ZD401"));
  expect((await get(PAGE_PATH)).status).toBe(401);
  query.mockRejectedValueOnce(dbError("ZD403"));
  const forbidden = await get(PAGE_PATH);
  expect(forbidden.status).toBe(403);
  expect(((await forbidden.json()) as { code: string }).code).toBe("forbidden");
});

it("refuses a cross-site request before the database", async () => {
  const response = await get(PAGE_PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" });
  expect(response.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["an unknown kind of action", "action=student_named"],
  ["the roster import, which the route does not publish", "action=roster_import_confirmed"],
  ["a completed tool repair, which the route does not publish", "action=tool_repair_completed"],
  ["a mentorship transfer, which the route does not publish", "action=mentorship_transferred"],
  ["a teacher import, which the route does not publish", "action=teacher_import_confirmed"],
  [
    "an announcement to the institution, which the route does not publish",
    "action=institution_announcement_sent",
  ],
  ["an offboarding, which the route does not publish", "action=person_offboarded"],
  ["an end date given to a role, which the route does not publish", "action=role_expiry_set"],
  ["an end date taken away, which the route does not publish", "action=role_expiry_cleared"],
  ["an unknown parameter", "od=2026-11-01"],
  ["a repeated parameter", "page=1&page=2"],
  ["page 0", "page=0"],
  ["a page past the limit", "page=100000"],
  ["a page with a sign", "page=+2"],
  ["a date without a time", "since=2026-11-01"],
  ["an instant that does not exist", "since=2026-02-30T00:00:00.000Z"],
  ["since after until", "since=2026-12-01T00:00:00.000Z&until=2026-11-01T00:00:00.000Z"],
  ["since equal to until", "since=2026-12-01T00:00:00.000Z&until=2026-12-01T00:00:00.000Z"],
])("is 422 for %s, before the database", async (_name, search) => {
  const response = await get(`${PAGE_PATH}?${search}`);
  expect(response.status).toBe(422);
  expect(((await response.json()) as { code: string }).code).toBe("invalid_input");
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["a name on an operator row", "", [{ ...ROWS[1]!, actorName: "Netko Operater" }]],
  ["an empty name", "", [{ ...ROWS[0]!, actorName: "" }]],
  ["a row without a name column", "", [{ ...ROWS[0]!, actorName: undefined }]],
  ["two different counts", "", [ROWS[0]!, { ...ROWS[1]!, total: "3" }]],
  ["a count below the rows", "", [{ ...ROWS[0]!, total: "0" }]],
  ["a row of another kind than asked", "?action=role_confirmed", [ROWS[1]!]],
])("answers 503 for %s", async (_name, search, rows) => {
  query.mockResolvedValue({ rows });
  expect((await get(`${PAGE_PATH}${search}`)).status).toBe(503);
});

it("the first route keeps its shape and now says who acted", async () => {
  query.mockResolvedValue({ rows: ROWS });
  const response = await get(LIST_PATH);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    entries: { actorName: string | null }[];
    truncated: boolean;
  };
  expect(Value.Check(adminActionsGet.responses[0]!.body!, body)).toBe(true);
  expect(body.entries.map((e) => e.actorName)).toEqual(["Iva Izmišljena", null]);
  expect(body.truncated).toBe(false);
  expect(query.mock.calls[0]![2]).toEqual([501]);
  // Its query stays closed: the filter belongs to the page route.
  expect((await get(`${LIST_PATH}?action=role_confirmed`)).status).toBe(422);
});

// ARH-S9d: the second version publishes every kind the log holds; the first
// one keeps the kinds of its closed contract.
const NEW_KINDS = ADMIN_ACTION_KINDS_SECOND.filter(
  (kind) => !(ADMIN_ACTION_KINDS as readonly string[]).includes(kind),
);
const ABOUT_A_ROLE: readonly string[] = [
  "role_expiry_set",
  "role_expiry_cleared",
  "mentorship_transferred",
  "teacher_import_confirmed",
];
const newRow = (action: string, total = 1) => ({
  ...row("2026-11-23T08:00:00.000Z", "institution_admin", action, "Iva Izmišljena", total),
  subjectRole: ABOUT_A_ROLE.includes(action) ? "teacher" : null,
});

it("the second contract and the adapter know the same kinds", () => {
  expect([...ADMIN_ACTION_LOG_KINDS_SECOND]).toEqual([...ADMIN_ACTION_KINDS_SECOND]);
  expect(NEW_KINDS).toHaveLength(16);
});

it("the second page answers every new kind and asks for exactly the kinds it publishes", async () => {
  query.mockResolvedValue({ rows: NEW_KINDS.map((kind) => newRow(kind, NEW_KINDS.length)) });
  const response = await get(SECOND_PATH);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as { entries: { action: string }[] };
  expect(Value.Check(adminActionsSecondPageGet.responses[0]!.body!, body)).toBe(true);
  expect(body.entries.map((entry) => entry.action)).toEqual(NEW_KINDS);
  const [token, , params] = query.mock.calls[0]!;
  expect(token).toBe(TOKEN);
  expect(params).toEqual([null, null, null, 50, 0, [...ADMIN_ACTION_KINDS_SECOND], null, null]);
});

it.each(NEW_KINDS)("%s is a filter of the second page only", async (kind) => {
  query.mockResolvedValue({ rows: [newRow(kind)] });
  expect((await get(`${PAGE_PATH}?action=${kind}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  expect((await get(`${SECOND_PATH}?action=${kind}`)).status).toBe(200);
  expect(query.mock.calls[0]![2][0]).toBe(kind);
});

it("the second page is 422 for an unknown kind, before the database", async () => {
  expect((await get(`${SECOND_PATH}?action=student_named`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["a role on an action about none", { ...newRow("person_offboarded"), subjectRole: "teacher" }],
  ["no role on an action about one", { ...newRow("role_expiry_set"), subjectRole: null }],
  ["a kind the contract does not know", newRow("student_named")],
])("the second page answers 503 for %s", async (_name, answer) => {
  query.mockResolvedValue({ rows: [answer] });
  expect((await get(SECOND_PATH)).status).toBe(503);
});

it("the second page is 401 and 403 as the first, and 404 after the last page", async () => {
  expect((await get(SECOND_PATH, {})).status).toBe(401);
  query.mockRejectedValueOnce(dbError("ZD401"));
  expect((await get(SECOND_PATH)).status).toBe(401);
  query.mockRejectedValueOnce(dbError("ZD403"));
  expect((await get(SECOND_PATH)).status).toBe(403);
  query.mockResolvedValue({ rows: [] });
  expect((await get(SECOND_PATH)).status).toBe(200);
  expect((await get(`${SECOND_PATH}?page=2`)).status).toBe(404);
});

it("the second page asks the database for the acting role and the part of a name", async () => {
  query.mockResolvedValue({ rows: [newRow("person_offboarded")] });
  const search = new URLSearchParams({ actorRole: "institution_admin", actorName: "IZM%" });
  expect((await get(`${SECOND_PATH}?${search}`)).status).toBe(200);
  expect(query.mock.calls[0]![2].slice(6)).toEqual(["institution_admin", "IZM%"]);
});

it.each(["actorRole=teacher", "actorName=i", "actorName=", "actorName=iv&actorName=iv"])(
  "%s is 422 on the second page, before the database",
  async (search) => {
    expect((await get(`${SECOND_PATH}?${search}`)).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  },
);

it("the first page takes neither the acting role nor a name (422)", async () => {
  for (const search of ["actorRole=operator", "actorName=iva"])
    expect((await get(`${PAGE_PATH}?${search}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("an answer outside the asked role or without the asked name is a fault (503)", async () => {
  query.mockResolvedValue({ rows: [newRow("person_offboarded")] });
  expect((await get(`${SECOND_PATH}?actorRole=operator`)).status).toBe(503);
  query.mockResolvedValue({ rows: [{ ...newRow("person_offboarded"), actorName: null }] });
  expect((await get(`${SECOND_PATH}?actorName=iva`)).status).toBe(503);
});
