// FAK-16-SRV: the studies of a student at two faculties of one institution, on a real server over the
// real RPCs. Iva, an administrator, records two studies for Ana; Vesna, a teacher, does not (403), nor
// Iva for herself (403) or for a student of another institution (404), and none of these writes
// anything. Ana asks Vesna at one faculty and Marko at the other; a second request at either is 409,
// and a faculty she does not study at is the same 404 as an unknown teacher. Each teacher sees the
// unit of their own request only. The people are those of the shared pgTAP fixture, all invented.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createUnitStudyRoutesFor, studyOf } from "./index.ts";

const FIXTURE = new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const [VESNA, MARKO, IVA, ANA, NOBODY] = ["A", "B", "C", "D", "z"] as const;
const LAST_YEAR = { studyLevel: "undergraduate", yearOfStudy: 3, programYears: 3 } as const;
const GRADUATE = { studyLevel: "graduate", yearOfStudy: 1, programYears: 2 } as const;

it("reads a study only within the contract, with a year within the study", () => {
  expect(studyOf({ study: null })).toBeNull();
  expect(studyOf({ study: LAST_YEAR })).toEqual(LAST_YEAR);
  for (const body of [
    null,
    {},
    { study: { ...LAST_YEAR, yearOfStudy: 4 } },
    { study: { ...LAST_YEAR, programYears: 9 } },
    { study: { ...LAST_YEAR, studyLevel: "doctoral" } },
    { study: LAST_YEAR, unitId: "alfa-test" },
  ]) {
    expect(studyOf(body)).toBeUndefined();
  }
});

it("a student of two faculties asks for one mentor at each", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const records: unknown[] = [];
  const record: ActionRecorder = (entry) => {
    records.push(entry);
    return { ok: true, value: entry as never };
  };
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
    await exclusive(db, () =>
      db.exec(
        `INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
           ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
           ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
           ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
         UPDATE identity.institution SET aai_home_org = 'zajednicka.example'
          WHERE id = (SELECT institution_id FROM identity.user_account
                       WHERE id = (SELECT id FROM pg_temp.person WHERE name = 'ana'))`,
      ),
    );
    const ids = await exclusive(db, () =>
      db.query<{ name: string; id: string }>("SELECT name, id FROM pg_temp.person"),
    );
    const id = (name: string) => ids.rows.find((row) => row.name === name)!.id;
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
      routes: createUnitStudyRoutesFor({ withActor }, { record }),
    });
    const call = async (
      actor: string,
      method: string,
      path: string,
      body?: unknown,
      site = "same-origin",
    ) => {
      const got = await fetch(`http://127.0.0.1:${server!.port}/api/v1/${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": site,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const refused = async (...input: Parameters<typeof call>) => {
      const got = await call(...input);
      return [got.status, got.body.code];
    };
    const studiesOf = (name: string) => `institution/admin/people/${id(name)}/unit-studies`;
    const put = (actor: string, name: string, unit: string, study: unknown) =>
      [actor, "PUT", `${studiesOf(name)}/${unit}`, { study }] as const;
    const ask = (unit: string, teacherId: string, workType = "bachelor_thesis") =>
      [
        ANA,
        "POST",
        `student/studies/${unit}/mentorship-requests`,
        { teacherId, workType },
      ] as const;
    const written = async () =>
      (
        await exclusive(db, () =>
          db.query<{ n: number }>(
            `SELECT ((SELECT count(*) FROM identity.student_unit_study_change)
                   + (SELECT count(*) FROM institution.mentorship_request))::int AS n`,
          ),
        )
      ).rows[0]!.n;
    const before = await written();

    expect(await refused(...put(VESNA, "ana", "alfa-test", LAST_YEAR))).toEqual([403, "forbidden"]);
    expect(await refused(...put(NOBODY, "ana", "alfa-test", LAST_YEAR))).toEqual([
      401,
      "unauthorized",
    ]);
    expect(await refused(...put(IVA, "iva", "alfa-test", LAST_YEAR))).toEqual([403, "forbidden"]);
    expect(await refused(...put(IVA, "tomo", "alfa-test", LAST_YEAR))).toEqual([404, "not_found"]);
    for (const unit of ["gama-test", "nema-takvog", "Nije_oznaka"]) {
      expect(await refused(...put(IVA, "ana", unit, LAST_YEAR))).toEqual([422, "invalid_input"]);
    }
    expect(await refused(VESNA, "GET", studiesOf("ana"))).toEqual([403, "forbidden"]);
    expect(await refused(IVA, "GET", studiesOf("tomo"))).toEqual([404, "not_found"]);
    expect(await refused(IVA, "GET", "institution/admin/people/nije-uuid/unit-studies")).toEqual([
      422,
      "invalid_input",
    ]);
    for (const path of [
      studiesOf("ana"),
      "student/studies",
      "teacher/mentorship-request-units",
    ] as const) {
      expect(await refused(IVA, "GET", path, undefined, "cross-site")).toEqual([403, "forbidden"]);
      expect(await refused(NOBODY, "GET", path)).toEqual([401, "unauthorized"]);
    }
    expect(await call(ANA, "GET", "student/studies")).toEqual({
      status: 200,
      body: { studies: [] },
    });
    expect(await refused(...ask("alfa-test", id("vesna")))).toEqual([404, "not_found"]);
    expect(await written()).toBe(before);
    expect(records).toEqual([]);

    for (const [unit, study] of [
      ["alfa-test", LAST_YEAR],
      ["beta-test", GRADUATE],
    ] as const) {
      expect(await call(...put(IVA, "ana", unit, study))).toEqual({
        status: 200,
        body: { changed: true },
      });
      expect((await call(...put(IVA, "ana", unit, study))).body).toEqual({ changed: false });
    }
    const recordedAt = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) as unknown;
    const alfa = { unitId: "alfa-test", unitName: "Fakultet Alfa (test)", ...LAST_YEAR };
    const beta = { unitId: "beta-test", unitName: "Fakultet Beta (test)", ...GRADUATE };
    expect((await call(IVA, "GET", studiesOf("ana"))).body).toEqual({
      studies: [
        { ...alfa, recordedAt },
        { ...beta, recordedAt },
      ],
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ action: "log_read", actorId: id("iva") });
    expect(JSON.stringify(records)).not.toContain(id("ana"));

    const atAlfa = await call(...ask("alfa-test", id("vesna").toUpperCase()));
    expect(atAlfa).toEqual({
      status: 201,
      body: { requestId: expect.any(String) as unknown, state: "requested" },
    });
    expect(await refused(...ask("alfa-test", id("marko"), "master_thesis"))).toEqual([
      409,
      "conflict",
    ]);
    const atBeta = await call(...ask("beta-test", id("marko"), "master_thesis"));
    expect(atBeta.status).toBe(201);
    expect(await refused(...ask("beta-test", randomUUID()))).toEqual([404, "not_found"]);
    expect(await refused(...ask("gama-test", id("vesna")))).toEqual([404, "not_found"]);
    expect(await refused(...ask("Nije_oznaka", id("vesna")))).toEqual([422, "invalid_input"]);
    expect(await refused(...ask("alfa-test", id("vesna"), "seminar"))).toEqual([
      422,
      "invalid_input",
    ]);

    const own = { mentorshipEligible: true, mentorshipId: null };
    expect((await call(ANA, "GET", "student/studies")).body).toEqual({
      studies: [
        { ...alfa, ...own, openRequestId: atAlfa.body.requestId },
        { ...beta, ...own, openRequestId: atBeta.body.requestId },
      ],
    });
    const units = async (actor: string) =>
      (await call(actor, "GET", "teacher/mentorship-request-units")).body.requests;
    expect(await units(VESNA)).toEqual([
      { requestId: atAlfa.body.requestId, unitId: alfa.unitId, unitName: alfa.unitName },
    ]);
    expect(await units(MARKO)).toEqual([
      { requestId: atBeta.body.requestId, unitId: beta.unitId, unitName: beta.unitName },
    ]);
    expect(await units(ANA)).toEqual([]);

    expect((await call(...put(IVA, "ana", "beta-test", null))).body).toEqual({ changed: true });
    expect((await call(...put(IVA, "ana", "beta-test", null))).body).toEqual({ changed: false });
    expect((await call(ANA, "GET", "student/studies")).body.studies).toHaveLength(1);
  } finally {
    await server?.close();
    await settled(db);
    await db.close();
  }
});
