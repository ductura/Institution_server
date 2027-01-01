// ED-NOV-05-SRV over the real tables, their rights and real records of works of
// document v5: the student reads the places of their own two works; the teacher,
// another student and another institution read the 404 of a missing work, also
// for the works of the student; and no answer holds a share or a grade.
// Invented data only (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { buildV5Work, v5ParagraphId } from "../../../test-support/v5-work/index.ts";
import { createActorReader, type WithActor } from "../../database/index.ts";
import { InMemoryEvidencePayloadStore } from "../../external/storage/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createOwnReuseRouteFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);
const SHARED =
  "Uzorak obuhvaća sto dvadeset studenata druge godine koji su upitnik ispunili tijekom zimskog semestra";
const OWN =
  "Rasprava pokazuje da su rezultati u skladu s očekivanjima koja su postavljena na početku rada";
const WORKS = {
  // The student's new work, their submitted one, and another student's submitted one.
  a: ["Uvod.", `Kako je opisano: ${SHARED}.`, OWN],
  e: ["Raniji uvod.", `${SHARED}.`],
  d: ["Tuđi uvod.", OWN],
};

it("gives the student the places of their own works only, and no one else anything", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let close: (() => Promise<void>) | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    // Ana studies K2 too and has doc-e there; Dora has doc-d.
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('ana'), 'student');
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      VALUES (pg_temp.id('z2'), 1, pg_temp.id('ana'), pg_temp.id('fak_a')),
             (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
        ('project-e', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana')),
        ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
        ('doc-e', pg_temp.id('fak_a'), 'project-e', pg_temp.id('ana'), pg_temp.h('a')),
        ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('a'));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
        ('doc-e', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('a')),
        ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('a'));
      INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes)
      VALUES ('pkg-e', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-e', 'project-e', pg_temp.id('ana'), 'standard-v1', 2097152),
             ('pkg-d', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-d', 'project-d', pg_temp.id('dora'), 'standard-v1', 2097152);
      SET CONSTRAINTS ALL IMMEDIATE;
      SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
      RESET ROLE;
    `);
    const { rows: ids } = await db.query<{ institution: string }>(
      "SELECT pg_temp.id('fak_a')::text AS institution",
    );
    const store = new InMemoryEvidencePayloadStore();
    const letters = ["a", "b", "c", "d"];
    for (const [key, paragraphs] of Object.entries(WORKS)) {
      const work = await buildV5Work(`doc-${key}`, paragraphs);
      for (const [index, canonicalPayload] of work.segments.entries()) {
        const segmentHash = work.hashes[index]!;
        const { rows } = await db.query<{ outcome: string }>(
          `SELECT pg_temp.call($1, $2, $3,
             pg_temp.descriptor(p_package => $2, p_document => $4, p_segment => $3,
               p_sequence_from => $5::integer, p_sequence_to => $5::integer, p_hash => $6,
               p_predecessor => $7),
             $5::integer - 1, repeat($8, 64), repeat($9, 64), $6) AS outcome`,
          [
            key === "d" ? "dora" : "ana",
            `pkg-${key}`,
            `segment-${key}-${index + 1}`,
            `doc-${key}`,
            index + 1,
            segmentHash,
            work.hashes[index - 1] ?? null,
            letters[index],
            letters[index + 1],
          ],
        );
        expect(rows[0]?.outcome).toBe("reserved");
        await store.putImmutable({
          institutionId: ids[0]!.institution,
          evidencePackageId: `pkg-${key}`,
          segmentHash,
          canonicalPayload,
        });
      }
    }
    for (const [who, work] of [
      ["ana", "doc-e"],
      ["dora", "doc-d"],
    ] as const) {
      const { rows } = await db.query<{ requested: string; recorded: string }>(
        `SELECT pg_temp.ask($1, format('SELECT outcome FROM app.request_submission(%L, 2)', $2::text)) AS requested`,
        [who, work],
      );
      expect(rows[0]?.requested).toBe("requested");
      const recorded = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask($1, format('SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request WHERE document_id = %L), %L)',
           $2::text, pg_temp.h('c'))) AS outcome`,
        [who, work],
      );
      expect(recorded.rows[0]?.outcome).toBe("recorded");
    }

    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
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
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      routes: [
        createOwnReuseRouteFor(
          { withActor, actorReader: createActorReader(withActor) },
          { payloads: store },
        ),
      ],
    });
    close = () => running.close();
    const get = (token: string | null, work: string, earlier: string) =>
      fetch(`http://127.0.0.1:${running.port}/api/v1/student/works/${work}/own-reuse/${earlier}`, {
        headers: token === null ? {} : { cookie: `__Host-ductus_session=${token}` },
      });

    const own = await get(STUDENT, "doc-a", "doc-e");
    expect(own.status).toBe(200);
    const text = await own.text();
    expect(JSON.parse(text)).toEqual({
      more: false,
      places: [
        {
          current: { block: 1, start: 17, end: 17 + SHARED.length, blockId: v5ParagraphId(2) },
          earlier: { block: 1, start: 0, end: SHARED.length, blockId: v5ParagraphId(2) },
          text: SHARED,
        },
      ],
    });
    expect(text).not.toMatch(/%|percent|share|ratio|score|postot|plagij/iu);

    // The work of another student, though it repeats the same words, reads as a missing one.
    const missing = await get(STUDENT, "doc-a", "doc-nema");
    expect(missing.status).toBe(404);
    for (const [token, work, earlier] of [
      [STUDENT, "doc-a", "doc-d"],
      [STUDENT, "doc-d", "doc-e"],
      [STUDENT, "doc-e", "doc-a"],
      [STUDENT, "doc-e", "doc-e"],
      [TEACHER, "doc-a", "doc-e"],
      [OTHER_STUDENT, "doc-a", "doc-e"],
      [OTHER_STUDENT, "doc-a", "doc-d"],
      [OTHER_TENANT, "doc-a", "doc-e"],
    ] as const) {
      const answer = await get(token, work, earlier);
      expect([token[0], work, earlier, answer.status]).toEqual([token[0], work, earlier, 404]);
      expect(await answer.json()).toMatchObject({ code: "not_found" });
    }
    expect((await get(null, "doc-a", "doc-e")).status).toBe(401);
  } finally {
    await close?.();
    await db.close();
  }
});
