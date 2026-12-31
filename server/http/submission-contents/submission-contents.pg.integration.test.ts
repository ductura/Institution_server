// TEH-54: both submission-contents routes on a real server over the real
// database (migration 20261231160000): a submission with two attachments names
// both, each with its version and hash, to its student and to the teacher;
// everyone else reads 404 (C-23). Only the invented people and assignments of
// db/main/tests are used; every file and hash is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createSubmissionContentsPort, type WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createSubmissionContentsRoutes } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const institution = fixture("institution.inc");
const evidence = fixture("evidence-acceptance.inc").replace(/^\\ir institution\.inc\r?\n/mu, "");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const TABLE = "4".repeat(64);
const FORM = "5".repeat(64);

let db: TestDatabase;
let server: Running | undefined;
let base = "";

// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = async (token, run) => {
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
};

/** One statement of the web role with the person's session; its single value. */
const ask = async (person: string, sql: string): Promise<string | null> =>
  (await db.query<{ value: string | null }>("SELECT pg_temp.ask($1, $2) AS value", [person, sql]))
    .rows[0]!.value;

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [...createSubmissionContentsRoutes(createSubmissionContentsPort(withActor))],
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

/** Ana's work with a data set and a questionnaire, submitted and recorded. */
async function submitWithTwoAttachments(): Promise<void> {
  for (const [kind, name, sha] of [
    ["dataset", "anketa.csv", TABLE],
    ["questionnaire", "upitnik.csv", FORM],
  ] as const) {
    const added = await ask(
      "ana",
      `SELECT created::text FROM institution.add_research_attachment({z1}, '${kind}', '${name}',
         'text/csv', 2048, '${sha}', 'prilozi/${sha.slice(0, 8)}', 'Izmišljeno istraživanje',
         ARRAY['Horvat, A.'], 2026, NULL, NULL, NULL, true)`,
    );
    expect(added).toBe("true");
  }
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64),
       '{"schemaVersion":5,"content":[]}', repeat('b', 64)) AS outcome`,
  );
  expect(rows[0]!.outcome).toBe("reserved");
  expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
    "requested",
  );
  const request = await db.query<{ id: string; content_hash: string }>(
    "SELECT id::text AS id, content_hash FROM evidence.submission_request",
  );
  const { id, content_hash: hash } = request.rows[0]!;
  expect(await ask("ana", `SELECT outcome FROM app.record_submission('${id}', '${hash}')`)).toBe(
    "recorded",
  );
}

const idOf = async (person: string) =>
  (await db.query<{ id: string }>("SELECT pg_temp.id($1)::text AS id", [person])).rows[0]!.id;

async function get(person: string, path: string) {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  const res = await fetch(`${base}${path}`, {
    headers: { cookie: `__Host-ductus_session=${rows[0]!.token}` },
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const own = (person: string, assignment = Z1) =>
  get(person, `/student/assignments/${assignment}/submission-contents`);
const ofStudent = (person: string, student: string, assignment = Z1) =>
  get(person, `/teacher/assignments/${assignment}/students/${student}/submission-contents`);

const LIST_SHA256 = createHash("sha256")
  .update(`dataset\t1\t${TABLE}\nquestionnaire\t1\t${FORM}\n`)
  .digest("hex");
const submitted = (names: readonly [string | null, string | null]) => ({
  status: 200,
  body: {
    submissions: [
      {
        attempt: 1,
        revision: 1,
        contents: {
          elements: [
            { kind: "dataset", name: names[0], version: 1, sha256: TABLE },
            { kind: "questionnaire", name: names[1], version: 1, sha256: FORM },
          ],
          listSha256: LIST_SHA256,
        },
      },
    ],
  },
});

describe("what a submission was made of, over the real database", () => {
  it("a submission with two attachments names both with version and hash, to both", async () => {
    expect((await own("ana")).body).toEqual({ submissions: [] });
    await submitWithTwoAttachments();
    const expected = submitted(["anketa.csv", "upitnik.csv"]);
    expect(await own("ana")).toEqual(expected);
    expect(await ofStudent("vesna", await idOf("ana"))).toEqual(expected);
    expect((await own("dora")).body).toEqual({ submissions: [] });
  });

  it("gives the receipt the list of exactly the asked submission, and never of a refused read", async () => {
    await submitWithTwoAttachments();
    const port = createSubmissionContentsPort(withActor);
    const id = (await db.query<{ id: string }>("SELECT id::text AS id FROM evidence.submission"))
      .rows[0]!.id;
    const token = async (person: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [person]))
        .rows[0]!.token;
    const ana = await idOf("ana");
    const list = [
      { kind: "dataset", name: "anketa.csv", version: 1, sha256: TABLE },
      { kind: "questionnaire", name: "upitnik.csv", version: 1, sha256: FORM },
    ];
    expect(await port.elementsOf(await token("ana"), Z1, id)).toEqual(list);
    expect(await port.elementsOf(await token("vesna"), Z1, id, ana)).toEqual(list);
    expect(await port.elementsOf(await token("ana"), Z1, Z1)).toBeNull();
    expect(await port.elementsOf(await token("dora"), Z1, id)).toBeNull();
    expect(await port.elementsOf(await token("dora"), Z1, id, ana)).toBeNull();
    await expect(port.elementsOf("x".repeat(43), Z1, id)).rejects.toThrow("unauthorized");
  });

  it("while names are hidden the teacher reads the same list without file names", async () => {
    await ask("vesna", "SELECT collaboration.set_anonymous_grading({z1}, true)::text");
    await submitWithTwoAttachments();
    const ana = await idOf("ana");
    const ref = await ask(
      "vesna",
      `SELECT shown_id::text FROM collaboration.shown_student_refs({z1}, ARRAY['${ana}']::uuid[])`,
    );
    expect(ref).not.toBe(ana);
    expect(await ofStudent("vesna", ref!)).toEqual(submitted([null, null]));
    expect((await ofStudent("vesna", ana)).status).toBe(404);
    expect(await own("ana")).toEqual(submitted(["anketa.csv", "upitnik.csv"]));
  });

  it("everyone else reads 404", async () => {
    await submitWithTwoAttachments();
    const ana = await idOf("ana");
    for (const person of ["marko", "petra", "iva", "ana", "dora", "tomo"]) {
      const got = await ofStudent(person, ana);
      expect([person, got.status, got.body.code]).toEqual([person, 404, "not_found"]);
    }
    for (const person of ["tomo", "boris", "vesna"]) {
      expect([person, (await own(person)).status]).toEqual([person, 404]);
    }
    expect((await own("ana", Z3)).status).toBe(404);
    expect((await ofStudent("vesna", ana, Z3)).status).toBe(404);
    expect((await ofStudent("vesna", await idOf("tomo"))).status).toBe(404);
  });
});
