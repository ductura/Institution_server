// The teacher source guidance port over the migrated database (SRV-1605): every
// answer of an RPC fits the closed contract of its route, the holder writes and
// a collaborator only reads, and a refusal is an outcome. Fixture people only
// (Vesna holds K1, Marko is a second teacher of K1, Ana is its student).
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { createTeacherSources, createWorkSources } from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const text = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");
// evidence-acceptance.inc includes institution.inc with a psql \ir, which the
// test database does not run: the two are applied one after the other.
const EVIDENCE = text("evidence-acceptance.inc").replace(/^\\ir .*$/mu, "");
// The tokens are one letter per person in the order of their ids (institution.inc).
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const DOC = "doc-a";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const record = {
  id: SOURCE,
  type: "book",
  year: 2024,
  authors: [{ kind: "person", family: "Izmišljenić", given: "Mara" }],
  title: "Kućno kompostiranje",
  place: "Zagreb",
  publisher: "Izmišljena naklada",
};

const bodyOf = (id: string) =>
  ROUTES.find((route) => route.id === id)!.responses.find((response) => response.status === 200)!
    .body!;

it("answers as the closed contracts say, writes only as the holder and refuses the rest", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(text("institution.inc"));
    await db.exec(EVIDENCE);
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    await withActor(VESNA, (tx) =>
      tx.query("SELECT 1 FROM institution.set_course_holder($1::uuid, $2::uuid)", [
        K1,
        "00000000-0000-4000-8000-000000000101",
      ]),
    );
    await db.exec(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ('" +
        K1 +
        "', '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-000000000102', 'teacher')",
    );
    const sources = createTeacherSources(withActor);

    const empty = await sources.guidance(VESNA, DOC);
    expect(empty.status).toBe("ok");
    if (empty.status !== "ok") throw new Error("no guidance");
    expect(Value.Check(bodyOf("teacher.source-guidance.get"), empty.value)).toBe(true);
    expect(empty.value).toMatchObject({ canWrite: true, sources: [], literatureSeenAt: null });
    const collaborator = await sources.guidance(MARKO, DOC);
    expect(collaborator).toMatchObject({ status: "ok", value: { canWrite: false } });
    expect(await sources.guidance(ANA, DOC)).toEqual({ status: "not_found" });
    expect(await sources.guidance(DORA, DOC)).toEqual({ status: "not_found" });

    const saved = await sources.recommend(VESNA, DOC, {
      record,
      requirement: "required",
      doi: "10.1000/izmisljeno-1",
    });
    expect(saved).toMatchObject({
      status: "ok",
      value: { id: SOURCE, requirement: "required", doi: "10.1000/izmisljeno-1", isbn: null },
    });
    if (saved.status !== "ok") throw new Error("not saved");
    expect(Value.Check(bodyOf("teacher.source-recommendation.put"), saved.value)).toBe(true);
    expect(await sources.recommend(MARKO, DOC, { record, requirement: "required" })).toEqual({
      status: "not_found",
    });
    expect(
      await sources.recommend(VESNA, DOC, { record, requirement: "required", doi: "10.1000/ABC" }),
    ).toEqual({ status: "invalid_input" });

    const due = new Date(Date.now() + 86_400_000).toISOString();
    const request = await sources.putProofRequest(VESNA, DOC, SOURCE, {
      instruction: "Priložite stranicu 14.",
      dueAt: due,
    });
    expect(request).toMatchObject({ status: "ok", value: { sourceId: SOURCE, closedAt: null } });
    if (request.status !== "ok") throw new Error("no request");
    expect(Value.Check(bodyOf("teacher.source-proof-request.put"), request.value)).toBe(true);
    expect(
      await sources.putProofRequest(VESNA, DOC, SOURCE, {
        instruction: "Prekasno.",
        dueAt: "2020-01-01T00:00:00.000Z",
      }),
    ).toEqual({ status: "invalid_input" });
    const own = await sources.studentProofRequests(ANA, Z1);
    expect(own).toMatchObject({ status: "ok", value: { proofRequests: [{ sourceId: SOURCE }] } });
    if (own.status !== "ok") throw new Error("student read");
    expect(Value.Check(bodyOf("student.source-proof-requests.get"), own.value)).toBe(true);
    expect(await sources.studentProofRequests(VESNA, Z1)).toEqual({ status: "not_found" });

    const seen = await sources.markLiteratureSeen(VESNA, DOC);
    expect(seen).toMatchObject({ status: "ok" });
    expect(await sources.markLiteratureSeen(MARKO, DOC)).toEqual({ status: "not_found" });

    await withActor(ANA, (tx) =>
      tx.query(
        "SELECT 1 FROM institution.add_source_proof($1::uuid, $2::uuid, '14', NULL, $3::bytea)",
        [Z1, SOURCE, Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
      ),
    );
    const proofs = await sources.proofs(MARKO, DOC, SOURCE);
    expect(proofs).toMatchObject({ status: "ok", value: [{ page: "14", note: null }] });
    if (proofs.status !== "ok") throw new Error("proofs");
    const image = await sources.image(MARKO, DOC, SOURCE, proofs.value[0]!.id);
    expect(image).toMatchObject({ status: "ok" });
    if (image.status !== "ok") throw new Error("image");
    expect(image.value.image.equals(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBe(true);
    expect(await sources.proofs(ANA, DOC, SOURCE)).toEqual({ status: "not_found" });

    const full = await sources.guidance(MARKO, DOC);
    if (full.status !== "ok") throw new Error("guidance");
    expect(Value.Check(bodyOf("teacher.source-guidance.get"), full.value)).toBe(true);
    expect(full.value).toMatchObject({
      sources: [{ proofCount: 1 }],
      proofRequests: [{}],
      literatureSeenAt: expect.any(String),
    });

    // ED-POB-26-SRV: an incomplete source of the student is in the records alone.
    const incomplete = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const kept = await createWorkSources(withActor).importRecord(ANA, {
      assignmentId: Z1,
      record: { id: incomplete, type: "web", title: "Mrežna stranica" },
    });
    expect(kept).toMatchObject({ status: "saved", source: { id: incomplete } });
    for (const [token, writes] of [
      [VESNA, true],
      [MARKO, false],
    ] as const) {
      const records = await sources.guidanceRecords(token, DOC);
      if (records.status !== "ok") throw new Error("records");
      expect(Value.Check(bodyOf("teacher.source-guidance-records.get"), records.value)).toBe(true);
      expect(records.value).toMatchObject({
        canWrite: writes,
        sources: [
          { id: SOURCE, missing: [], requirement: "required", proofCount: 1 },
          { id: incomplete, requirement: null, proofCount: 0 },
        ],
      });
    }
    expect(await sources.guidance(MARKO, DOC)).toEqual(full);
    for (const token of [ANA, DORA])
      expect(await sources.guidanceRecords(token, DOC)).toEqual({ status: "not_found" });

    // ED-FAK-04-SRV: a source of a later type is in the entries alone, and no older call reaches it.
    const studentList = createWorkSources(withActor);
    const added = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const caseLaw = { type: "caseLaw", title: "Izmišljena presuda", caseNumber: "Izm-1/2024" };
    const before = await sources.guidanceRecords(MARKO, DOC);
    const listed = [await studentList.list(ANA, Z1, null), await studentList.listRecords(ANA, Z1)];
    await withActor(ANA, (tx) =>
      tx.query(
        "SELECT 1 FROM institution.save_work_source_entry($1::uuid, $2::jsonb, NULL, NULL, true, true)",
        [Z1, JSON.stringify({ id: added, ...caseLaw })],
      ),
    );
    const entries = await studentList.listEntries(ANA, Z1);
    if (entries.status !== "read") throw new Error("entries");
    const body = { sources: entries.sources };
    expect(Value.Check(bodyOf("student.work-source-entries.get"), body)).toBe(true);
    expect(entries.sources).toMatchObject([
      { id: SOURCE, hasStyleRule: true },
      { id: incomplete, hasStyleRule: true },
      { id: added, record: caseLaw, missing: ["court", "decisionDate"], hasStyleRule: false },
    ]);
    const over = { ...record, id: added };
    expect(await studentList.save(ANA, { assignmentId: Z1, record: over })).toEqual({
      status: "not_found",
    });
    expect(await studentList.saveRecord(ANA, { assignmentId: Z1, record: over })).toEqual({
      status: "not_found",
    });
    expect(await studentList.listEntries(ANA, Z1)).toEqual(entries);
    expect([await studentList.list(ANA, Z1, null), await studentList.listRecords(ANA, Z1)]).toEqual(
      listed,
    );
    expect(await sources.guidanceRecords(MARKO, DOC)).toEqual(before);
    expect(await sources.guidance(MARKO, DOC)).toEqual(full);
    const repeat = { ...record, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", title: caseLaw.title };
    expect(await studentList.importSource(ANA, { assignmentId: Z1, record: repeat })).toEqual({
      status: "duplicate",
      of: added,
      by: "title",
    });
    for (const [token, writes] of [
      [VESNA, true],
      [MARKO, false],
    ] as const) {
      const guided = await sources.guidanceEntries(token, DOC);
      if (guided.status !== "ok") throw new Error("guided");
      expect(Value.Check(bodyOf("teacher.source-guidance-entries.get"), guided.value)).toBe(true);
      expect(guided.value).toMatchObject({
        canWrite: writes,
        sources: [{ id: SOURCE, proofCount: 1 }, { id: incomplete }, { id: added, proofCount: 0 }],
      });
    }
    for (const token of [ANA, DORA])
      expect(await sources.guidanceEntries(token, DOC)).toEqual({ status: "not_found" });
    expect(await studentList.listEntries(VESNA, Z1)).toEqual({ status: "not_found" });
    // The one removal takes a source of every type.
    expect(await studentList.remove(ANA, Z1, added)).toMatchObject({
      status: "removed",
    });
    expect(await studentList.listEntries(ANA, Z1)).toMatchObject({
      sources: [{ id: SOURCE }, { id: incomplete }],
    });

    const course = await sources.putCourseSource(VESNA, K1, {
      record,
      doi: "10.1000/izmisljeno-2",
    });
    expect(course).toMatchObject({ status: "ok", value: { id: SOURCE } });
    if (course.status !== "ok") throw new Error("course");
    expect(Value.Check(bodyOf("teacher.course-literature.put"), course.value)).toBe(true);
    expect(await sources.putCourseSource(MARKO, K1, { record })).toEqual({ status: "not_found" });
    const other = { ...record, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
    expect(
      await sources.putCourseSource(VESNA, K1, { record: other, doi: "10.1000/izmisljeno-2" }),
    ).toEqual({ status: "conflict" });
    for (const [token, writes] of [
      [VESNA, true],
      [MARKO, false],
      [ANA, false],
    ] as const) {
      const read = await sources.courseLiterature(token, K1);
      expect(read).toMatchObject({ status: "ok", value: { canWrite: writes } });
      if (read.status !== "ok") throw new Error("literature");
      expect(Value.Check(bodyOf("teacher.course-literature.get"), read.value)).toBe(true);
    }
    expect(await sources.courseLiterature(DORA, "00000000-0000-4000-8000-0000000000c3")).toEqual({
      status: "not_found",
    });
    expect(await sources.deleteCourseSource(MARKO, K1, SOURCE)).toEqual({ status: "not_found" });
    expect(await sources.deleteCourseSource(VESNA, K1, SOURCE)).toEqual({
      status: "ok",
      value: true,
    });

    expect(await sources.unrecommend(MARKO, DOC, SOURCE)).toEqual({ status: "not_found" });
    expect(await sources.unrecommend(VESNA, DOC, SOURCE)).toEqual({ status: "ok", value: true });
    expect(await sources.unrecommend(VESNA, DOC, SOURCE)).toEqual({ status: "ok", value: false });
    expect(await sources.guidance("Z".repeat(43), DOC)).toEqual({ status: "unauthorized" });
  } finally {
    await db.close();
  }
});
