// SRV-F4-PM2-R15 over a real database (20261220380000): the port of the plan of
// a work as the routes call it. Since SRV-PLAN-V1-ZATVORI (20261223260000) the
// plan is written only at the version read; the old whole write is refused. The rules themselves are
// db/main/tests/261-work-plan.sql; this checks the mapping of real rows.
// Invented personas of the fixtures.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkPlanStore,
  type WithActor,
  type WorkPlanInput,
  type WorkPlanStore,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const WORK = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const NODE = "1f0e2d3c-4b5a-4968-8776-655443322110";
const PLAN = {
  question: "Izmišljeno pitanje rada?",
  purposes: [{ nodeId: NODE, purpose: "Izmišljena svrha." }],
  terms: [{ term: "Pojam", definition: "Izmišljena definicija.", kind: "term" as const }],
};
const EMPTY = { question: null, purposes: [], terms: [] };

type Db = Awaited<ReturnType<typeof createTestDatabase>>;

/** The fixtures of db/main/tests and a withActor over this test's transaction. */
async function open(): Promise<{ db: Db; withActor: WithActor }> {
  const db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  const withActor: WithActor = async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(sql: string, args?: readonly unknown[]) {
          const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
  return { db, withActor };
}

/**
 * SRV-PLAN-V1-ZATVORI: the old whole write is closed, so a plan is written at the
 * version just read and answered as the old read answers it (no versions, no dues).
 */
async function writeAtRead(
  plans: WorkPlanStore,
  token: string,
  documentId: string,
  plan: WorkPlanInput,
) {
  const read = await plans.readVersioned(token, documentId);
  if (read.status !== "ok") return read;
  const written = await plans.writeVersioned(token, documentId, plan, read.plan.stateVersion);
  if (written.status !== "ok") return written;
  const { question, purposes, terms, updatedAt } = written.plan;
  return { status: written.status, plan: { question, purposes, terms, updatedAt } };
}

/** The SQLSTATE of a call of the old whole write as the application login makes it. */
async function oldWrite(withActor: WithActor, token: string, question: string | null) {
  try {
    await withActor(token, (tx) =>
      tx.query("SELECT * FROM collaboration.put_work_plan($1, $2, $3::jsonb, $4::jsonb)", [
        WORK,
        question,
        "[]",
        "[]",
      ]),
    );
    return "called";
  } catch (thrown) {
    return (thrown as { code?: unknown }).code;
  }
}

it("keeps the plan of a work for its owner alone, whole, and drops an empty one", async () => {
  const { db, withActor } = await open();
  try {
    const plans = createWorkPlanStore(withActor);

    const none = { question: null, purposes: [], terms: [], updatedAt: null };
    expect(await plans.read(STUDENT, WORK)).toEqual({ status: "ok", plan: none });

    const written = await writeAtRead(plans, STUDENT, WORK, PLAN);
    expect(written).toMatchObject({ status: "ok", plan: PLAN });
    if (written.status !== "ok") throw new Error("not written");
    expect(written.plan.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/u);
    expect(await plans.read(STUDENT, WORK)).toEqual(written);

    // The teacher of the work, another student and no session read and write nothing.
    for (const other of [TEACHER, OTHER_STUDENT]) {
      expect(await plans.read(other, WORK)).toEqual({ status: "not_found" });
      expect(await writeAtRead(plans, other, WORK, { ...PLAN, question: "Tuđe." })).toEqual({
        status: "not_found",
      });
    }
    expect(await plans.read("Z".repeat(43), WORK)).toEqual({ status: "unauthenticated" });
    expect(await plans.read(STUDENT, "doc-nema")).toEqual({ status: "not_found" });
    expect(await plans.read(STUDENT, WORK)).toEqual(written);

    // A block twice, and a term twice (case aside), are refused and change nothing.
    expect(
      await writeAtRead(plans, STUDENT, WORK, {
        ...PLAN,
        purposes: [...PLAN.purposes, { nodeId: NODE.toUpperCase(), purpose: "Druga." }],
      }),
    ).toEqual({ status: "invalid" });
    expect(
      await writeAtRead(plans, STUDENT, WORK, {
        ...PLAN,
        terms: [...PLAN.terms, { term: "POJAM", definition: "Druga.", kind: "term" }],
      }),
    ).toEqual({ status: "invalid" });
    expect(await plans.read(STUDENT, WORK)).toEqual(written);

    // An empty plan is not kept.
    expect(
      await writeAtRead(plans, STUDENT, WORK, { question: null, purposes: [], terms: [] }),
    ).toEqual({
      status: "ok",
      plan: none,
    });
    const rows = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM collaboration.work_plan",
    );
    expect(rows.rows[0]!.n).toBe("0");
  } finally {
    await db.close();
  }
});

it("keeps the aliases of a term, drops an empty list and refuses a name twice (ED-D-POJMOVNIK-SRV)", async () => {
  const { db, withActor } = await open();
  try {
    const plans = createWorkPlanStore(withActor);
    const term = PLAN.terms[0]!;
    const withAliases = { ...PLAN, terms: [{ ...term, aliases: ["Naziv", "Drugi naziv"] }] };
    const written = await writeAtRead(plans, STUDENT, WORK, withAliases);
    expect(written).toMatchObject({ status: "ok", plan: withAliases });
    expect(await plans.read(STUDENT, WORK)).toEqual(written);

    // An alias equal to its term, to another term or to another alias, case aside.
    for (const terms of [
      [{ ...term, aliases: ["POJAM"] }],
      [{ ...term, aliases: ["Naziv", "naziv"] }],
      [
        { ...term, aliases: ["Drugi"] },
        { term: "drugi", definition: "Druga.", kind: "term" as const },
      ],
    ]) {
      expect(await writeAtRead(plans, STUDENT, WORK, { ...PLAN, terms })).toEqual({
        status: "invalid",
      });
    }
    expect(await plans.read(STUDENT, WORK)).toEqual(written);

    // An empty list is kept as none: the term is answered without the field.
    const plain = await writeAtRead(plans, STUDENT, WORK, {
      ...PLAN,
      terms: [{ ...term, aliases: [] }],
    });
    expect(plain).toMatchObject({ status: "ok" });
    if (plain.status !== "ok") throw new Error("not written");
    expect(plain.plan.terms).toEqual([term]);
    const kept = await db.query<{ t: string }>(
      "SELECT terms::text AS t FROM collaboration.work_plan",
    );
    expect(kept.rows[0]!.t).not.toContain("aliases");
  } finally {
    await db.close();
  }
});

/** The evidence of a work: document, revisions, segments and receipts with their hashes. */
async function evidenceOf(db: Db, documentId: string): Promise<string> {
  const { rows } = await db.query<{ digest: string }>(
    `SELECT md5(concat_ws('#',
       (SELECT string_agg(to_jsonb(d)::text, ',') FROM evidence.document d WHERE d.id = $1),
       (SELECT string_agg(to_jsonb(r)::text, ',' ORDER BY r.revision) FROM evidence.document_revision r WHERE r.document_id = $1),
       (SELECT string_agg(to_jsonb(s)::text, ',' ORDER BY s.id) FROM evidence.segment s WHERE s.document_id = $1),
       (SELECT string_agg(to_jsonb(c)::text, ',' ORDER BY c.id) FROM evidence.receipt c
         WHERE c.segment_id IN (SELECT s.id FROM evidence.segment s WHERE s.document_id = $1)))) AS digest`,
    [documentId],
  );
  return rows[0]!.digest;
}

const versionRow = async (db: Db) =>
  (
    await db.query<{ v: string }>(
      `SELECT state_version || '|' || last_cleared_version AS v
         FROM collaboration.work_plan_version WHERE document_id = $1`,
      [WORK],
    )
  ).rows[0]?.v ?? "none";

it("writes the plan only at the version read, and a late write behind an emptying is refused", async () => {
  const { db, withActor } = await open();
  try {
    const plans = createWorkPlanStore(withActor);
    const evidence = await evidenceOf(db, WORK);

    expect(await plans.readVersioned(STUDENT, WORK)).toEqual({
      status: "ok",
      plan: { ...EMPTY, dues: [], updatedAt: null, stateVersion: "0", lastClearedVersion: "0" },
    });
    // Two devices read version 0; the first write wins, the second is a conflict.
    const first = await plans.writeVersioned(STUDENT, WORK, PLAN, "0");
    expect(first).toMatchObject({
      status: "ok",
      plan: { ...PLAN, stateVersion: "1", lastClearedVersion: "0" },
    });
    expect(
      await plans.writeVersioned(STUDENT, WORK, { ...PLAN, question: "Drugi uređaj?" }, "0"),
    ).toEqual({
      status: "conflict",
    });
    expect(await plans.readVersioned(STUDENT, WORK)).toEqual(first);

    // The same from a version that exists.
    const second = await plans.writeVersioned(STUDENT, WORK, { ...PLAN, question: "Drugo?" }, "1");
    expect(second).toMatchObject({ status: "ok", plan: { question: "Drugo?", stateVersion: "2" } });
    expect(await plans.writeVersioned(STUDENT, WORK, { ...PLAN, question: "Kasno?" }, "1")).toEqual(
      {
        status: "conflict",
      },
    );

    // The emptying; a late write from before it is refused, and still behind a new plan.
    expect(await plans.writeVersioned(STUDENT, WORK, EMPTY, "2")).toEqual({
      status: "ok",
      plan: { ...EMPTY, dues: [], updatedAt: null, stateVersion: "3", lastClearedVersion: "3" },
    });
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "2")).toEqual({ status: "conflict" });
    expect(await plans.read(STUDENT, WORK)).toEqual({
      status: "ok",
      plan: { ...EMPTY, updatedAt: null },
    });
    expect(
      await plans.writeVersioned(STUDENT, WORK, { ...PLAN, question: "Novo?" }, "3"),
    ).toMatchObject({
      status: "ok",
      plan: { question: "Novo?", stateVersion: "4", lastClearedVersion: "3" },
    });
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "2")).toEqual({ status: "conflict" });
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "0")).toEqual({ status: "conflict" });

    // Access before the version: another's work is not_found at its own version too.
    for (const other of [TEACHER, OTHER_STUDENT]) {
      expect(await plans.writeVersioned(other, WORK, PLAN, "4")).toEqual({ status: "not_found" });
      expect(await plans.readVersioned(other, WORK)).toEqual({ status: "not_found" });
    }
    expect(await plans.writeVersioned("Z".repeat(43), WORK, PLAN, "4")).toEqual({
      status: "unauthenticated",
    });
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "-1")).toEqual({ status: "invalid" });
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "9223372036854775808")).toEqual({
      status: "invalid",
    });

    // SRV-PLAN-V1-ZATVORI: the old whole write is not the application's any more, for the
    // owner either; refused before it runs, it leaves the plan and its version as they were.
    expect(await oldWrite(withActor, STUDENT, "Staro?")).toBe("42501");
    expect(await oldWrite(withActor, STUDENT, null)).toBe("42501");
    expect(await versionRow(db)).toBe("4|3");
    expect(await plans.read(STUDENT, WORK)).toMatchObject({
      status: "ok",
      plan: { question: "Novo?" },
    });
    // The read and the conditional write are as they were.
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "4")).toMatchObject({
      status: "ok",
      plan: { ...PLAN, stateVersion: "5", lastClearedVersion: "3" },
    });
    expect(await versionRow(db)).toBe("5|3");
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "4")).toEqual({ status: "conflict" });

    // Past 2^53 the version is exact.
    await db.query(
      "UPDATE collaboration.work_plan_version SET state_version = 9007199254740993 WHERE document_id = $1",
      [WORK],
    );
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "9007199254740992")).toEqual({
      status: "conflict",
    });
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "9007199254740993")).toMatchObject({
      status: "ok",
      plan: { stateVersion: "9007199254740994", lastClearedVersion: "3" },
    });

    // The plan is not the document: the evidence of the work is the same.
    expect(await evidenceOf(db, WORK)).toBe(evidence);
  } finally {
    await db.close();
  }
});

it("an error between the version and the plan leaves neither changed", async () => {
  const { db, withActor } = await open();
  try {
    const plans = createWorkPlanStore(withActor);
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "0")).toMatchObject({ status: "ok" });
    // A failure once the version is raised, while the plan row is written.
    await db.exec(`
      CREATE FUNCTION public.it_work_plan_fails() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'injected' USING ERRCODE = 'XX000'; END $$;
      CREATE TRIGGER it_work_plan_fails BEFORE INSERT OR UPDATE OR DELETE ON collaboration.work_plan
        FOR EACH ROW EXECUTE FUNCTION public.it_work_plan_fails();`);
    expect(await plans.writeVersioned(STUDENT, WORK, { ...PLAN, question: "Ne?" }, "1")).toEqual({
      status: "unavailable",
    });
    expect(await plans.writeVersioned(STUDENT, WORK, EMPTY, "1")).toEqual({
      status: "unavailable",
    });
    expect(await oldWrite(withActor, STUDENT, null)).toBe("42501");
    expect(await versionRow(db)).toBe("1|0");
    await db.exec("DROP TRIGGER it_work_plan_fails ON collaboration.work_plan");
    expect(await plans.readVersioned(STUDENT, WORK)).toMatchObject({
      status: "ok",
      plan: { ...PLAN, stateVersion: "1", lastClearedVersion: "0" },
    });
    // The version the device read is still the one to write at.
    expect(await plans.writeVersioned(STUDENT, WORK, EMPTY, "1")).toMatchObject({
      status: "ok",
      plan: { stateVersion: "2", lastClearedVersion: "2" },
    });
  } finally {
    await db.close();
  }
});

// SRV-ED-ROKOVI (20261221550000): the student's own deadlines of the chapters, kept with the plan.
it("keeps the chapter deadlines with the plan, for the owner alone, and a write without them keeps them", async () => {
  const { db, withActor } = await open();
  try {
    const plans = createWorkPlanStore(withActor);
    const DUES = [{ nodeId: NODE, dueOn: "2027-01-15" }];

    // A deadline alone is a plan.
    const first = await plans.writeVersioned(STUDENT, WORK, { ...EMPTY, dues: DUES }, "0");
    expect(first).toMatchObject({
      status: "ok",
      plan: { ...EMPTY, dues: DUES, stateVersion: "1", lastClearedVersion: "0" },
    });
    expect(await plans.readVersioned(STUDENT, WORK)).toEqual(first);
    // Without dues (an older device), they stay, the plan emptied around them too.
    expect(await plans.writeVersioned(STUDENT, WORK, PLAN, "1")).toMatchObject({
      status: "ok",
      plan: { ...PLAN, dues: DUES, stateVersion: "2" },
    });
    expect(await plans.writeVersioned(STUDENT, WORK, EMPTY, "2")).toMatchObject({
      status: "ok",
      plan: { ...EMPTY, dues: DUES },
    });
    expect(await plans.readVersioned(STUDENT, WORK)).toMatchObject({
      status: "ok",
      plan: { ...EMPTY, dues: DUES, stateVersion: "3", lastClearedVersion: "0" },
    });
    // The old read does not carry them.
    const old = await plans.read(STUDENT, WORK);
    expect(old.status === "ok" && "dues" in old.plan).toBe(false);

    // A day that does not exist, and a chapter twice, are invalid and change nothing.
    for (const dues of [
      [{ nodeId: NODE, dueOn: "2027-02-30" }],
      [...DUES, { nodeId: NODE.toUpperCase(), dueOn: "2027-01-16" }],
    ]) {
      expect(await plans.writeVersioned(STUDENT, WORK, { ...EMPTY, dues }, "3")).toEqual({
        status: "invalid",
      });
    }
    // The teacher of the work and another student neither read nor remove them.
    for (const other of [TEACHER, OTHER_STUDENT]) {
      expect(await plans.readVersioned(other, WORK)).toEqual({ status: "not_found" });
      expect(await plans.writeVersioned(other, WORK, { ...EMPTY, dues: [] }, "3")).toEqual({
        status: "not_found",
      });
    }
    // An empty list removes them, and with nothing else the plan is emptied.
    expect(await plans.writeVersioned(STUDENT, WORK, { ...EMPTY, dues: [] }, "3")).toEqual({
      status: "ok",
      plan: { ...EMPTY, dues: [], updatedAt: null, stateVersion: "4", lastClearedVersion: "4" },
    });
  } finally {
    await db.close();
  }
});
