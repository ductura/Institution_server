// IDN-1-SRV: /api/v1/institution/admin/people/{userId}/study-status on a real server over the real
// app.confirm_study_status and app.institution_study_status. Vesna, a teacher, neither reads nor
// confirms (403); Iva, an administrator, does not confirm herself (403), nor a student of another
// institution (404), nor a teacher (404), nor a year past the study (422), and none of these
// writes anything. Iva then confirms Ana's study, a repeat changes nothing, the read says who
// confirmed it, and what AAI sent for Dora is not replaced (409). A read is recorded without the
// student. The people are those of the shared pgTAP fixture; every name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createStudyConfirmationRoutesFor } from "./index.ts";

const FIXTURE = new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a
const IVA = "C"; // administrator of fak-a
const NOBODY = "z";
const YEAR_3 = { studyLevel: "undergraduate", yearOfStudy: 3, programYears: 3 };

it("only an administrator of the institution reads and confirms a student's study status", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const records: unknown[] = [];
  const record: ActionRecorder = (entry) => {
    records.push(entry);
    return { ok: true, value: entry as never };
  };
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
    const ids = await exclusive(db, () =>
      db.query<{ name: string; id: string }>("SELECT name, id FROM pg_temp.person"),
    );
    const id = (name: string) => ids.rows.find((row) => row.name === name)!.id;
    await exclusive(db, () =>
      db.query(
        `INSERT INTO identity.student_study_status
           (user_id, institution_id, source, study_level, year_of_study, program_years, recorded_at)
         SELECT id, institution_id, 'aai', 'graduate', 1, 2, now() FROM identity.user_account WHERE id = $1`,
        [id("dora")],
      ),
    );
    // The fixture gives everyone the student affiliation; Vesna only teaches.
    await exclusive(db, () =>
      db.query("DELETE FROM identity.student_affiliation WHERE user_id = $1", [id("vesna")]),
    );
    // One caller at a time: the route records session activity without waiting for it.
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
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
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createStudyConfirmationRoutesFor({ withActor }, { record }),
    });
    const call = async (actor: string, userId: string, body?: unknown, site = "same-origin") => {
      const got = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/institution/admin/people/${userId}/study-status`,
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            origin: ORIGIN,
            "sec-fetch-site": site,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const refused = async (...input: Parameters<typeof call>) => {
      const got = await call(...input);
      return [got.status, got.body.code];
    };
    /** The rows of the status and of the trail: what a refused call must leave. */
    const state = async () =>
      (
        await exclusive(db, () =>
          db.query<{ statuses: number; trail: number }>(
            `SELECT (SELECT count(*)::int FROM identity.student_study_status) AS statuses,
                    (SELECT count(*)::int FROM audit.study_confirmation_event) AS trail`,
          ),
        )
      ).rows[0]!;
    const before = await state();

    expect(await refused(VESNA, id("ana"), YEAR_3)).toEqual([403, "forbidden"]);
    expect(await refused(VESNA, id("ana"))).toEqual([403, "forbidden"]);
    expect(await refused(NOBODY, id("ana"))).toEqual([401, "unauthorized"]);
    expect(await refused(IVA, id("ana"), undefined, "cross-site")).toEqual([403, "forbidden"]);
    expect(await refused(IVA, id("iva"), YEAR_3)).toEqual([403, "forbidden"]);
    for (const name of ["tomo", "vesna"]) {
      expect(await refused(IVA, id(name), YEAR_3)).toEqual([404, "not_found"]);
      expect(await refused(IVA, id(name))).toEqual([404, "not_found"]);
    }
    for (const body of [
      { ...YEAR_3, yearOfStudy: 4 },
      { ...YEAR_3, yearOfStudy: 0 },
      { ...YEAR_3, programYears: 9 },
      { ...YEAR_3, yearOfStudy: 2.5 },
      { ...YEAR_3, studyLevel: "doctoral" },
      { ...YEAR_3, source: "aai" },
      { studyLevel: "undergraduate", yearOfStudy: 3 },
      null,
    ]) {
      expect(await refused(IVA, id("ana"), body)).toEqual([422, "invalid_input"]);
    }
    expect(await refused(IVA, "nije-uuid", YEAR_3)).toEqual([422, "invalid_input"]);
    expect(await refused(IVA, "nije-uuid")).toEqual([422, "invalid_input"]);
    expect(await refused(IVA, id("dora"), YEAR_3)).toEqual([409, "conflict"]);
    expect(await state()).toEqual(before);
    expect(records).toEqual([]);

    expect(await call(IVA, id("ana"))).toEqual({ status: 200, body: { status: null } });
    expect(await call(IVA, id("ana"), YEAR_3)).toEqual({ status: 200, body: { changed: true } });
    // The id of the path in capitals is the same person.
    expect(await call(IVA, id("ana").toUpperCase(), YEAR_3)).toEqual({
      status: 200,
      body: { changed: false },
    });
    expect(await state()).toEqual({ statuses: before.statuses + 1, trail: before.trail + 1 });
    expect(await call(IVA, id("ana"))).toEqual({
      status: 200,
      body: {
        status: {
          source: "institution",
          ...YEAR_3,
          recordedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) as unknown,
          confirmedBy: { personId: id("iva"), name: null },
        },
      },
    });
    const dora = await call(IVA, id("dora"));
    expect(dora.body.status).toMatchObject({ source: "aai", yearOfStudy: 1, confirmedBy: null });

    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({ action: "log_read", actorId: id("iva") });
    expect(JSON.stringify(records)).not.toContain(id("ana"));
  } finally {
    await server?.close();
    await settled(db);
    await db.close();
  }
});
