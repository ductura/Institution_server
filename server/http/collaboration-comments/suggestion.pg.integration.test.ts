// ED-D-PRIJEDLOG-SRV (20261221710000): a comment with a suggestion over the
// comments route and the migrated database as ductus_app. Vesna, the teacher
// of Ana's doc-a, opens a thread with a suggestion for its quote: the thread
// and the suggestion are written together and linked, the list shows the
// suggestion pending and, after Ana decides, its state. Ana is 403, a text
// equal to the quote is 422 and a submitted work ZD409, each without a thread.
// Personas of institution.inc and evidence-acceptance.inc, all invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createCollaborationCommentsRouteFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const SNAPSHOT = `{"nodes":[{"children":[{"marks":[],"text":"Sintetički tekst i drugi primjer","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const DOCUMENT = "doc-a";
const HASH = createHash("sha256").update(SNAPSHOT).digest("hex");
const COMMIT_REVISION_1 =
  "SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), $1, repeat('b',64)) AS answer";
const ANCHOR = {
  nodeId: NODE,
  quote: "tekst",
  prefix: "Sintetički ",
  suffix: " i",
  startHint: 11,
  endHint: 16,
};

/** institution.inc, evidence-acceptance.inc, and a WithActor as ductus_app (as place.pg). */
async function open(db: TestDatabase): Promise<WithActor> {
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  return async (token, run) => {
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
}

it("writes a teacher's thread and its suggestion together and lists the decision", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const token = async (name: string) =>
    (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
      .token;
  try {
    const withActor = await open(db);
    const [vesna, ana] = await Promise.all(["vesna", "ana"].map(token));
    await withActor(ana!, (tx) =>
      tx.query("SELECT * FROM collaboration.publish_live_state($1, NULL, $2)", [
        DOCUMENT,
        SNAPSHOT,
      ]),
    );
    expect(
      (await db.query<{ answer: unknown }>(COMMIT_REVISION_1, [SNAPSHOT])).rows[0]?.answer,
    ).toBe("reserved");
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [createCollaborationCommentsRouteFor({ withActor })],
    });
    try {
      const post = async (who: string, action: string, body: unknown, shared = false) => {
        const answer = await fetch(`http://127.0.0.1:${server.port}/api/v1/comments/${action}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            cookie: `__Host-ductus_session=${who}`,
            "content-type": "application/json",
            ...(shared ? { "ductus-shown-state": `shared:${HASH}` } : {}),
          },
          body: JSON.stringify(body),
        });
        return { status: answer.status, json: answer.status === 200 ? await answer.json() : null };
      };
      const create = (who: string, suggestion: string, shared = false) =>
        post(
          who,
          "create",
          {
            documentId: DOCUMENT,
            body: "Predlažem drugu riječ.",
            anchor: ANCHOR,
            revision: 1,
            suggestion,
          },
          shared,
        );
      const stored = async () =>
        (
          await db.query<{ n: string }>(
            `SELECT (SELECT count(*) FROM collaboration.comment_thread WHERE document_id = $1) || '|' ||
                    (SELECT count(*) FROM collaboration.suggestion WHERE document_id = $1) AS n`,
            [DOCUMENT],
          )
        ).rows[0]!.n;
      const suggestionsOf = async (who: string) => {
        const { status, json } = await post(who, "list", { documentId: DOCUMENT });
        expect(status).toBe(200);
        return (json as { comments: Record<string, unknown>[] }).comments.map(
          (c) => c["suggestion"],
        );
      };

      // The student owner may not suggest; a text equal to the quote is not a
      // suggestion. Neither leaves a thread behind.
      expect((await create(ana!, "riječ")).status).toBe(403);
      expect((await create(vesna!, "sadržaj", true)).status).toBe(409);
      expect(await stored()).toBe("0|0");
      const grant = await withActor(ana!, (tx) =>
        tx.query(
          "SELECT revision::int FROM collaboration.share_work_revision($1, 1, pg_temp.id('vesna'), gen_random_uuid())",
          [DOCUMENT],
        ),
      );
      expect(grant.rows).toEqual([{ revision: 1 }]);
      expect((await create(vesna!, "tekst", true)).status).toBe(422);

      // The thread and its suggestion, linked, on the live state the anchor was checked on.
      const created = await create(vesna!, "sadržaj", true);
      expect(created.status).toBe(200);
      const thread = (created.json as { id: string }).id;
      const linked = (
        await db.query<{ id: string; text: string; state: string; anchor: unknown; hash: boolean }>(
          `SELECT s.id::text, s.text, s.state, s.anchor,
                  s.base_hash = (SELECT content_hash FROM collaboration.live_state WHERE document_id = $2) AS hash
             FROM collaboration.suggestion s WHERE s.thread_id = $1`,
          [thread, DOCUMENT],
        )
      ).rows;
      expect(linked).toEqual([
        { id: expect.any(String), text: "sadržaj", state: "pending", anchor: ANCHOR, hash: true },
      ]);
      const suggestionId = linked[0]!.id;
      expect(await stored()).toBe("1|1");

      // Both sides list it pending on the opening comment; a reply has none.
      expect((await post(ana!, "reply", { threadId: thread, body: "Razmislit ću." })).status).toBe(
        200,
      );
      for (const who of [vesna!, ana!]) {
        expect(await suggestionsOf(who)).toEqual([
          { suggestionId, text: "sadržaj", state: "pending" },
          null,
        ]);
      }

      // Ana rejects it; the list keeps it with its state.
      await withActor(ana!, (tx) =>
        tx.query("SELECT count(*) FROM collaboration.decide_suggestion($1::uuid, 'reject')", [
          suggestionId,
        ]),
      );
      expect(await suggestionsOf(vesna!)).toEqual([
        { suggestionId, text: "sadržaj", state: "rejected" },
        null,
      ]);

      // A teacher can attach the same kind to a published comment as to a
      // draft, with or without a quote. A refusal leaves no partial writes.
      const typed = {
        documentId: DOCUMENT,
        body: "Navedi izvor.",
        revision: 1,
        anchor: null,
        kind: "must",
      };
      expect((await post(ana!, "create", typed)).status).toBe(403);
      expect((await post(vesna!, "create", { ...typed, revision: 9 })).status).toBe(422);
      expect(
        (await post(vesna!, "create", { ...typed, anchor: ANCHOR, suggestion: ANCHOR.quote }, true))
          .status,
      ).toBe(422);
      expect(await stored()).toBe("1|1");
      const suggested = await post(
        vesna!,
        "create",
        {
          ...typed,
          kind: "sugg",
          anchor: ANCHOR,
          suggestion: "odlomak",
        },
        true,
      );
      expect(suggested.status).toBe(200);
      const suggestedThreadId = (suggested.json as { id: string }).id;

      const requested = await withActor(ana!, (tx) =>
        tx.query<{ id: string }>(
          "SELECT outcome, submission_request_id AS id FROM app.request_submission($1, 1)",
          [DOCUMENT],
        ),
      );
      expect(requested.rows).toEqual([{ outcome: "requested", id: expect.any(String) }]);
      const recorded = await withActor(ana!, (tx) =>
        tx.query("SELECT outcome FROM app.record_requested_submission($1)", [
          requested.rows[0]!.id,
        ]),
      );
      expect(recorded.rows).toEqual([{ outcome: "recorded" }]);

      for (const fields of [
        { kind: "must" },
        { kind: "q", anchor: ANCHOR },
        { kind: "praise", anchor: ANCHOR },
        { kind: "sugg", anchor: ANCHOR, suggestion: "odlomak" },
      ]) {
        let threadId = suggestedThreadId;
        if (!fields.suggestion) {
          const createdTyped = await post(vesna!, "create", { ...typed, ...fields });
          expect(createdTyped.status).toBe(200);
          threadId = (createdTyped.json as { id: string }).id;
        }
        expect((await post(ana!, "reply", { threadId, body: "Hvala." })).status).toBe(200);
        for (const who of [vesna!, ana!]) {
          const result = await post(who, "list", { documentId: DOCUMENT });
          expect(result.status).toBe(200);
          const comments = (result.json as { comments: Record<string, unknown>[] }).comments;
          expect(comments.filter((c) => c.threadId === threadId)).toMatchObject([
            {
              kind: fields.kind,
              revision: 1,
              mandatory: fields.kind === "must",
              anchor: fields.anchor ?? null,
              suggestion: fields.suggestion ? { text: fields.suggestion, state: "pending" } : null,
            },
            { kind: null, revision: 1, mandatory: false, suggestion: null },
          ]);
        }
      }
      expect(await stored()).toBe("5|2");

      // A submitted work takes no suggestion and keeps no thread of the attempt.
      expect((await create(vesna!, "nacrt", true)).status).toBe(409);
      await expect(
        withActor(vesna!, (tx) =>
          tx.query(
            "SELECT collaboration.create_shared_suggestion_comment($1, $2, $3::jsonb, 1, $4, $5, NULL) AS id",
            [DOCUMENT, "Predlažem drugu riječ.", JSON.stringify(ANCHOR), "nacrt", HASH],
          ),
        ),
      ).rejects.toMatchObject({ code: "ZD409" });
      expect(await stored()).toBe("5|2");
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
