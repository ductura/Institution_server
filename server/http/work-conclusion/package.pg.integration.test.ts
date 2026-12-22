import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkConclusionRoutesFor } from "./index.ts";

// SRV-PREDANO-6 over HTTP on PostgreSQL: the routes of the locked draft, the idempotent
// package and the export together with the RPCs of 20261223630000. The rules themselves are
// pgTAP's (db/main/tests/363-work-conclusion-package.sql). Every person, work and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora
const OTHER_TENANT = "I".repeat(43); // Petra, another institution

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type Draft = { text: string; rev: number | null; updatedAt: string };
type Pkg = {
  id: string;
  version: number;
  text: string;
  publishedAt: string;
  contentSha256: string;
};
type State = { draft: Draft | null; published: Pkg | null };

it("saves, publishes and exports the closing review, over HTTP on PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
      VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000000a',
              '00000000-0000-4000-8000-000000000102', 'teacher', now() - interval '1 day')`);
    // Ana's doc-a is submitted (as 356-work-conclusion.sql); publication needs a submitted work.
    await db.exec(`
      -- The harness runs the whole test in one transaction, so SET LOCAL holds until RESET ROLE.
      -- The due instant is read before the role changes (as 356): the evidence role reads no
      -- institution table.
      CREATE TEMP TABLE due AS
      SELECT due_at AS z1_due FROM institution.assignment_version
       WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
      GRANT SELECT ON due TO PUBLIC;
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
      INSERT INTO evidence.submission_request (
        id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
        revision, content_hash, requested_at
      )
      VALUES ('00000000-0000-4000-8000-000000362e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
      INSERT INTO evidence.submission (
        submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
        artifact_hash, requested_at, due_at, recorded_at
      )
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
             q.content_hash, q.requested_at,
             (SELECT z1_due FROM due),
             q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000362e01';
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createWorkConclusionRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const draftUrl = `${base}/teacher/works/${WORK}/conclusion/draft`;
      const packagesUrl = `${base}/teacher/works/${WORK}/conclusion/packages`;
      const teacherExportUrl = `${base}/teacher/works/${WORK}/conclusion/export`;
      const studentExportUrl = `${base}/works/${WORK}/conclusion/export`;
      const read = (url: string, token: string) =>
        fetch(url, { headers: { cookie: `__Host-ductus_session=${token}` } });
      const write = (method: string, url: string, token: string, body: unknown) =>
        fetch(url, {
          method,
          headers: {
            cookie: `__Host-ductus_session=${token}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const save = (text: string | null, rev: number | null, token = TEACHER) =>
        write("PUT", draftUrl, token, { text, rev });
      const publish = (rev: number, token = TEACHER) => write("POST", packagesUrl, token, { rev });
      const publications = async () =>
        Number(
          (
            await db.query<{ n: string }>(
              "SELECT count(*)::text AS n FROM collaboration.work_conclusion_publication",
            )
          ).rows[0]!.n,
        );

      // Empty state; nothing to export yet.
      const empty = await read(draftUrl, TEACHER);
      expect(empty.status).toBe(200);
      expect(await empty.json()).toEqual({ draft: null, published: null });
      expect((await read(studentExportUrl, STUDENT)).status).toBe(404);
      expect((await read(teacherExportUrl, TEACHER)).status).toBe(404);

      // A first draft: rev null means no draft is held; the rev is a positive integer.
      const text1 = "Izmišljeni završni osvrt.\nDrugi redak.";
      const first = await save(text1, null);
      expect(first.status).toBe(200);
      const firstState = (await first.json()) as State;
      expect(firstState.published).toBeNull();
      expect(firstState.draft?.text).toBe(text1);
      const rev1 = firstState.draft!.rev!;
      expect(Number.isInteger(rev1)).toBe(true);
      expect(rev1).toBeGreaterThan(0);

      // A stale rev is a conflict and changes nothing.
      expect((await save("Tuđa verzija.", rev1 + 1000)).status).toBe(409);
      expect((await save("Opet tuđa.", null)).status).toBe(409);
      const unchanged = (await (await read(draftUrl, TEACHER)).json()) as State;
      expect(unchanged.draft).toMatchObject({ text: text1, rev: rev1 });

      // ARH-C1: only for the submission the teacher was shown; another one writes nothing.
      const live = (
        await db.query<{ id: string }>(
          "SELECT id FROM evidence.submission WHERE submission_request_id = '00000000-0000-4000-8000-000000362e01'",
        )
      ).rows[0]!.id;
      const reviewUrl = `${base}/teacher/works/${WORK}/conclusion/publish/submission`;
      for (const expectedSubmissionId of ["00000000-0000-4000-8000-00000000c1ff", null]) {
        const stale = { rev: rev1, expectedSubmissionId };
        expect((await write("POST", packagesUrl, TEACHER, stale)).status).toBe(409);
        expect((await write("POST", reviewUrl, TEACHER, { expectedSubmissionId })).status).toBe(
          409,
        );
        expect((await write("POST", packagesUrl, STUDENT, stale)).status).toBe(404);
        expect((await write("POST", reviewUrl, STUDENT, { expectedSubmissionId })).status).toBe(
          404,
        );
      }
      expect((await write("POST", reviewUrl, TEACHER, {})).status).toBe(422);
      expect(await publications()).toBe(0);

      // Publishing with the current rev: version 1 with the SHA-256 of the text.
      const made = await publish(rev1);
      expect(made.status).toBe(200);
      const madeBody = (await made.json()) as { draft: Draft; published: Pkg; package: Pkg };
      expect(madeBody.package).toMatchObject({
        version: 1,
        text: text1,
        contentSha256: sha(text1),
      });
      expect(madeBody.published.id).toBe(madeBody.package.id);
      expect(await publications()).toBe(1);

      // The same text for the live submission: the same publication on both bound routes.
      const bound = { expectedSubmissionId: live };
      const review = await write("POST", reviewUrl, TEACHER, bound);
      expect(review.status).toBe(200);
      expect(((await review.json()) as State).published?.text).toBe(text1);
      const boundPackage = await write("POST", packagesUrl, TEACHER, { rev: rev1, ...bound });
      expect(((await boundPackage.json()) as { package: Pkg }).package).toEqual(madeBody.package);
      expect(await publications()).toBe(1);

      // The same publish again: the same package, no new row.
      const again = await publish(rev1);
      expect(again.status).toBe(200);
      expect(((await again.json()) as { package: Pkg }).package).toEqual(madeBody.package);
      expect(await publications()).toBe(1);

      // Ana exports exactly the package, as a file.
      const studentExport = await read(studentExportUrl, STUDENT);
      expect(studentExport.status).toBe(200);
      expect(studentExport.headers.get("content-disposition")).toBe(
        'attachment; filename="zavrsni-osvrt-v1.json"',
      );
      const pkg = madeBody.package;
      expect(await studentExport.json()).toEqual({
        format: "ductura.work-conclusion.v1",
        documentId: WORK,
        packageId: pkg.id,
        version: 1,
        text: text1,
        publishedAt: pkg.publishedAt,
        contentSha256: sha(text1),
      });

      // Another teacher of the work: no draft, the same package, the same export.
      const marko = (await (await read(draftUrl, OTHER_TEACHER)).json()) as State;
      expect(marko.draft).toBeNull();
      expect(marko.published).toEqual(pkg);
      const markoExport = await read(teacherExportUrl, OTHER_TEACHER);
      expect(markoExport.status).toBe(200);
      expect(((await markoExport.json()) as { packageId: string }).packageId).toBe(pkg.id);

      // Edge characters round-trip exactly through save, publish and export (version 2).
      const text2 = "Znakovi { } \\ ~, „navodnici” i 😀 te\ttabulator.";
      const second = await save(text2, rev1);
      expect(second.status).toBe(200);
      const rev2 = ((await second.json()) as State).draft!.rev!;
      expect(rev2).not.toBe(rev1);
      const made2 = (await (await publish(rev2)).json()) as { package: Pkg };
      expect(made2.package).toMatchObject({ version: 2, text: text2, contentSha256: sha(text2) });
      expect(made2.package.id).not.toBe(pkg.id);
      expect(await publications()).toBe(2);
      const exported2 = (await (await read(studentExportUrl, STUDENT)).json()) as Pkg;
      expect(exported2.text).toBe(text2);
      expect(exported2.version).toBe(2);
      expect(exported2.contentSha256).toBe(sha(text2));
      expect(
        await read(studentExportUrl, STUDENT).then((r) => r.headers.get("content-disposition")),
      ).toBe('attachment; filename="zavrsni-osvrt-v2.json"');

      // The teacher's private note, reading progress and newer draft are stored on the same work;
      // the student's answers are still exactly the publication, with nothing of them.
      const privateNote = "Izmišljena privatna bilješka.";
      const newerDraft = "Izmišljeni noviji nacrt.";
      const kept = await withActor(TEACHER, async (tx) => [
        ...(
          await tx.query(
            "SELECT body FROM collaboration.save_private_note($1, '00000000-0000-4000-8000-000000363a01', $2)",
            [WORK, privateNote],
          )
        ).rows,
        ...(
          await tx.query(
            "SELECT node_id AS chapter FROM collaboration.save_reading_progress($1, ARRAY['00000000-0000-4000-8000-000000363a02']::uuid[])",
            [WORK],
          )
        ).rows,
        ...(
          await tx.query(
            "SELECT node_id AS chapter FROM collaboration.save_version_reading_progress($1, 1, ARRAY['00000000-0000-4000-8000-000000363a03']::uuid[])",
            [WORK],
          )
        ).rows,
      ]);
      expect(kept).toEqual([
        { body: privateNote },
        { chapter: "00000000-0000-4000-8000-000000363a02" },
        { chapter: "00000000-0000-4000-8000-000000363a03" },
      ]);
      expect((await save(newerDraft, rev2)).status).toBe(200);
      const review2 = await read(`${base}/works/${WORK}/conclusion`, STUDENT);
      expect(review2.status).toBe(200);
      const published2 = { text: text2, publishedAt: made2.package.publishedAt };
      expect(await review2.json()).toEqual(published2);
      expect(await (await read(studentExportUrl, STUDENT)).json()).toEqual({
        format: "ductura.work-conclusion.v1",
        documentId: WORK,
        packageId: made2.package.id,
        version: 2,
        ...published2,
        contentSha256: sha(text2),
      });

      // Everyone else reads 404.
      for (const token of [OTHER_STUDENT, OTHER_TENANT, OTHER_TEACHER]) {
        expect((await read(studentExportUrl, token)).status).toBe(404);
      }
      expect((await read(draftUrl, STUDENT)).status).toBe(404);
      expect((await read(teacherExportUrl, STUDENT)).status).toBe(404);
      expect((await save("Tuđe.", rev2, STUDENT)).status).toBe(404);
      expect((await read(draftUrl, OTHER_TENANT)).status).toBe(404);
      expect((await read(teacherExportUrl, OTHER_TENANT)).status).toBe(404);
      expect((await save("Tuđe.", null, OTHER_TENANT)).status).toBe(404);
      expect((await publish(rev2, OTHER_TENANT)).status).toBe(404);
      expect((await publish(rev2, STUDENT)).status).toBe(404);
      expect(await publications()).toBe(2);

      // ARH-S9b: one publication per request key; the repeat does not publish a newer draft.
      const requestKey = "00000000-0000-4000-8000-00000000AB01";
      const current = ((await (await read(draftUrl, TEACHER)).json()) as State).draft!.rev!;
      const third = await save("Treći osvrt.", current);
      expect(third.status).toBe(200);
      const rev3 = ((await third.json()) as State).draft!.rev!;
      const keyed = await write("POST", reviewUrl, TEACHER, { ...bound, requestKey });
      expect(keyed.status).toBe(200);
      expect(await publications()).toBe(3);
      expect((await save("Četvrti osvrt.", rev3)).status).toBe(200);
      const repeated = await write("POST", reviewUrl, TEACHER, { ...bound, requestKey });
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toMatchObject({
        draft: { text: "Četvrti osvrt." },
        published: { text: "Treći osvrt." },
      });
      const otherContent = { expectedSubmissionId: null, requestKey };
      expect((await write("POST", reviewUrl, TEACHER, otherContent)).status).toBe(409);
      expect((await write("POST", reviewUrl, STUDENT, { ...bound, requestKey })).status).toBe(404);
      expect(await publications()).toBe(3);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
