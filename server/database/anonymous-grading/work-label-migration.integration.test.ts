// The work labels that migration 20261227300000 gives to works begun before it: each work of an
// assignment whose latest event is `enabled` gets one label of that event, and no other work gets
// any. Every person and id is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";

const DB = new URL("../../../db/main/", import.meta.url);
const [UP = "", DOWN = ""] = readFileSync(
  new URL("migrations/20261227300000_anonymous_work_label.sql", DB),
  "utf8",
).split(/^-- migrate:down$/mu);
const PEOPLE = readFileSync(new URL("tests/fixtures/institution.inc", DB), "utf8").replace(
  /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
  "",
);

const event = (assignment: string, kind: "enabled" | "disabled") =>
  `INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
   SELECT a.institution_id, a.id, '${kind}', pg_temp.id('vesna')
     FROM institution.assignment a WHERE a.id = pg_temp.id('${assignment}');`;
const HASH = "a".repeat(64);
const work = (assignment: string, student: string, id: string) => `
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  SELECT 'project-${id}', a.institution_id, a.id, pg_temp.id('${student}')
    FROM institution.assignment a WHERE a.id = pg_temp.id('${assignment}');
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  SELECT '${id}', p.institution_id, p.id, p.principal_id, '${HASH}'
    FROM evidence.project p WHERE p.id = 'project-${id}';
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  SELECT d.id, d.institution_id, 0, d.principal_id, '${HASH}' FROM evidence.document d WHERE d.id = '${id}';`;
// One row per label; `latest` says it belongs to the last event of its assignment.
const LABELS = `
  SELECT l.document_id AS work, l.label,
         l.event_id = (SELECT max(e.id) FROM collaboration.anonymous_grading_event e
                        WHERE e.assignment_id = l.assignment_id) AS latest
  FROM collaboration.anonymous_work_label l
  ORDER BY l.document_id, l.event_id`;

type Row = { readonly work: string; readonly label: string; readonly latest: boolean };

it("gives every work of a hidden assignment begun before the migration one label", async () => {
  const db = await createTestDatabase("main");
  try {
    await db.exec(PEOPLE);
    await db.exec(`BEGIN; ${DOWN} COMMIT;`);
    await db.exec(`BEGIN; SET CONSTRAINTS ALL DEFERRED;
      ${work("z1", "ana", "work-ana")} ${work("z1", "dora", "work-dora")} ${work("z2", "ana", "work-z2")} COMMIT;`);
    await db.exec(event("z1", "enabled") + event("z1", "disabled") + event("z1", "enabled"));
    await db.exec(event("z2", "enabled") + event("z2", "disabled"));
    await db.exec(`BEGIN; ${UP} COMMIT;`);
    const { rows: before } = await db.query<Row>(LABELS);
    expect(before).toMatchObject([
      { work: "work-ana", latest: true },
      { work: "work-dora", latest: true },
    ]);

    await db.exec(event("z1", "disabled") + event("z1", "enabled"));
    const { rows: after } = await db.query<Row>(LABELS);
    expect(after.map(({ work: id, latest }) => [id, latest])).toEqual([
      ["work-ana", false],
      ["work-ana", true],
      ["work-dora", false],
      ["work-dora", true],
    ]);
    expect(new Set(after.map(({ label }) => label)).size).toBe(4);
  } finally {
    await db.close();
  }
  // Every migration is applied to an empty database first.
}, 60_000);
