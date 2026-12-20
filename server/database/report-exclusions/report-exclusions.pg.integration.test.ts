// IZVJ-UKLONI-IZVOR-SRV: the port of a teacher's exclusions of items of a work's
// report over the migrated database (20261225560000). The teacher of the course
// excludes a range of origin with a reason and restores it; the student who owns
// the work reads exactly the same record; the owner never writes; another
// student reads nothing; the ranges themselves stay as recorded. Fixture people
// and invented texts only.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createReportExclusions } from "./index.ts";

const INSTITUTION_FIXTURE = new URL(
  "../../../db/main/tests/fixtures/institution.inc",
  import.meta.url,
);
// The tokens of the fixture: one letter per person, in the order of their ids.
const VESNA = "A".repeat(43);
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const DOC = "doc-izvjestaj-a";
const BLOCK = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";

// A work of Ana in K1 (assignment z1) with a saved revision 1.
const WORK = `
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-izvjestaj-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('${DOC}', pg_temp.id('fak_a'), 'project-izvjestaj-a', pg_temp.id('ana'), repeat('a', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('${DOC}', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('a', 64)),
  ('${DOC}', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), repeat('b', 64));
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
`;

it("excludes and restores an item as the teacher; the student reads the same record", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(INSTITUTION_FIXTURE, "utf8"));
    await db.exec(WORK);
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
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
    const segments = [
      { blockId: BLOCK, start: 0, end: 40, kind: "pasted_unknown" },
      { blockId: BLOCK, start: 40, end: 90, kind: "typed" },
    ];
    await withActor(ANA, (tx) =>
      tx.query("SELECT app.work_origin_segments_record($1, 1, $2::jsonb, NULL, NULL)", [
        DOC,
        JSON.stringify(segments),
      ]),
    );

    const port = createReportExclusions(withActor);
    const target = {
      kind: "origin_segment",
      revision: 1,
      blockId: BLOCK,
      start: 0,
      end: 40,
    } as const;
    const input = { target, reason: "assignment_template", text: "Predložak zadatka." } as const;

    expect(await port.list(ANA, DOC)).toEqual({ status: "ok", exclusions: [] });
    expect(await port.exclude(ANA, DOC, input)).toEqual({ status: "not_found" });
    expect(await port.exclude(DORA, DOC, input)).toEqual({ status: "not_found" });
    expect(await port.exclude(VESNA, DOC, { ...input, target: { ...target, end: 41 } })).toEqual({
      status: "not_found",
    });

    const excluded = await port.exclude(VESNA, DOC, input);
    expect(excluded).toMatchObject({
      status: "ok",
      exclusion: {
        target,
        reason: "assignment_template",
        text: "Predložak zadatka.",
        excludedBy: { name: null, role: "teacher" },
        restoration: null,
      },
    });
    if (excluded.status !== "ok") throw new Error("the exclusion was not made");
    expect(await port.exclude(VESNA, DOC, input)).toEqual({ status: "conflict" });

    const studentView = await port.list(ANA, DOC);
    expect(studentView).toEqual(await port.list(VESNA, DOC));
    expect(studentView).toEqual({ status: "ok", exclusions: [excluded.exclusion] });
    expect(await port.list(DORA, DOC)).toEqual({ status: "not_found" });

    const id = excluded.exclusion.exclusionId;
    expect(await port.restore(ANA, DOC, id, "Vraćam.")).toEqual({ status: "not_found" });
    expect(await port.restore(VESNA, DOC, id, " ")).toEqual({ status: "invalid" });
    const restored = await port.restore(VESNA, DOC, id, "Ipak nije predložak.");
    expect(restored).toMatchObject({
      status: "ok",
      exclusion: {
        exclusionId: id,
        restoration: { text: "Ipak nije predložak.", restoredBy: { name: null, role: "teacher" } },
      },
    });
    expect(await port.restore(VESNA, DOC, id, "Opet.")).toEqual({ status: "conflict" });
    expect(await port.list(ANA, DOC)).toMatchObject({
      status: "ok",
      exclusions: [{ exclusionId: id, restoration: { text: "Ipak nije predložak." } }],
    });

    // The report itself is unchanged.
    const ranges = await withActor(VESNA, (tx) =>
      tx.query<{ start: number; end: number; kind: string }>(
        'SELECT start_at AS "start", end_at AS "end", kind FROM app.work_origin_segments($1, NULL)',
        [DOC],
      ),
    );
    expect(ranges.rows).toEqual([
      { start: 0, end: 40, kind: "pasted_unknown" },
      { start: 40, end: 90, kind: "typed" },
    ]);
  } finally {
    await db.close();
  }
});
