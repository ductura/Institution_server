// SRV-ED-KOM-POTVRDA (D47): the route over the migrated database as ductus_app.
// Vesna's published must comment on Ana's doc-a, resolved; the teacher confirms
// it or sends it back, the student owner is 403, everybody else 404, and the
// list of comments shows the confirmation to both sides. Personas of
// institution.inc and evidence-acceptance.inc, all invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createCommentConfirmationRouteFor } from "./confirmation.ts";
import { execute } from "./store.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const WORK = { documentId: "doc-a" };
// Revision 1 of Ana's work, as 231-comment-revision.sql commits it.
const COMMIT_REVISION_1 =
  "pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64)," +
  " repeat('d', 64), repeat('b', 64))";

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

it("confirms and sends back a resolved must comment only for the teacher of the work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const token = async (name: string) =>
    (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
      .token;
  try {
    const withActor = await open(db);
    const [vesna, ana, dora, marko, tomo] = await Promise.all(
      ["vesna", "ana", "dora", "marko", "tomo"].map(token),
    );
    expect(
      (await db.query<{ answer: unknown }>(`SELECT (${COMMIT_REVISION_1}) AS answer`)).rows[0]
        ?.answer,
    ).toBe("reserved");
    const thread = await withActor(vesna!, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "SELECT collaboration.create_comment_draft_v2($1, $2, NULL, 'must') AS id",
        [WORK.documentId, "Izmišljeni obavezni komentar."],
      );
      await tx.query("SELECT collaboration.publish_comments($1)", [WORK.documentId]);
      return rows[0]!.id;
    });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [createCommentConfirmationRouteFor({ withActor })],
    });
    try {
      const post = async (action: string, who: string, body: unknown) =>
        (
          await fetch(`http://127.0.0.1:${server.port}/api/v1/comment-confirmation/${action}`, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              cookie: `__Host-ductus_session=${who}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          })
        ).status;
      const resolve = () => withActor(vesna!, (tx) => execute(tx, "resolve", { threadId: thread }));
      const listed = async (who: string) => {
        const answer = await withActor(who, (tx) => execute(tx, "list", WORK));
        const comments = (answer as { body: { comments: Record<string, unknown>[] } }).body
          .comments;
        return comments.filter((c) => c["threadId"] === thread);
      };

      // Open: nothing waits yet.
      expect(await post("confirm", vesna!, { threadId: thread })).toBe(409);
      expect(await resolve()).toEqual({ status: 204 });
      // Who: the student owner is refused, anybody else does not see the thread.
      expect(await post("confirm", ana!, { threadId: thread })).toBe(403);
      expect(await post("send-back", ana!, { note: null, threadId: thread })).toBe(403);
      for (const other of [dora!, marko!, tomo!]) {
        expect(await post("confirm", other, { threadId: thread })).toBe(404);
        expect(await post("send-back", other, { note: null, threadId: thread })).toBe(404);
      }
      expect(await post("confirm", vesna!, { threadId: crypto.randomUUID() })).toBe(404);
      expect((await listed(ana!)).map((c) => c["confirmed"])).toEqual([false]);

      // Send back with a note: the thread opens again with Vesna's reply.
      expect(
        await post("send-back", vesna!, { note: "Izvor još nije naveden.", threadId: thread }),
      ).toBe(204);
      expect(await listed(ana!)).toMatchObject([
        { position: 1, state: "open", confirmed: false, mandatory: true },
        { position: 2, authorRole: "teacher", body: "Izvor još nije naveden.", state: "open" },
      ]);

      // Resolved again and confirmed: both sides read it, a second step is 409.
      expect(await resolve()).toEqual({ status: 204 });
      expect(await post("confirm", vesna!, { threadId: thread })).toBe(204);
      for (const who of [ana!, vesna!]) {
        expect((await listed(who)).map((c) => c["confirmed"])).toEqual([true, true]);
      }
      expect(await post("confirm", vesna!, { threadId: thread })).toBe(409);
      expect(await post("send-back", vesna!, { note: null, threadId: thread })).toBe(409);

      // Reopening clears the confirmation.
      expect(await withActor(vesna!, (tx) => execute(tx, "reopen", { threadId: thread }))).toEqual({
        status: 204,
      });
      expect((await listed(ana!)).map((c) => c["confirmed"])).toEqual([false, false]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
