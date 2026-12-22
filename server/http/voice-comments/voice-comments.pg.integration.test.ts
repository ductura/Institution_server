import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createVoiceComments, type WithActor } from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const WORK = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);
const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "prvi odlomak",
  prefix: "",
  suffix: " teksta",
  startHint: 0,
  endHint: 12,
};
// Invented bytes: a WebM signature and padding, never real speech.
const AUDIO = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(32, 0xab)]);

it("lets the teacher record, the student and the teacher hear it as the same bytes, and only its author delete it", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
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
    const voice = createVoiceComments(withActor);
    const count = async () =>
      (await db.query<{ n: string }>("SELECT count(*)::text AS n FROM collaboration.voice_comment"))
        .rows[0]!.n;
    const recording = { anchor: ANCHOR, mediaType: "audio/webm", durationMs: 45_000, audio: AUDIO };

    // The student cannot record; another institution's teacher is no relation.
    expect(await voice.create(STUDENT, WORK, recording)).toEqual({ status: "not_found" });
    expect(await voice.create(OTHER_TENANT, WORK, recording)).toEqual({ status: "not_found" });
    expect(await count()).toBe("0");

    const made = await voice.create(TEACHER, WORK, recording);
    expect(made).toMatchObject({
      status: "created",
      voiceComment: { mediaType: "audio/webm", durationMs: 45_000, bytes: AUDIO.length, own: true },
    });
    const id = made.status === "created" ? made.voiceComment.id : "";

    // Bad input writes nothing.
    expect(await voice.create(TEACHER, WORK, { ...recording, durationMs: 120_001 })).toEqual({
      status: "invalid",
    });
    expect(await voice.create(TEACHER, WORK, { ...recording, mediaType: "audio/ogg" })).toEqual({
      status: "invalid",
    });
    expect(await count()).toBe("1");

    // The student of the work hears the very bytes; the list never carries them.
    const heard = await voice.audio(STUDENT, WORK, id);
    expect(heard).toMatchObject({ status: "ok", mediaType: "audio/webm" });
    expect(heard.status === "ok" && heard.audio.equals(AUDIO)).toBe(true);
    const listed = await voice.list(STUDENT, WORK);
    expect(listed).toMatchObject({ status: "ok", voiceComments: [{ id, own: false }] });
    expect(JSON.stringify(listed)).not.toContain('audio"');

    // No one else reads or deletes it.
    expect(await voice.list(OTHER_STUDENT, WORK)).toEqual({ status: "not_found" });
    expect(await voice.audio(OTHER_STUDENT, WORK, id)).toEqual({ status: "not_found" });
    expect(await voice.remove(STUDENT, WORK, id)).toEqual({ status: "not_found" });
    expect(await voice.remove(OTHER_TENANT, WORK, id)).toEqual({ status: "not_found" });
    expect(await voice.list("Z".repeat(43), WORK)).toEqual({ status: "unauthenticated" });
    expect(await count()).toBe("1");

    expect(await voice.remove(TEACHER, WORK, id)).toEqual({ status: "removed" });
    expect(await voice.remove(TEACHER, WORK, id)).toEqual({ status: "not_found" });
    expect(await count()).toBe("0");
  } finally {
    await db.close();
  }
});
