// SRV-ED-KOM-VISE-MJESTA (D56): the route over the migrated database as
// ductus_app. Vesna's published thread on Ana's doc-a; the teacher adds
// further places that select their quote in the current text, the student
// owner is 403, everybody else 404, a place that is not in the text is 409 and
// leaves nothing behind, and the list of comments shows the places to both
// sides. Personas of institution.inc and evidence-acceptance.inc, all invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createCommentPlaceRouteFor } from "./place.ts";
import { execute } from "./store.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const SNAPSHOT = `{"nodes":[{"children":[{"marks":[],"text":"Sintetički tekst i drugi primjer","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const WORK = { documentId: "doc-a" };
const HASH = createHash("sha256").update(SNAPSHOT).digest("hex");
const COMMIT_REVISION_1 =
  "SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), $1, repeat('b',64)) AS answer";
const at = (quote: string, start: number, prefix = "", suffix = "") => ({
  nodeId: NODE,
  quote,
  prefix,
  suffix,
  startHint: start,
  endHint: start + quote.length,
});
const FIRST = at("Sintetički", 0);
const SECOND = at("tekst", 11, " ");
const THIRD = at("primjer", 25, "drugi ");

/**
 * institution.inc, evidence-acceptance.inc, and a WithActor as ductus_app. The
 * harness wraps every call in a savepoint of its own, so a step here is not
 * rolled back as a whole; that the route throws on a refused anchor (and the
 * real withActor rolls the place back) is in place.integration.test.ts.
 */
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

it("adds further places to a teacher's thread only for the teacher of the work, checked against the text", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const token = async (name: string) =>
    (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
      .token;
  try {
    const withActor = await open(db);
    const [vesna, ana, dora, marko, tomo] = await Promise.all(
      ["vesna", "ana", "dora", "marko", "tomo"].map(token),
    );
    await withActor(ana!, (tx) =>
      tx.query("SELECT * FROM collaboration.publish_live_state($1, NULL, $2)", [
        WORK.documentId,
        SNAPSHOT,
      ]),
    );
    expect(
      (await db.query<{ answer: unknown }>(COMMIT_REVISION_1, [SNAPSHOT])).rows[0]?.answer,
    ).toBe("reserved");
    const opening = {
      ...WORK,
      body: "Isto vrijedi na više mjesta.",
      anchor: FIRST,
      revision: 1,
      suggestion: "Izmišljeni",
    };
    expect(
      await withActor(vesna!, (tx) => execute(tx, "create", opening, { shared: true, hash: HASH })),
    ).toEqual({ status: 409 });
    const grant = await withActor(ana!, (tx) =>
      tx.query<{ id: string }>(
        "SELECT share_id AS id FROM collaboration.share_work_revision($1, 1, pg_temp.id('vesna'), gen_random_uuid())",
        [WORK.documentId],
      ),
    );
    expect(grant.rows).toEqual([{ id: expect.any(String) }]);
    const created = await withActor(vesna!, (tx) =>
      execute(tx, "create", opening, { shared: true, hash: HASH }),
    );
    expect(created.status).toBe(200);
    // The place route checks its quote against the submitted text.
    const requested = await withActor(ana!, (tx) =>
      tx.query<{ id: string }>(
        "SELECT outcome, submission_request_id AS id FROM app.request_submission($1, 1)",
        [WORK.documentId],
      ),
    );
    expect(requested.rows).toEqual([{ outcome: "requested", id: expect.any(String) }]);
    const recorded = await withActor(ana!, (tx) =>
      tx.query("SELECT outcome FROM app.record_requested_submission($1)", [requested.rows[0]!.id]),
    );
    expect(recorded.rows).toEqual([{ outcome: "recorded" }]);
    const ordinary = await withActor(vesna!, (tx) =>
      execute(tx, "create", {
        ...WORK,
        body: "Izmišljena napomena na predanom radu.",
        anchor: FIRST,
        revision: 1,
      }),
    );
    expect(ordinary.status).toBe(200);
    const ordinaryThread = (ordinary as { body: { id: string } }).body.id;
    const thread = (created as { body: { id: string } }).body.id;
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [createCommentPlaceRouteFor({ withActor })],
    });
    try {
      const post = async (
        who: string,
        anchor: unknown,
        threadId = thread,
        documentId = WORK.documentId,
      ) =>
        (
          await fetch(`http://127.0.0.1:${server.port}/api/v1/comment-places`, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              cookie: `__Host-ductus_session=${who}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ anchor, documentId, threadId }),
          })
        ).status;
      const listed = async (who: string) => {
        const answer = await withActor(who, (tx) => execute(tx, "list", WORK));
        const comments = (answer as { body: { comments: Record<string, unknown>[] } }).body
          .comments;
        return comments.filter((c) => c["threadId"] === thread).map((c) => c["also"]);
      };
      const stored = async () =>
        Number(
          (
            await db.query<{ n: string }>(
              "SELECT count(*) AS n FROM collaboration.comment_thread_place WHERE thread_id = $1",
              [thread],
            )
          ).rows[0]!.n,
        );

      // A student cannot add a place. A named thread's write is available
      // only to its named teacher, including when the student owns the work.
      expect(await post(ana!, SECOND, ordinaryThread)).toBe(403);
      expect(await post(ana!, SECOND)).toBe(404);
      for (const other of [dora!, marko!, tomo!]) expect(await post(other, SECOND)).toBe(404);
      expect(await post(vesna!, SECOND, crypto.randomUUID())).toBe(404);
      expect(await post(vesna!, SECOND, thread, "doc-b")).toBe(404);
      expect(await stored()).toBe(0);

      // Two places, in order; both sides read them on the opening comment.
      expect(await post(vesna!, SECOND)).toBe(204);
      expect(await post(vesna!, THIRD)).toBe(204);
      expect(await post(vesna!, SECOND)).toBe(409);
      expect(await post(vesna!, FIRST)).toBe(409);
      for (const who of [ana!, vesna!]) expect(await listed(who)).toEqual([[SECOND, THIRD]]);

      // A resolved thread takes no place.
      expect(await withActor(vesna!, (tx) => execute(tx, "resolve", { threadId: thread }))).toEqual(
        {
          status: 204,
        },
      );
      expect(await post(vesna!, at("drugi", 19, "i "))).toBe(409);
      expect(await stored()).toBe(2);

      // Open again: the text decides. A quote that is not there is 409, hints
      // that do not span the quote 422 (the place goes with the rolled-back step).
      expect(await withActor(vesna!, (tx) => execute(tx, "reopen", { threadId: thread }))).toEqual({
        status: 204,
      });
      expect(await post(vesna!, at("nacrt", 19, "i "))).toBe(409);
      expect(await post(vesna!, { ...at("drugi", 19, "i "), endHint: 25 })).toBe(422);
      expect(await post(vesna!, at("drugi", 19, "i "))).toBe(204);

      const beforeRevocation = await stored();
      const revoked = await withActor(ana!, (tx) =>
        tx.query("SELECT collaboration.revoke_work_revision_share($1, $2) AS outcome", [
          WORK.documentId,
          grant.rows[0]!.id,
        ]),
      );
      expect(revoked.rows).toEqual([{ outcome: "revoked" }]);
      expect(await post(vesna!, at("i", 17, "tekst ", " drugi"))).toBe(404);
      expect(await stored()).toBe(beforeRevocation);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
