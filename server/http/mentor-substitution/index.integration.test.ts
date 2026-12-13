// NF-A-MENTOR-ZAMJENA-SRV (Ductus#2071): the five mentor substitution routes on a real server with
// the real pipeline and a fake store. Who may and what the substitute may do is proven against
// PostgreSQL in mentor-substitution.pg.integration.test.ts and
// db/main/tests/357-mentor-substitution.sql. Every id and name below is invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MentorSubstitutionStore } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createMentorSubstitutionRoutes, decisionOf, proposalOf } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const MENTORSHIP = "00000000-0000-4000-8000-0000000471a1";
const SUBSTITUTE = "00000000-0000-4000-8000-0000000471b1";
const SUBSTITUTION = "00000000-0000-4000-8000-0000000471c1";
const NOTICE = "00000000-0000-4000-8000-0000000471d1";
const START = "2026-12-14T08:00:00.000Z";
const END = "2027-01-14T08:00:00.000Z";
const PROPOSAL = { substituteId: SUBSTITUTE, startsAt: START, endsAt: END };

const ROW = {
  substitutionId: SUBSTITUTION,
  part: "substitute" as const,
  mentorshipId: MENTORSHIP,
  assignmentId: "00000000-0000-4000-8000-0000000471e1",
  studentId: "00000000-0000-4000-8000-0000000471f1",
  workType: "master_thesis",
  mentorId: "00000000-0000-4000-8000-0000000471a2",
  mentorName: { givenName: "Izmišljeni", familyName: "Mentor" },
  substituteId: SUBSTITUTE,
  substituteName: { givenName: "Izmišljena", familyName: "Zamjenica" },
  startsAt: START,
  endsAt: END,
  status: "active",
  proposedAt: "2026-12-13T08:00:00.000Z",
  decidedAt: "2026-12-13T09:00:00.000Z",
  endedAt: null,
};
const NOTE_ROW = {
  id: NOTICE,
  kind: "mentor_substitute",
  targetId: MENTORSHIP,
  workType: "master_thesis",
  substituteName: { givenName: "Izmišljena", familyName: "Zamjenica" },
  startsAt: START,
  endsAt: END,
  status: "scheduled",
  createdAt: "2026-12-13T09:00:00.000Z",
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
};

const store = {
  propose: vi.fn(),
  decide: vi.fn(),
  end: vi.fn(),
  list: vi.fn(),
  notices: vi.fn(),
};
const activity: string[] = [];
const zd = (code: string) => Object.assign(new Error(code), { code });

let server: Running | undefined;
async function start() {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createMentorSubstitutionRoutes({
      store: store as unknown as MentorSubstitutionStore,
      recordActivity: async (token) => activity.push(token),
      timeoutMs: 300,
    }),
  });
  return `http://127.0.0.1:${server.port}/api/v1`;
}
afterEach(async () => {
  for (const fn of Object.values(store)) fn.mockReset();
  activity.length = 0;
  await server?.close();
  server = undefined;
});

const MUTATION = { origin: ORIGIN, "sec-fetch-site": "same-origin" };
const read = (base: string, path: string, cookie: string | null = COOKIE) =>
  fetch(base + path, cookie === null ? {} : { headers: { cookie } });
const send = (
  base: string,
  path: string,
  body: string | null,
  extra: Record<string, string> = {},
  cookie: string | null = COOKIE,
) =>
  fetch(base + path, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { cookie }),
      ...MUTATION,
      ...(body === null ? {} : { "content-type": "application/json" }),
      ...extra,
    },
    ...(body === null ? {} : { body }),
  });
const proposePath = (id = MENTORSHIP) => `/mentorships/${id}/substitutions`;
const decidePath = (id = SUBSTITUTION) => `/institution/mentor-substitutions/${id}/decision`;
const endPath = (id = SUBSTITUTION) => `/mentor-substitutions/${id}/end`;

describe("mentorship.substitution.post", () => {
  it("answers 201 pending, with the path id and the substitute in lower case", async () => {
    store.propose.mockResolvedValue({ substitutionId: SUBSTITUTION, status: "pending" });
    const base = await start();
    const got = await send(
      base,
      proposePath(MENTORSHIP.toUpperCase()),
      JSON.stringify({ ...PROPOSAL, substituteId: SUBSTITUTE.toUpperCase() }),
    );
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual({ substitutionId: SUBSTITUTION, status: "pending" });
    expect(store.propose).toHaveBeenCalledWith(TOKEN, MENTORSHIP, PROPOSAL);
    expect(activity).toEqual([TOKEN]);
  });
  it("is 401 without a session and never asks the store", async () => {
    const base = await start();
    const got = await send(base, proposePath(), JSON.stringify(PROPOSAL), {}, null);
    expect(got.status).toBe(401);
    expect(store.propose).not.toHaveBeenCalled();
  });
  it.each([
    ["another person's mentorship (ZD404)", "ZD404", 404],
    ["a refusal the contract has no 403 for (ZD403)", "ZD403", 404],
    ["an overlapping substitution (ZD409)", "ZD409", 409],
    ["a period the database refuses (ZD422)", "ZD422", 422],
  ])("maps %s", async (_what, code, status) => {
    store.propose.mockRejectedValue(zd(code));
    const base = await start();
    expect((await send(base, proposePath(), JSON.stringify(PROPOSAL))).status).toBe(status);
    expect(activity).toEqual([]);
  });
  it.each([
    ["a malformed path id", proposePath("nije-uuid"), JSON.stringify(PROPOSAL)],
    ["an extra field", proposePath(), JSON.stringify({ ...PROPOSAL, reason: "bolovanje" })],
    ["a missing end", proposePath(), JSON.stringify({ substituteId: SUBSTITUTE, startsAt: START })],
    ["a malformed substitute", proposePath(), JSON.stringify({ ...PROPOSAL, substituteId: "x" })],
    [
      "an instant with an offset",
      proposePath(),
      JSON.stringify({ ...PROPOSAL, startsAt: "2026-12-14T09:00:00.000+01:00" }),
    ],
    [
      "a day that does not exist",
      proposePath(),
      JSON.stringify({ ...PROPOSAL, endsAt: "2027-02-31T08:00:00.000Z" }),
    ],
    ["an array", proposePath(), JSON.stringify([PROPOSAL])],
  ])("is 422 for %s and never asks the store", async (_what, path, body) => {
    const base = await start();
    expect((await send(base, path, body)).status).toBe(422);
    expect(store.propose).not.toHaveBeenCalled();
  });
  it("is 503 for anything else, never with the cause", async () => {
    store.propose.mockRejectedValue(new Error("izmišljeni kvar"));
    const base = await start();
    const got = await send(base, proposePath(), JSON.stringify(PROPOSAL));
    expect(got.status).toBe(503);
    expect(await got.text()).not.toContain("kvar");
  });
});

describe("mentorship.substitutions.get", () => {
  it("answers 200 with the caller's substitutions", async () => {
    store.list.mockResolvedValue([
      ROW,
      { ...ROW, part: "admin", assignmentId: null, studentId: null },
    ]);
    const base = await start();
    const got = await read(base, "/mentor-substitutions");
    expect(got.status).toBe(200);
    expect(((await got.json()) as { substitutions: unknown[] }).substitutions).toHaveLength(2);
    expect(store.list).toHaveBeenCalledWith(TOKEN);
  });
  it("is 401 without a session", async () => {
    const base = await start();
    expect((await read(base, "/mentor-substitutions", null)).status).toBe(401);
    expect(store.list).not.toHaveBeenCalled();
  });
  it("is 503 for a row outside the contract (a reason for the absence is never sent)", async () => {
    store.list.mockResolvedValue([{ ...ROW, reason: "bolovanje" }]);
    const base = await start();
    expect((await read(base, "/mentor-substitutions")).status).toBe(503);
  });
});

describe("mentorship.substitution-decision.post", () => {
  it.each([
    ["confirm", true, "active"],
    ["decline", false, "declined"],
  ])("answers 200 to %s", async (decision, confirm, status) => {
    store.decide.mockResolvedValue({ substitutionId: SUBSTITUTION, status });
    const base = await start();
    const got = await send(
      base,
      decidePath(SUBSTITUTION.toUpperCase()),
      JSON.stringify({ decision }),
    );
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ substitutionId: SUBSTITUTION, status });
    expect(store.decide).toHaveBeenCalledWith(TOKEN, SUBSTITUTION, confirm);
  });
  it("is 401 without a session", async () => {
    const base = await start();
    const got = await send(base, decidePath(), JSON.stringify({ decision: "confirm" }), {}, null);
    expect(got.status).toBe(401);
  });
  it.each([
    ["ZD403", 403],
    ["ZD404", 404],
    ["ZD409", 409],
    ["ZD422", 422],
  ])("maps %s to %i", async (code, status) => {
    store.decide.mockRejectedValue(zd(code));
    const base = await start();
    expect((await send(base, decidePath(), JSON.stringify({ decision: "confirm" }))).status).toBe(
      status,
    );
  });
  it.each([
    ["a malformed path id", decidePath("x"), JSON.stringify({ decision: "confirm" })],
    ["another decision", decidePath(), JSON.stringify({ decision: "maybe" })],
    ["a boolean", decidePath(), JSON.stringify({ decision: true })],
    ["an extra field", decidePath(), JSON.stringify({ decision: "confirm", note: "x" })],
  ])("is 422 for %s", async (_what, path, body) => {
    const base = await start();
    expect((await send(base, path, body)).status).toBe(422);
    expect(store.decide).not.toHaveBeenCalled();
  });
  it("is 415 for another media type", async () => {
    const base = await start();
    const got = await send(base, decidePath(), JSON.stringify({ decision: "confirm" }), {
      "content-type": "text/plain",
    });
    expect(got.status).toBe(415);
  });
  it("answers 503 if the store answers a state outside the contract", async () => {
    store.decide.mockResolvedValue({ substitutionId: SUBSTITUTION, status: "pending" });
    const base = await start();
    expect((await send(base, decidePath(), JSON.stringify({ decision: "confirm" }))).status).toBe(
      503,
    );
  });
});

describe("mentorship.substitution-end.post", () => {
  it("answers 200 ended", async () => {
    store.end.mockResolvedValue({ substitutionId: SUBSTITUTION, status: "ended" });
    const base = await start();
    const got = await send(base, endPath(SUBSTITUTION.toUpperCase()), null);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ substitutionId: SUBSTITUTION, status: "ended" });
    expect(store.end).toHaveBeenCalledWith(TOKEN, SUBSTITUTION);
    expect(activity).toEqual([TOKEN]);
  });
  it("is 401 without a session", async () => {
    const base = await start();
    expect((await send(base, endPath(), null, {}, null)).status).toBe(401);
  });
  it("is 404 for a malformed id, as its contract", async () => {
    const base = await start();
    expect((await send(base, endPath("nije-uuid"), null)).status).toBe(404);
    expect(store.end).not.toHaveBeenCalled();
  });
  it.each([
    ["ZD404", 404],
    ["ZD403", 404],
    ["ZD409", 409],
  ])("maps %s to %i", async (code, status) => {
    store.end.mockRejectedValue(zd(code));
    const base = await start();
    expect((await send(base, endPath(), null)).status).toBe(status);
  });
  it("is refused without the origin", async () => {
    const base = await start();
    const got = await fetch(base + endPath(), { method: "POST", headers: { cookie: COOKIE } });
    expect(got.status).toBe(403);
    expect(store.end).not.toHaveBeenCalled();
  });
});

describe("mentorship.substitute-notices.list.get", () => {
  it("answers one page and the cursor of the next", async () => {
    store.notices.mockResolvedValue(
      Array.from({ length: 51 }, (_, i) => ({
        ...NOTE_ROW,
        id: `00000000-0000-4000-8000-0000000472${String(i).padStart(2, "0")}`,
      })),
    );
    const base = await start();
    const got = await read(
      base,
      `/notifications/mentor-substitutes?before=${NOTICE.toUpperCase()}`,
    );
    expect(got.status).toBe(200);
    const body = (await got.json()) as { notifications: unknown[]; nextBefore: string | null };
    expect(body.notifications).toHaveLength(50);
    expect(body.nextBefore).toBe("00000000-0000-4000-8000-000000047249");
    expect(store.notices).toHaveBeenCalledWith(TOKEN, NOTICE);
  });
  it("is 401 without a session", async () => {
    const base = await start();
    expect((await read(base, "/notifications/mentor-substitutes", null)).status).toBe(401);
  });
  it("is 404 for a cursor that is not the caller's own (ZD403)", async () => {
    store.notices.mockRejectedValue(zd("ZD403"));
    const base = await start();
    expect((await read(base, `/notifications/mentor-substitutes?before=${NOTICE}`)).status).toBe(
      404,
    );
  });
  it.each(["?before=x", "?before=" + NOTICE + "&extra=1", "?other=1"])(
    "is 422 for %s",
    async (query) => {
      const base = await start();
      expect((await read(base, "/notifications/mentor-substitutes" + query)).status).toBe(422);
      expect(store.notices).not.toHaveBeenCalled();
    },
  );
});

describe("the body readers", () => {
  it("take exactly the contract's fields", () => {
    expect(proposalOf(PROPOSAL)).toEqual(PROPOSAL);
    expect(proposalOf({ ...PROPOSAL, extra: 1 })).toBeNull();
    expect(proposalOf(null)).toBeNull();
    expect(decisionOf({ decision: "confirm" })).toBe(true);
    expect(decisionOf({ decision: "decline" })).toBe(false);
    expect(decisionOf({ decision: "Confirm" })).toBeNull();
    expect(decisionOf({})).toBeNull();
  });
});
