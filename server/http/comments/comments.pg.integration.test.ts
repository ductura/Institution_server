import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { createCommentDelay, createTeacherNotes, type WithActor } from "../../database/index.ts";

import type { CompareResult } from "../../evidence/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkReviewRoutes } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
// These Vitest assertions share the seed data with pgTAP, without using that extension.
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const WORK = "doc-a";
// One letter per person of the shared fixture, in the order of their ids.
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43); // Petra, another institution
const ANCHOR = {
  nodeId: "aaaaaaaa-0000-4000-8000-000000000001",
  quote: "primjer",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 7,
};

it("keeps a draft from the student until it is published, keeps the bank private and records a review", async () => {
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
    const delay = createCommentDelay(withActor);
    const notes = createTeacherNotes(withActor);
    /** What a reader gets from the one comment reading of the work. */
    const visible = async (token: string) =>
      (
        await withActor(token, (tx) =>
          tx.query<{ body: string }>(
            "SELECT body FROM collaboration.list_comments($1) ORDER BY comment_position",
            [WORK],
          ),
        )
      ).rows.map((r) => r.body);

    // D-51: a draft is the author's alone.
    const opened = await delay.createDraft(TEACHER, WORK, "Izmišljena napomena o izvoru.", ANCHOR);
    expect(opened).toMatchObject({ status: "ok" });
    const threadId = "threadId" in opened ? opened.threadId : "";
    expect(await delay.replyDraft(TEACHER, WORK, threadId, "Izmišljen nastavak.")).toMatchObject({
      status: "ok",
    });
    expect(await visible(STUDENT)).toEqual([]);
    expect(await visible(TEACHER)).toEqual([]);
    expect(await delay.listDrafts(TEACHER, WORK)).toMatchObject({
      status: "ok",
      drafts: [{ position: 1 }, { position: 2 }],
    });
    expect(await delay.listDrafts(OTHER_TEACHER, WORK)).toEqual({ status: "ok", drafts: [] });
    expect(await delay.listDrafts(STUDENT, WORK)).toEqual({ status: "not_found" });
    expect(await delay.createDraft(STUDENT, WORK, "Tekst.", ANCHOR)).toEqual({
      status: "not_found",
    });
    expect(await delay.replyDraft(STUDENT, WORK, threadId, "Tekst.")).toEqual({
      status: "not_found",
    });
    expect(await delay.createDraft(TEACHER, WORK, "   ", ANCHOR)).toEqual({ status: "invalid" });

    // Publishing gives both comments at once; the student can then reply.
    expect(await delay.publish(OTHER_TEACHER, WORK)).toEqual({ status: "conflict" });
    expect(await delay.publish(STUDENT, WORK)).toEqual({ status: "not_found" });
    expect(await delay.publish(TEACHER, WORK)).toEqual({ status: "ok", published: 2 });
    expect(await visible(STUDENT)).toEqual([
      "Izmišljena napomena o izvoru.",
      "Izmišljen nastavak.",
    ]);
    expect(await delay.listDrafts(TEACHER, WORK)).toEqual({ status: "ok", drafts: [] });
    expect(await delay.publish(TEACHER, WORK)).toEqual({ status: "conflict" });

    // A discarded draft leaves nothing, not even its thread.
    const second = await delay.createDraft(TEACHER, WORK, "Predomislila sam se.", ANCHOR);
    const secondId = "threadId" in second ? second.threadId : "";
    const drafts = await delay.listDrafts(TEACHER, WORK);
    const commentId = "drafts" in drafts ? drafts.drafts[0]!.commentId : "";
    expect(await delay.discardDraft(OTHER_TEACHER, commentId)).toEqual({ status: "not_found" });
    expect(await delay.discardDraft(TEACHER, commentId)).toEqual({ status: "ok" });
    expect(await delay.discardDraft(TEACHER, commentId)).toEqual({ status: "not_found" });
    expect(
      (
        await db.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM collaboration.comment_thread WHERE id = $1",
          [secondId],
        )
      ).rows[0]!.n,
    ).toBe("0");

    // N-03: the bank belongs to its teacher.
    expect(await notes.createTemplate(TEACHER, "Navedite izvor.", "must")).toMatchObject({
      status: "created",
    });
    expect(await notes.listTemplates(TEACHER)).toMatchObject({
      status: "ok",
      items: [{ body: "Navedite izvor.", kind: "must" }],
    });
    for (const other of [OTHER_TEACHER, STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await notes.listTemplates(other)).toEqual({ status: "ok", items: [] });
    }
    expect(await notes.createTemplate(STUDENT, "Tekst.", "must")).toEqual({
      status: "not_found",
    });

    // SRV-V17-BANK-EDIT: the author edits text, kind and label; no one else can.
    const listed = await notes.listTemplates(TEACHER);
    if (listed.status !== "ok") throw new Error("bank not listed");
    const entryId = listed.items[0]!.templateId;
    expect(listed.items[0]!.label).toBeNull();
    for (const other of [OTHER_TEACHER, STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await notes.updateTemplate(other, entryId, "Tuđe.", "q", "Tuđa", null)).toEqual({
        status: "not_found",
      });
    }
    expect(
      await notes.updateTemplate(TEACHER, entryId, "Dopunite izvor.", "sugg", "Izvor", "citation"),
    ).toEqual({ status: "updated" });
    expect(await notes.listTemplates(TEACHER)).toMatchObject({
      items: [
        {
          templateId: entryId,
          body: "Dopunite izvor.",
          kind: "sugg",
          label: "Izvor",
          category: "citation",
        },
      ],
    });
    expect(await notes.updateTemplate(TEACHER, entryId, "T.", "q", "x".repeat(41), null)).toEqual({
      status: "invalid",
    });
    expect(await notes.updateTemplate(TEACHER, entryId, "T.", "q", null, null)).toEqual({
      status: "updated",
    });
    expect(await notes.listTemplates(TEACHER)).toMatchObject({
      items: [{ label: null, category: null }],
    });

    // ARH-E7: the owner may share an entry with one course they teach. Its other active
    // teachers read it, only the owner changes it, and no student or other institution sees it.
    const COURSE = "00000000-0000-4000-8000-0000000000c1";
    const edit = (token: string, ...sharedCourseId: [(string | null)?]) =>
      notes.updateTemplate(token, entryId, "Dijeljeno.", "sugg", null, null, ...sharedCourseId);
    expect(await notes.createTemplate(TEACHER, "Privatno.", "q")).toMatchObject({
      status: "created",
    });
    expect(await edit(TEACHER, COURSE)).toEqual({ status: "updated" });
    const seenByOther = {
      status: "ok",
      items: [{ templateId: entryId, body: "Dijeljeno.", sharedCourseId: COURSE, mine: false }],
    };
    expect(await notes.listBank(OTHER_TEACHER)).toMatchObject(seenByOther);
    // The list older clients read stays the caller's own.
    expect(await notes.listTemplates(OTHER_TEACHER)).toEqual({ status: "ok", items: [] });
    expect(await notes.listBank(TEACHER)).toMatchObject({
      items: [
        { templateId: entryId, sharedCourseId: COURSE, mine: true },
        { body: "Privatno.", sharedCourseId: null, mine: true },
      ],
    });
    for (const other of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await notes.listBank(other)).toEqual({ status: "ok", items: [] });
    }
    for (const other of [OTHER_TEACHER, STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await edit(other, null)).toEqual({ status: "not_found" });
      expect(await notes.deleteTemplate(other, entryId)).toEqual({ status: "not_found" });
    }
    // A client that does not know the field leaves the sharing as it is; null ends it.
    expect(await edit(TEACHER)).toEqual({ status: "updated" });
    expect(await notes.listBank(OTHER_TEACHER)).toMatchObject(seenByOther);
    expect(await edit(TEACHER, null)).toEqual({ status: "updated" });
    expect(await notes.listBank(OTHER_TEACHER)).toEqual({ status: "ok", items: [] });
    // A course the caller does not teach is refused, and the entry stays private.
    expect(await edit(TEACHER, "00000000-0000-4000-8000-0000000000ff")).toEqual({
      status: "course_not_taught",
    });
    expect(await notes.createTemplate(OTHER_TENANT, "Tuđe.", "q", null, null, COURSE)).toEqual({
      status: "course_not_taught",
    });
    expect(await notes.listBank(OTHER_TEACHER)).toEqual({ status: "ok", items: [] });

    // N-05: the reviewed revision is the teacher's own.
    expect(await delay.markReviewed(TEACHER, WORK)).toEqual({ status: "conflict" });
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      SELECT 'doc-a', institution_id, 1, 0, principal_id, current_content_hash FROM evidence.document WHERE id = 'doc-a';
      RESET ROLE;`);
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      UPDATE evidence.document SET current_revision = 1 WHERE id = 'doc-a';
      RESET ROLE;`);
    expect(await delay.reviewState(TEACHER, WORK)).toEqual({
      status: "ok",
      reviewedRevision: null,
      reviewedAt: null,
      currentRevision: 1,
      submittedRevisions: [],
    });
    const marked = await delay.markReviewed(TEACHER, WORK);
    expect(marked).toMatchObject({ status: "ok", reviewedRevision: 1 });
    const reviewedAt = marked.status === "ok" ? marked.reviewedAt : "none";
    // SRV-V21-REVIEWEDAT: the instant read back is the one the mark stored.
    expect(await delay.reviewState(TEACHER, WORK)).toMatchObject({
      reviewedRevision: 1,
      reviewedAt,
    });
    expect(await delay.reviewState(OTHER_TEACHER, WORK)).toMatchObject({
      reviewedRevision: null,
      reviewedAt: null,
    });
    expect(await delay.reviewState(STUDENT, WORK)).toEqual({ status: "not_found" });
    expect(await delay.markReviewed(STUDENT, WORK)).toEqual({ status: "not_found" });
    expect(await delay.markReviewed("Z".repeat(43), WORK)).toEqual({ status: "unauthenticated" });

    const compare = () =>
      Promise.reject(new Error("an empty or forbidden range must not reach replay"));
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      routes: createWorkReviewRoutes(delay, () => ({ compare, compareStructured: compare })),
    });
    try {
      const url =
        "http://127.0.0.1:" +
        String(server.port) +
        "/api/v1/works/" +
        WORK +
        "/changes-since-review/structured";
      const read = (token: string) =>
        fetch(url, { headers: { cookie: "__Host-ductus_session=" + token } });
      const authorized = await read(TEACHER);
      expect(authorized.status).toBe(200);
      expect(await authorized.json()).toStrictEqual({
        reviewedRevision: 1,
        reviewedAt,
        currentRevision: 1,
        fromRevision: null,
        toRevision: null,
        changed: false,
        blocks: [],
        moves: [],
      });
      const colleague = await read(OTHER_TEACHER);
      expect(colleague.status).toBe(200);
      expect(await colleague.json()).toMatchObject({ reviewedRevision: null, reviewedAt: null });
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await read(token)).status).toBe(404);
      }
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});

it("reads only the owner's submitted range on PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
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
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision
        (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, n, n - 1, d.principal_id, lpad(n::text, 64, 'a')
        FROM evidence.document d CROSS JOIN generate_series(1, 9) n WHERE d.id = 'doc-a';
      UPDATE evidence.document SET current_revision = 9, current_content_hash = lpad('9', 64, 'a')
       WHERE id = 'doc-a';
      INSERT INTO evidence.submission_request
        (institution_id, assignment_id, assignment_version, project_id, document_id,
         principal_id, revision, content_hash, requested_at, attempt)
      SELECT d.institution_id, pg_temp.id('z1'), 2, d.project_id, d.id, d.principal_id,
             records.revision, lpad(records.revision::text, 64, 'a'), now(), records.attempt
        FROM evidence.document d CROSS JOIN (VALUES (2,1), (5,2), (9,3), (5,4)) records(revision,attempt)
       WHERE d.id = 'doc-a';
      RESET ROLE;
    `);
    const record = (at: number) =>
      db.query(
        `
      INSERT INTO evidence.submission
        (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
         revision, artifact_hash, requested_at, due_at, recorded_at)
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version,
             q.revision, q.content_hash, q.requested_at, v.due_at, now()
        FROM evidence.submission_request q
        JOIN institution.assignment_version v ON v.assignment_id = q.assignment_id AND v.version_no = q.assignment_version
       WHERE q.document_id = 'doc-a' AND q.revision = $1
    `,
        [at],
      );

    const blocks = [
      { kind: "paragraph", text: "Prva izmišljena predaja.", change: "removed" },
      { kind: "paragraph", text: "Druga izmišljena predaja.", change: "added" },
    ] as const;
    const compare = vi.fn(
      async (_documentId: string, from: number, to: number): Promise<CompareResult> => {
        if (from !== 2 || to !== 5) throw Error("comparison of the wrong revisions");
        return { status: "ok", from, to, blocks: [...blocks], moves: [] };
      },
    );
    const compareStructured = vi.fn(async () => {
      throw new Error("structured comparison is unavailable on the student route");
    });
    const port = createCommentDelay(withActor);
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      routes: createWorkReviewRoutes(port, () => ({ compare, compareStructured })),
    });
    try {
      const read = (token: string, route = "submitted-round") =>
        fetch(`http://127.0.0.1:${server.port}/api/v1/works/${WORK}/${route}`, {
          headers: { cookie: `__Host-ductus_session=${token}` },
        });
      expect(await (await read(STUDENT)).json()).toEqual({
        fromRevision: null,
        toRevision: null,
        changed: false,
        blocks: [],
      });
      await record(2);
      expect(await (await read(STUDENT)).json()).toEqual({
        fromRevision: null,
        toRevision: 2,
        changed: false,
        blocks: [],
      });
      expect(compare).not.toHaveBeenCalled();

      await record(5);
      const response = await read(STUDENT);
      expect(response.status).toBe(200);
      expect(await response.json()).toStrictEqual({
        fromRevision: 2,
        toRevision: 5,
        changed: true,
        blocks,
      });
      for (const token of [OTHER_STUDENT, OTHER_TENANT, TEACHER]) {
        expect((await read(token)).status).toBe(404);
      }
      expect((await read(STUDENT, "changes-since-review")).status).toBe(404);
      expect(compare).toHaveBeenCalledExactlyOnceWith(WORK, 2, 5);
      expect(compareStructured).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});

it("drafts a general comment with a kind, keeps it from the student until published and then shows both (EDI-R20)", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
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
    const delay = createCommentDelay(withActor);
    const published = async (token: string) =>
      (
        await withActor(token, (tx) =>
          tx.query<{ body: string; kind: string | null; anchor: unknown }>(
            "SELECT body, kind, anchor FROM collaboration.list_comments($1) ORDER BY comment_position",
            [WORK],
          ),
        )
      ).rows;

    const general = await delay.createDraftWithKind(
      TEACHER,
      WORK,
      "Izmišljen opći komentar.",
      null,
      "praise",
    );
    expect(general).toMatchObject({ status: "ok" });
    expect(
      await delay.createDraftWithKind(TEACHER, WORK, "Izmišljena napomena.", ANCHOR, null),
    ).toMatchObject({ status: "ok" });
    // The kind, and a null anchor, are the author's to read while a draft.
    // Two threads written in one instant have no fixed order: compare as sets.
    const listed = await delay.listDrafts(TEACHER, WORK);
    expect(listed).toMatchObject({ status: "ok" });
    expect("drafts" in listed ? listed.drafts : []).toHaveLength(2);
    expect("drafts" in listed ? listed.drafts : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ anchor: null, kind: "praise" }),
        expect.objectContaining({ anchor: ANCHOR, kind: null }),
      ]),
    );
    expect(await published(STUDENT)).toEqual([]);
    // Bad input, and everyone but the teacher of the work, are refused.
    expect(await delay.createDraftWithKind(TEACHER, WORK, "Tekst.", null, "x" as never)).toEqual({
      status: "invalid",
    });
    expect(await delay.createDraftWithKind(TEACHER, WORK, "   ", null, "q")).toEqual({
      status: "invalid",
    });
    for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await delay.createDraftWithKind(token, WORK, "Tekst.", null, "q")).toEqual({
        status: "not_found",
      });
    }
    // Publishing gives the student both, with the kind and the missing anchor.
    expect(await delay.publish(TEACHER, WORK)).toEqual({ status: "ok", published: 2 });
    const seen = await published(STUDENT);
    expect(seen).toHaveLength(2);
    expect(seen).toEqual(
      expect.arrayContaining([
        { body: "Izmišljen opći komentar.", kind: "praise", anchor: null },
        { body: "Izmišljena napomena.", kind: null, anchor: ANCHOR },
      ]),
    );
    expect(await published(OTHER_STUDENT).catch(() => "refused")).toBe("refused");
  } finally {
    await db.close();
  }
});
