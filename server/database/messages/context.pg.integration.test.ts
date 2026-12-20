// PAR-POR-KONTEKST-SRV (migration 20261226210000): a conversation about a course or a work, through
// the messages port, on real PostgreSQL. Every member must have a relation to the context; a member
// without one, an unknown course or work and another institution's read the same answer as an
// unknown account, and nothing is written. The list carries the context. Personas of
// db/main/tests/fixtures/institution.inc; Ana's work on Z1 is added here. Synthetic data only.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createMessagesPort, type ConversationContext } from "./index.ts";

const FIXTURE = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const UNKNOWN = "00000000-0000-4000-8000-0000004120ff";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const WORK = "doc-ctx-ana-pg";
const draft = (participantIds: readonly string[], context: ConversationContext | null) => ({
  participantIds,
  title: null,
  body: "Izmišljeno: pitanje o seminaru.",
  context,
});

it("a conversation names a course or work every member is related to; else an unknown account", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(FIXTURE);
    await db.exec(`INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
        VALUES ('project-ctx-ana-pg', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
        VALUES ('${WORK}', pg_temp.id('fak_a'), 'project-ctx-ana-pg', pg_temp.id('ana'), repeat('a', 64));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
        VALUES ('${WORK}', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64));`);
    const one = async (sql: string) => (await db.query<{ v: string }>(sql)).rows[0]!.v;
    const token = (name: string) => one(`SELECT token AS v FROM tok WHERE name = '${name}'`);
    const id = (name: string) => one(`SELECT id::text AS v FROM person WHERE name = '${name}'`);
    const count = async () =>
      one(`SELECT format('%s/%s', (SELECT count(*) FROM institution.conversation),
             (SELECT count(*) FROM institution.conversation_message)) AS v`);
    const withActor: WithActor = (actorToken, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [actorToken]);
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
      });
    const messages = createMessagesPort(withActor);
    const [ana, vesna, dora, boris] = await Promise.all(["ana", "vesna", "dora", "boris"].map(id));
    const as = Object.fromEntries(
      await Promise.all(
        ["ana", "vesna", "dora", "marko"].map(async (name) => [name, await token(name)] as const),
      ),
    );
    const course: ConversationContext = { kind: "course", courseId: K1 };
    const work: ConversationContext = { kind: "work", workId: WORK };

    // Refusals read as an unknown account and write nothing.
    const unknown = await messages.start(as.ana!, draft([UNKNOWN], null));
    expect(unknown).toEqual({ status: "not_found" });
    const before = await count();
    for (const [sender, others, context] of [
      ["ana", [boris!], course], // Boris is not in K1
      ["marko", [dora!], course], // nor is Marko
      ["ana", [dora!], { kind: "course", courseId: K3 }], // another institution's course
      ["ana", [dora!], { kind: "course", courseId: UNKNOWN }],
      ["ana", [dora!], work], // a fellow student is no relation to Ana's work
      ["dora", [vesna!], work],
      ["ana", [vesna!], { kind: "work", workId: "doc-nepostojeci" }],
    ] as const) {
      expect(await messages.start(as[sender]!, draft(others, context)), sender).toEqual(unknown);
    }
    expect(await count()).toBe(before);

    // Accepted: the context comes back on the conversation and in the list, one direct per context.
    const plain = await messages.start(as.ana!, draft([vesna!], null));
    const onCourse = await messages.start(as.ana!, draft([vesna!], course));
    const onWork = await messages.start(as.vesna!, draft([ana!], work));
    for (const made of [plain, onCourse, onWork]) expect(made).toMatchObject({ status: "created" });
    if (plain.status !== "created" || onCourse.status !== "created" || onWork.status !== "created")
      return;
    expect(plain.conversation.context).toBeNull();
    expect(onCourse.conversation.context).toEqual(course);
    expect(onWork.conversation.context).toEqual(work);
    expect(
      new Set(
        [plain, onCourse, onWork].map((m) =>
          m.status === "created" ? m.conversation.conversationId : "",
        ),
      ).size,
    ).toBe(3);
    const again = await messages.start(as.vesna!, draft([ana!], course));
    expect(again.status === "created" && again.conversation.conversationId).toBe(
      onCourse.conversation.conversationId,
    );
    const list = await messages.conversations(as.vesna!, null);
    expect(
      list.status === "read" &&
        Object.fromEntries(list.page.conversations.map((c) => [c.conversationId, c.context])),
    ).toEqual({
      [plain.conversation.conversationId]: null,
      [onCourse.conversation.conversationId]: course,
      [onWork.conversation.conversationId]: work,
    });
    // Dora is in none of them.
    const doras = await messages.conversations(as.dora!, null);
    expect(doras.status === "read" && doras.page.conversations).toEqual([]);
  } finally {
    await db.close();
  }
});
