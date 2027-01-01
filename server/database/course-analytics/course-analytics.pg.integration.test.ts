// EF-217 against the migrated catalogue of the main database: the teacher of
// the course switches an analytic off and it is answered to nobody any more,
// neither to the teacher nor to the student; the student reads which are shown;
// switching on again is refused once a student confirmed while it was off; a
// teacher of another course, another institution and the administrator read
// not_found. Every person is invented.
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";

import {
  createCourseAnalytics,
  createReviewFlagsReader,
  createWorkAnalyticsShown,
  type CourseAnalytics,
  type WithActor,
} from "../index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", fixtures), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", fixtures), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);

// Tokens of the shared fixture: one letter per person in the order of their ids.
const TOKEN = { vesna: "A", marko: "B", iva: "C", ana: "D", petra: "I" } as const;
type Name = keyof typeof TOKEN;
const token = (name: Name) => TOKEN[name].repeat(43);

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let withActor: WithActor;
let analytics: CourseAnalytics;
let course: string;
let assignment: string;

beforeAll(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  // One transaction has one now(): what the fixture confirmed was confirmed
  // before this test switches anything.
  await db.exec(`
    SET LOCAL session_replication_role = replica;
    UPDATE institution.notice_acknowledgment SET acknowledged_at = now() - interval '1 day';
    RESET session_replication_role;
  `);
  withActor = async (sessionToken, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [sessionToken]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(text: string, values?: readonly unknown[]) {
          const { rows } = await db.query<Row>(text, [...(values ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
  analytics = createCourseAnalytics(withActor);
  const ids = await db.query<{ k: string; z: string }>(
    "SELECT pg_temp.id('k1')::text AS k, pg_temp.id('z1')::text AS z",
  );
  ({ k: course, z: assignment } = ids.rows[0]!);
});
afterAll(() => db.close());

const composition = (name: Name) =>
  withActor(token(name), (tx) => tx.query("SELECT * FROM app.work_origin_composition('doc-a')"));
const shownTo = async (name: Name) => {
  const result = await analytics.readForStudent(token(name), assignment);
  return result.status === "ok"
    ? result.analytics.filter((a) => a.shown).map((a) => a.kind)
    : result.status;
};
const enabledOf = (result: Awaited<ReturnType<CourseAnalytics["read"]>>) =>
  result.status === "ok"
    ? result.analytics.map((a) => [a.kind, a.enabled, a.shown, a.changedAt !== null])
    : result.status;

describe("the switches of a course's analytics", () => {
  it("are on by default, for the teacher of the course and the student of the assignment", async () => {
    expect(enabledOf(await analytics.read(token("vesna"), course))).toEqual([
      ["origin_composition", true, true, false],
      ["review_flags", true, true, false],
      ["autotyper_flag", true, true, false],
    ]);
    expect(await shownTo("ana")).toEqual([
      "origin_composition",
      "review_flags",
      "autotyper_flag",
      "input_rhythm",
    ]);
  });

  it("are not_found for everyone else, by role alone too", async () => {
    for (const name of ["marko", "ana", "iva", "petra"] as const) {
      expect(await analytics.read(token(name), course)).toEqual({ status: "not_found" });
      expect(await analytics.setEnabled(token(name), course, "origin_composition", false)).toEqual({
        status: "not_found",
      });
    }
    for (const name of ["vesna", "marko", "iva", "petra"] as const) {
      expect(await shownTo(name)).toBe("not_found");
    }
    expect(await analytics.read("X".repeat(43), course)).toEqual({ status: "unauthenticated" });
  });

  it("switch the composition off for the teacher and the student, with what is computed from it", async () => {
    const flags = createReviewFlagsReader(withActor);
    const shown = createWorkAnalyticsShown(withActor);
    expect((await composition("vesna")).rows.length).toBeGreaterThan(0);
    expect((await flags(token("vesna"), "doc-a")).status).toBe("ok");

    expect(
      enabledOf(await analytics.setEnabled(token("vesna"), course, "origin_composition", false)),
    ).toEqual([
      ["origin_composition", false, false, true],
      ["review_flags", true, false, false],
      ["autotyper_flag", true, true, false],
    ]);
    for (const name of ["vesna", "ana"] as const) {
      await expect(composition(name)).rejects.toMatchObject({ code: "ZD403" });
    }
    expect(await flags(token("vesna"), "doc-a")).toEqual({ status: "not_found" });
    expect(await shownTo("ana")).toEqual(["autotyper_flag", "input_rhythm"]);

    expect(await shown(token("vesna"), "doc-a", "autotyper_flag")).toBe(true);
    await analytics.setEnabled(token("vesna"), course, "autotyper_flag", false);
    expect(await shown(token("vesna"), "doc-a", "autotyper_flag")).toBe(false);
    expect(await shownTo("ana")).toEqual(["input_rhythm"]);
  });

  it("go on again until a student confirms the rules while one is off", async () => {
    expect(
      (await analytics.setEnabled(token("vesna"), course, "origin_composition", true)).status,
    ).toBe("ok");
    expect((await composition("ana")).rows.length).toBeGreaterThan(0);

    await analytics.setEnabled(token("vesna"), course, "origin_composition", false);
    await withActor(token("ana"), (tx) =>
      tx.query("SELECT institution.mark_notice_read($1)", [assignment]),
    );
    expect(await analytics.setEnabled(token("vesna"), course, "origin_composition", true)).toEqual({
      status: "conflict",
    });
    // The same state again is no change, and narrowing is always allowed.
    expect(
      (await analytics.setEnabled(token("vesna"), course, "origin_composition", false)).status,
    ).toBe("ok");
    expect((await analytics.setEnabled(token("vesna"), course, "review_flags", false)).status).toBe(
      "ok",
    );
    await expect(composition("ana")).rejects.toMatchObject({ code: "ZD403" });
  });
});
