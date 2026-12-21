// NF-O-USTANOVE-SRV: createInstitutionOnboarding over a fake withActor with
// invented tokens, ids and times. The SQL side (who may, the ZD codes, the log)
// is the pgTAP file of migration 20261223050000.
import { describe, expect, it } from "vitest";

import { createInstitutionOnboarding } from "./institution-provisioning.ts";

type Answer = { rows: readonly unknown[] } | Error;

function fake(answer: (sql: string) => Answer) {
  const calls: { token: string; sql: string; values: unknown[] }[] = [];
  const withActor = (async (token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string, values: unknown[]) {
        calls.push({ token, sql, values });
        const result = answer(sql);
        if (result instanceof Error) throw result;
        return { ...result, rowCount: result.rows.length };
      },
    })) as never;
  return { store: createInstitutionOnboarding(withActor), calls };
}
const only = (rows: readonly unknown[]) => () => ({ rows });
const coded = (code: unknown) => Object.assign(new Error(String(code)), { code });

const TOKEN = "izmisljeni-token-operatera";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const USER = "acc00000-0000-4000-8000-0000000000a1";
const EVENT = "1e000000-0000-4000-8000-000000000001";
const AT = new Date("2026-12-12T09:00:00.000Z");
const ISO = "2026-12-12T09:00:00.000Z";
const SLUG = "demo-ustanova";
const REF = "URBROJ-2026-0123";

const INPUT = {
  slug: SLUG,
  displayName: "Izmišljena ustanova",
  aaiHomeOrg: "demo-ustanova.example.invalid",
  oidcIssuer: "https://aai.example.invalid",
  seats: { student: 100, teacher: 10, network_engineer: 2, institution_admin: 3 },
  requestRef: REF,
};
const created = (over: Record<string, unknown> = {}) => ({
  outcome: "created",
  slug: SLUG,
  operatorId: OPERATOR,
  createdAt: AT,
  ...over,
});
const appointed = (over: Record<string, unknown> = {}) => ({
  userId: USER,
  appointed: true,
  operatorId: OPERATOR,
  appointedAt: AT,
  ...over,
});
const stored = (over: Record<string, unknown> = {}) => ({
  operatorId: OPERATOR,
  updatedAt: AT,
  ...over,
});
const institution = (over: Record<string, unknown> = {}) => ({
  slug: SLUG,
  displayName: "Izmišljena ustanova",
  aaiHomeOrg: "demo-ustanova.example.invalid",
  studentSeats: 100,
  teacherSeats: 10,
  networkEngineerSeats: 2,
  institutionAdminSeats: 3,
  administrators: 1,
  branded: false,
  createdAt: AT,
  ...over,
});
const event = (over: Record<string, unknown> = {}) => ({
  eventId: EVENT,
  action: "created",
  slug: SLUG,
  operatorId: OPERATOR,
  requestRef: REF,
  userId: null,
  at: AT,
  source: "ops",
  ...over,
});
const own = (over: Record<string, unknown> = {}) => {
  const { eventId, action, requestRef, userId, at } = event(over);
  return { eventId, action, requestRef, userId, at };
};
const WRITE = {
  shortLabel: "DEMO",
  universityNameHr: "Izmišljeno sveučilište",
  universityNameEn: null,
  sourceUrl: null,
  permissionNote: null,
  logo: { mediaType: "image/png" as const, bytes: Buffer.from([1, 2, 3]), width: 1, height: 2 },
};

const REFUSALS = [
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
  ["XX000", "unavailable"],
] as const;

describe("create", () => {
  it("passes the parameters in order and maps a created row", async () => {
    const { store, calls } = fake(only([created()]));
    expect(await store.create(TOKEN, INPUT)).toEqual({
      status: "ok",
      slug: SLUG,
      created: true,
      createdAt: ISO,
      operatorId: OPERATOR,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.token).toBe(TOKEN);
    expect(calls[0]!.sql).toContain("app.operator_create_institution(");
    expect(calls[0]!.values).toEqual([
      SLUG,
      "Izmišljena ustanova",
      "demo-ustanova.example.invalid",
      "https://aai.example.invalid",
      100,
      10,
      2,
      3,
      REF,
    ]);
  });

  it("maps an existing row to created false", async () => {
    const { store } = fake(only([created({ outcome: "existing" })]));
    expect(await store.create(TOKEN, INPUT)).toMatchObject({ status: "ok", created: false });
  });

  it.each(REFUSALS)("maps %s to %s", async (code, status) => {
    const { store } = fake(() => coded(code));
    expect(await store.create(TOKEN, INPUT)).toEqual({ status });
  });

  it.each([
    ["an error without a code", new Error("down")],
    ["a non-object throw", "text" as unknown as Error],
    ["a null throw", null as unknown as Error],
    ["a code of another type", coded(409)],
  ])("is unavailable for %s", async (_, error) => {
    const { store } = fake(() => {
      throw error;
    });
    expect(await store.create(TOKEN, INPUT)).toEqual({ status: "unavailable" });
  });

  it("is unavailable when reading the code throws", async () => {
    const hostile = new Proxy(
      {},
      {
        has: () => true,
        get: () => {
          throw new Error("no");
        },
      },
    );
    const { store } = fake(() => {
      throw hostile;
    });
    expect(await store.create(TOKEN, INPUT)).toEqual({ status: "unavailable" });
  });

  it.each([
    ["no row", []],
    ["two rows", [created(), created()]],
    ["an outcome of another word", [created({ outcome: "updated" })]],
    ["another slug", [created({ slug: "demo-druga" })]],
    ["an operator that is no uuid", [created({ operatorId: "nije" })]],
    ["an upper-case operator uuid", [created({ operatorId: OPERATOR.toUpperCase() })]],
    ["a time that is no date", [created({ createdAt: "2026-12-12" })]],
    ["an invalid date", [created({ createdAt: new Date("x") })]],
  ])("is unavailable for %s", async (_, rows) => {
    const { store } = fake(only(rows));
    expect(await store.create(TOKEN, INPUT)).toEqual({ status: "unavailable" });
  });
});

describe("appointFirstAdmin", () => {
  it("passes slug, identifier and reference and maps an appointment", async () => {
    const { store, calls } = fake(only([appointed()]));
    expect(await store.appointFirstAdmin(TOKEN, SLUG, "demo@demo.example.invalid", REF)).toEqual({
      status: "ok",
      userId: USER,
      appointed: true,
      appointedAt: ISO,
      operatorId: OPERATOR,
    });
    expect(calls[0]!.sql).toContain("app.operator_appoint_first_admin(");
    expect(calls[0]!.values).toEqual([SLUG, "demo@demo.example.invalid", REF]);
  });

  it("maps one already in office to appointed false with no time", async () => {
    const { store } = fake(only([appointed({ appointed: false, appointedAt: null })]));
    expect(await store.appointFirstAdmin(TOKEN, SLUG, "x", REF)).toMatchObject({
      status: "ok",
      appointed: false,
      appointedAt: null,
    });
  });

  it.each(REFUSALS)("maps %s to %s", async (code, status) => {
    const { store } = fake(() => coded(code));
    expect(await store.appointFirstAdmin(TOKEN, SLUG, "x", REF)).toEqual({ status });
  });

  it.each([
    ["no row", []],
    ["two rows", [appointed(), appointed()]],
    ["appointed true without a time", [appointed({ appointedAt: null })]],
    ["appointed false with a time", [appointed({ appointed: false })]],
    ["appointed that is no boolean", [appointed({ appointed: "true" })]],
    ["no user", [appointed({ userId: null })]],
    ["a user that is no uuid", [appointed({ userId: "ivana" })]],
    ["an operator that is no uuid", [appointed({ operatorId: 7 })]],
    ["a time that is no date", [appointed({ appointedAt: "2026-12-12" })]],
  ])("is unavailable for %s", async (_, rows) => {
    const { store } = fake(only(rows));
    expect(await store.appointFirstAdmin(TOKEN, SLUG, "x", REF)).toEqual({
      status: "unavailable",
    });
  });
});

describe("putBranding", () => {
  it("passes the eleven parameters in order, the logo bytes included", async () => {
    const { store, calls } = fake(only([stored()]));
    expect(await store.putBranding(TOKEN, SLUG, REF, WRITE)).toEqual({
      status: "ok",
      operatorId: OPERATOR,
      updatedAt: ISO,
    });
    expect(calls[0]!.sql).toContain("app.operator_put_institution_branding(");
    expect(calls[0]!.values).toEqual([
      SLUG,
      REF,
      "DEMO",
      "Izmišljeno sveučilište",
      null,
      WRITE.logo.bytes,
      "image/png",
      1,
      2,
      null,
      null,
    ]);
  });

  it("passes null for every logo field without a logo", async () => {
    const { store, calls } = fake(only([stored()]));
    await store.putBranding(TOKEN, SLUG, REF, { ...WRITE, logo: null });
    expect(calls[0]!.values.slice(5, 9)).toEqual([null, null, null, null]);
  });

  it.each(REFUSALS)("maps %s to %s", async (code, status) => {
    const { store } = fake(() => coded(code));
    expect(await store.putBranding(TOKEN, SLUG, REF, WRITE)).toEqual({ status });
  });

  it.each([
    ["no row", []],
    ["two rows", [stored(), stored()]],
    ["an operator that is no uuid", [stored({ operatorId: "x" })]],
    ["no time", [stored({ updatedAt: null })]],
  ])("is unavailable for %s", async (_, rows) => {
    const { store } = fake(only(rows));
    expect(await store.putBranding(TOKEN, SLUG, REF, WRITE)).toEqual({ status: "unavailable" });
  });
});

describe("list", () => {
  const answerBy =
    (institutions: readonly unknown[], events: readonly unknown[]) => (sql: string) =>
      sql.includes("app.operator_institutions(") ? { rows: institutions } : { rows: events };

  it("maps institutions and events and asks one more than the limit of each", async () => {
    const { store, calls } = fake(
      answerBy([institution()], [event({ action: "admin_appointed", userId: USER })]),
    );
    expect(await store.list(TOKEN, 50)).toEqual({
      status: "ok",
      institutions: [{ ...institution(), createdAt: ISO }],
      events: [{ ...event({ action: "admin_appointed", userId: USER }), at: ISO }],
      truncated: false,
    });
    expect(calls.map((c) => c.values)).toEqual([[51], [51]]);
  });

  it("keeps null names for an institution brought in without them", async () => {
    const { store } = fake(answerBy([institution({ displayName: null, aaiHomeOrg: null })], []));
    expect(await store.list(TOKEN, 5)).toMatchObject({
      institutions: [{ displayName: null, aaiHomeOrg: null }],
    });
  });

  it("cuts to the limit and says truncated when either list has one more", async () => {
    const two = [institution(), institution({ slug: "demo-druga" })];
    const one = fake(answerBy(two, []));
    const first = await one.store.list(TOKEN, 1);
    expect(first).toMatchObject({ status: "ok", truncated: true });
    expect(first.status === "ok" && first.institutions).toHaveLength(1);
    const twoEvents = fake(answerBy([], [event(), event({ eventId: EVENT.replace("1", "2") })]));
    const second = await twoEvents.store.list(TOKEN, 1);
    expect(second).toMatchObject({ truncated: true });
    expect(second.status === "ok" && second.events).toHaveLength(1);
    // Exactly the limit is not truncated.
    expect(await fake(answerBy([institution()], [event()])).store.list(TOKEN, 1)).toMatchObject({
      truncated: false,
    });
  });

  it("does not look at the extra row, so a bad row beyond the limit is not an error", async () => {
    const { store } = fake(answerBy([institution(), { broken: true }], []));
    expect(await store.list(TOKEN, 1)).toMatchObject({ status: "ok", truncated: true });
  });

  it.each([0, -1, 1001, 1.5, Number.NaN])(
    "a limit of %s is invalid and asks nothing",
    async (limit) => {
      const { store, calls } = fake(answerBy([], []));
      expect(await store.list(TOKEN, limit)).toEqual({ status: "invalid" });
      expect(calls).toEqual([]);
    },
  );

  it("keeps the source of a creation Aplication_server named the operator of", async () => {
    const { store } = fake(answerBy([], [event({ source: "aps" })]));
    expect(await store.list(TOKEN, 5)).toMatchObject({
      status: "ok",
      events: [{ action: "created", operatorId: OPERATOR, source: "aps" }],
    });
  });

  it("accepts the limits 1 and 1000", async () => {
    const { store } = fake(answerBy([], []));
    expect(await store.list(TOKEN, 1)).toMatchObject({ status: "ok" });
    expect(await store.list(TOKEN, 1000)).toMatchObject({ status: "ok" });
  });

  it.each(REFUSALS)("maps %s on the institutions or on the log to %s", async (code, status) => {
    expect(await fake(() => coded(code)).store.list(TOKEN, 5)).toEqual({ status });
    const second = fake((sql) =>
      sql.includes("app.operator_institutions(") ? { rows: [] } : coded(code),
    );
    expect(await second.store.list(TOKEN, 5)).toEqual({ status });
  });

  it.each([
    ["a slug that is no slug", { institutions: [institution({ slug: "A" })] }],
    ["an empty display name", { institutions: [institution({ displayName: "" })] }],
    ["a negative seat count", { institutions: [institution({ teacherSeats: -1 })] }],
    ["a fractional count", { institutions: [institution({ administrators: 0.5 })] }],
    ["a seat count as text", { institutions: [institution({ studentSeats: "1" })] }],
    ["branded as text", { institutions: [institution({ branded: "no" })] }],
    ["no creation time", { institutions: [institution({ createdAt: null })] }],
    ["an event of another action", { events: [event({ action: "deleted" })] }],
    ["a creation naming a user", { events: [event({ userId: USER })] }],
    ["an appointment without a user", { events: [event({ action: "admin_appointed" })] }],
    ["a branding naming a user", { events: [event({ action: "branding_set", userId: USER })] }],
    ["an event with an empty reference", { events: [event({ requestRef: "" })] }],
    ["an event with a bad id", { events: [event({ eventId: "1" })] }],
    ["an event with a bad slug", { events: [event({ slug: "x" })] }],
    ["an event with a bad operator", { events: [event({ operatorId: null })] }],
    ["an event with no time", { events: [event({ at: undefined })] }],
    ["an event without a source", { events: [event({ source: undefined })] }],
    ["an event of another source", { events: [event({ source: "web" })] }],
    [
      "an appointment over the server-to-server path",
      { events: [event({ action: "admin_appointed", userId: USER, source: "aps" })] },
    ],
  ] as const)("is unavailable for %s", async (_, rows) => {
    const base = { institutions: [institution()], events: [event()] };
    const { institutions, events } = { ...base, ...rows };
    expect(await fake(answerBy(institutions, events)).store.list(TOKEN, 5)).toEqual({
      status: "unavailable",
    });
  });
});

describe("mine", () => {
  it("maps the own log without slug and operator and asks limit plus one", async () => {
    const row = event({ action: "admin_appointed", userId: USER });
    const { store, calls } = fake(only([row]));
    const result = await store.mine(TOKEN, 20);
    expect(result).toEqual({
      status: "ok",
      events: [
        { eventId: EVENT, action: "admin_appointed", requestRef: REF, userId: USER, at: ISO },
      ],
      truncated: false,
    });
    expect(calls[0]!.sql).toContain("app.my_institution_onboarding(");
    expect(calls[0]!.values).toEqual([21]);
  });

  it("cuts to the limit and says truncated", async () => {
    const { store } = fake(only([own(), own({ eventId: EVENT.replace("1", "2") })]));
    const result = await store.mine(TOKEN, 1);
    expect(result).toMatchObject({ status: "ok", truncated: true });
    expect(result.status === "ok" && result.events).toHaveLength(1);
  });

  it.each([0, 1001, 2.5])("a limit of %s is invalid", async (limit) => {
    const { store, calls } = fake(only([]));
    expect(await store.mine(TOKEN, limit)).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it.each(REFUSALS)("maps %s to %s", async (code, status) => {
    expect(await fake(() => coded(code)).store.mine(TOKEN, 5)).toEqual({ status });
  });

  it.each([
    ["an unknown action", own({ action: "x" })],
    ["a user on a creation", own({ userId: USER })],
    ["an appointment without a user", own({ action: "admin_appointed" })],
    ["no reference", own({ requestRef: null })],
    ["no time", own({ at: "2026-12-12" })],
  ])("is unavailable for %s", async (_, row) => {
    expect(await fake(only([row])).store.mine(TOKEN, 5)).toEqual({ status: "unavailable" });
  });
});
