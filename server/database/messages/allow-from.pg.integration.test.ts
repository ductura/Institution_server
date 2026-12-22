// POST-SRV-PORUKE-POSTAVKE (Daniel 12 Dec 2026, settings and sounds; migration 20261225310000): a
// person's messages.allow_from, written through the personal settings port, decides who may start a
// conversation with them through the messages port, on real PostgreSQL. A refused sender gets the
// same answer as for an account that does not exist; the mandatory paths stay open. Personas of
// db/main/tests/fixtures/institution.inc; Marko mentors Boris here. Without
// an own value the institution's holds, else courses_and_mentors (ARH-SRV-10, migration
// 20261227520000). Synthetic data only.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";
import { readPersonalSettings, writePersonalSettings } from "../settings/index.ts";

import { createMessagesPort } from "./index.ts";

const FIXTURE = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const UNKNOWN = "00000000-0000-4000-8000-0000004050ff";
const draft = (participantIds: readonly string[], title: string | null = null) => ({
  participantIds,
  title,
  body: "Izmišljeno: pitanje o seminaru.",
});

it("allow_from decides who starts a conversation; a refusal reads as an unknown account", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(FIXTURE);
    await db.exec(`INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('boris'), 'bachelor_thesis')`);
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
    const [ana, boris, dora, vesna, petra] = await Promise.all(
      ["ana", "boris", "dora", "vesna", "petra"].map(id),
    );
    const as = Object.fromEntries(
      await Promise.all(
        ["ana", "boris", "dora", "vesna", "marko", "nina", "iva"].map(
          async (name) => [name, await token(name)] as const,
        ),
      ),
    );

    // Ana allows staff only, through the route's own port; she reads it back.
    expect(
      await writePersonalSettings(withActor, as.ana!, [
        { key: "messages.allow_from", value: "staff" },
      ]),
    ).toMatchObject({ status: "saved", changed: ["messages.allow_from"] });
    const read = await readPersonalSettings(withActor, as.ana!);
    expect(read.status === "read" ? read.values : []).toContainEqual({
      key: "messages.allow_from",
      value: "staff",
      source: "personal",
      bound: null,
      updatedAt: expect.any(String),
    });

    // A fellow student and a person with an unconfirmed teacher role are refused, exactly as an
    // unknown account and an account of another institution are.
    const before = await count();
    const refused = await messages.start(as.dora!, draft([ana!]));
    expect(refused).toEqual({ status: "not_found" });
    expect(await messages.start(as.dora!, draft([UNKNOWN]))).toEqual(refused);
    expect(await messages.start(as.dora!, draft([petra!]))).toEqual(refused);
    expect(await messages.start(as.nina!, draft([ana!]))).toEqual(refused);
    // A group with Ana is refused whole, as a group with an unknown account.
    expect(await messages.start(as.dora!, draft([vesna!, ana!], "Izmišljena grupa"))).toEqual(
      refused,
    );
    expect(await messages.start(as.dora!, draft([vesna!, UNKNOWN], "Izmišljena grupa"))).toEqual(
      refused,
    );
    // Invalid text is invalid input first, for a refused recipient as for an unknown one.
    expect(await messages.start(as.dora!, { ...draft([ana!]), body: " " })).toEqual({
      status: "invalid_input",
    });
    expect(await messages.start(as.dora!, { ...draft([UNKNOWN]), body: " " })).toEqual({
      status: "invalid_input",
    });
    expect(await count()).toBe(before);

    // Staff, her teacher and the administrator start one with her.
    for (const sender of ["marko", "vesna", "iva"]) {
      const made = await messages.start(as[sender]!, draft([ana!]));
      expect(made, sender).toMatchObject({ status: "created" });
      if (made.status === "created") expect(made.conversation.memberIds).toContain(ana);
    }
    // Ana's own setting does not hold for those she writes to.
    expect(await messages.start(as.ana!, draft([dora!]))).toMatchObject({ status: "created" });

    // Boris allows his courses and mentors: his mentor reaches him, a teacher he does not study
    // with does not, and the administrator does.
    expect(
      await writePersonalSettings(withActor, as.boris!, [
        { key: "messages.allow_from", value: "courses_and_mentors" },
      ]),
    ).toMatchObject({ status: "saved" });
    expect(await messages.start(as.vesna!, draft([boris!]))).toEqual({ status: "not_found" });
    expect(await messages.start(as.marko!, draft([boris!]))).toMatchObject({ status: "created" });
    expect(await messages.start(as.iva!, draft([boris!]))).toMatchObject({ status: "created" });
    // The whole institution: Vesna reaches him.
    expect(
      await writePersonalSettings(withActor, as.boris!, [
        { key: "messages.allow_from", value: "institution" },
      ]),
    ).toMatchObject({ status: "saved" });
    expect(await messages.start(as.vesna!, draft([boris!]))).toMatchObject({ status: "created" });
    // Back to the default, courses and mentors: Dora is refused as for an unknown account, and
    // Vesna's conversation with him still takes her message.
    expect(
      await writePersonalSettings(withActor, as.boris!, [
        { key: "messages.allow_from", value: null },
      ]),
    ).toMatchObject({ status: "saved" });
    expect(await messages.start(as.dora!, draft([boris!]))).toEqual(refused);
    expect(await messages.start(as.vesna!, draft([boris!]))).toMatchObject({ status: "created" });

    // The route checks the catalogue before this port; a value outside the list that reached the
    // database anyway holds nothing: the default holds, or the institution's value once there is one.
    await expect(
      writePersonalSettings(withActor, as.ana!, [{ key: "messages.allow_from", value: "nobody" }]),
    ).resolves.toMatchObject({ status: "saved" });
    expect(await messages.start(as.nina!, draft([ana!]))).toEqual(refused);
    await db.exec(`INSERT INTO settings.value (level, institution_id, key, value)
      VALUES ('institution', pg_temp.id('fak_a'), 'messages.allow_from', '"institution"')`);
    expect(await messages.start(as.nina!, draft([ana!]))).toMatchObject({ status: "created" });
    expect(await messages.start(as.dora!, draft([boris!]))).toMatchObject({ status: "created" });
  } finally {
    await db.close();
  }
});
