// LEKTA-INACICA-ISPISA (DAN-1684; attack plan Ductus#2102, tests 2, 3, 5, 7a and 12): over the real
// database, an export is made only when the submission it follows was made under a version of our
// printing this code knows, for the student and the teacher alike. Invented people and works only.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkExportFormatReader,
  createWorkExportReader,
  readAssignmentSubmissionCitationStyles,
  readWorkSubmissionCitationStyles,
  type WithActor,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
  await db.exec(`SELECT pg_temp.add_work('ana', 'fak_a', 'z1'), pg_temp.tick();
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint
      (document_id, institution_id, revision, body, content_hash, created_at)
    SELECT document_id, institution_id, revision, 'Prvi odlomak.', content_hash, now()
      FROM evidence.document_revision
     WHERE document_id = pg_temp.val('doc_ana') AND revision = 1;
    RESET ROLE;`);
});
afterEach(async () => {
  await db.close();
});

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
const reader = createWorkExportFormatReader(withActor);
const readExport = createWorkExportReader(withActor);
const one = async (sql: string, args: unknown[]) =>
  (await db.query<{ value: string }>(sql, args)).rows[0]!.value;

/** The click as the server makes it, naming `version`; its rules are recorded, without a profile. */
async function submit(attempt: number, ago: string, version: string) {
  await db.query("SELECT set_config('app.print_version', $1, true)", [version]);
  await db.exec(`SELECT pg_temp.submit('ana', ${attempt}, '${ago}');
    ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET rules_source = 'click' WHERE rules_source IS NULL;
    ALTER TABLE evidence.submission_request ENABLE TRIGGER USER;`);
}
const withdraw = () => db.exec("SELECT pg_temp.withdraw('ana')");

/** What the export of Ana's work answers: the style it prints, or why there is no file. */
async function exported(name: string, revision: number | null = null, meanwhile?: () => unknown) {
  const format = await formatOf(name, revision, meanwhile);
  return typeof format === "string" ? format : format.citationStyle;
}
async function formatOf(name: string, revision: number | null, meanwhile?: () => unknown) {
  const token = await one("SELECT token AS value FROM tok WHERE name = $1", [name]);
  const work = await one("SELECT val AS value FROM ref WHERE name = 'doc_ana'", []);
  const format = await reader(token, work, revision);
  await meanwhile?.();
  return format("saved").catch((error: unknown) =>
    error instanceof Error ? error.message : "failed",
  );
}
async function availableFor(name: string, revision: number | null) {
  const token = await one("SELECT token AS value FROM tok WHERE name = $1", [name]);
  const work = await one("SELECT val AS value FROM ref WHERE name = 'doc_ana'", []);
  return (await readExport(token, work, revision)).status;
}
const UNKNOWN = "work export print version: not known";
/** The first version this code does not print (KNOWN_PRINT_VERSIONS). */
const UNKNOWN_VERSION = "4";
/** What a work with no submission is printed under now (RECORDED_PRINT_VERSION). */
const RECORDED = 1;

it.each(["ana", "vesna"])("goes by the submission the export follows, for %s", async (name) => {
  expect(await exported(name)).toBe("fpzg");
  await submit(1, "5 hours", "1");
  expect(await exported(name)).toBe("fpzg");

  // The same revision again, by a newer server: that submission decides, not the older one.
  await withdraw();
  await submit(2, "4 hours", UNKNOWN_VERSION);
  expect(await exported(name)).toBe(UNKNOWN);
  expect(await exported(name, 1)).toBe(UNKNOWN);

  // The author can still export the withdrawn version. The teacher loses access to it.
  await withdraw();
  if (name === "ana") {
    expect(await exported(name, 1)).toBe(UNKNOWN);
    expect(await exported(name)).toBe("fpzg");
  } else {
    expect(await availableFor(name, 1)).toBe("not_found");
    expect(await availableFor(name, null)).toBe("not_found");
  }

  await submit(3, "3 hours", "1");
  expect(await exported(name, 1)).toBe("fpzg");
});

// IZVOZ-PORAVNANJE-SRV: version 2 brings the justified text, so a submission of version 1 has to
// keep its own version whatever is submitted or recorded later.
it.each(["ana", "vesna"])(
  "gives the export the version of its submission, for %s",
  async (name) => {
    const versionOf = async (revision: number | null = null) => {
      const format = await formatOf(name, revision);
      return typeof format === "string" ? format : format.printVersion;
    };
    expect(await versionOf()).toBe(RECORDED);
    for (const [attempt, ago, version] of [
      [1, "5 hours", 1],
      [2, "4 hours", 2],
      [3, "3 hours", 1],
    ] as const) {
      await submit(attempt, ago, String(version));
      expect([await versionOf(), await versionOf(1)]).toEqual([version, version]);
      await withdraw();
      if (name === "ana") {
        expect([await versionOf(), await versionOf(1)]).toEqual([RECORDED, version]);
      } else {
        expect(await availableFor(name, 1)).toBe("not_found");
        expect(await availableFor(name, null)).toBe("not_found");
      }
    }
  },
);

it("reads a submission that named no version as the first one, and a malformed name as none", async () => {
  await submit(1, "5 hours", "");
  expect(await exported("ana")).toBe("fpzg");
  let attempt = 1;
  for (const named of ["0", "-1", "2.0", "dva", "1000000"]) {
    await withdraw();
    attempt += 1;
    await submit(attempt, `${300 - attempt} minutes`, named);
    expect([named, await exported("ana"), await exported("vesna")]).toEqual([
      named,
      UNKNOWN,
      UNKNOWN,
    ]);
  }
});

it("makes no file when the work was submitted again between the two reads", async () => {
  await submit(1, "5 hours", "1");
  const again = async () => {
    await withdraw();
    await submit(2, "4 hours", "1");
  };
  expect(await exported("vesna", null, again)).toMatch(/meanwhile/u);
  expect(await exported("vesna")).toBe("fpzg");
});

it("gives every submission of the list its own version, to the student and to the teacher", async () => {
  await submit(1, "5 hours", "1");
  await withdraw();
  await submit(2, "4 hours", "2");
  await withdraw();
  await submit(3, "3 hours", "0");
  const tokenOf = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", [name]);
  const valueOf = (name: string) => one("SELECT val AS value FROM ref WHERE name = $1", [name]);
  const mine = await readAssignmentSubmissionCitationStyles(
    withActor,
    await tokenOf("ana"),
    await valueOf("z1"),
  );
  const theirs = await readWorkSubmissionCitationStyles(
    withActor,
    await tokenOf("vesna"),
    await valueOf("doc_ana"),
  );
  for (const list of [mine, theirs]) {
    expect(list.status === "ok" && list.submissions.map((s) => s.printVersion)).toEqual([
      1,
      2,
      null,
    ]);
  }
});
