import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createCommentDelay, createTeacherNotes, type WithActor } from "../../database/index.ts";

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
      expect(await notes.updateTemplate(other, entryId, "Tuđe.", "q", "Tuđa")).toEqual({
        status: "not_found",
      });
    }
    expect(
      await notes.updateTemplate(TEACHER, entryId, "Dopunite izvor.", "sugg", "Izvor"),
    ).toEqual({ status: "updated" });
    expect(await notes.listTemplates(TEACHER)).toMatchObject({
      items: [{ templateId: entryId, body: "Dopunite izvor.", kind: "sugg", label: "Izvor" }],
    });
    expect(await notes.updateTemplate(TEACHER, entryId, "T.", "q", "x".repeat(41))).toEqual({
      status: "invalid",
    });
    expect(await notes.updateTemplate(TEACHER, entryId, "T.", "q", null)).toEqual({
      status: "updated",
    });
    expect(await notes.listTemplates(TEACHER)).toMatchObject({ items: [{ label: null }] });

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
      currentRevision: 1,
      submittedRevisions: [],
    });
    expect(await delay.markReviewed(TEACHER, WORK)).toMatchObject({
      status: "ok",
      reviewedRevision: 1,
    });
    expect(await delay.reviewState(TEACHER, WORK)).toMatchObject({ reviewedRevision: 1 });
    expect(await delay.reviewState(OTHER_TEACHER, WORK)).toMatchObject({ reviewedRevision: null });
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
        currentRevision: 1,
        fromRevision: null,
        toRevision: null,
        changed: false,
        blocks: [],
        moves: [],
      });
      const colleague = await read(OTHER_TEACHER);
      expect(colleague.status).toBe(200);
      expect(await colleague.json()).toMatchObject({ reviewedRevision: null });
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
