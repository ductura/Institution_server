// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; attack plan Ductus#2082, 1 to 7 and 14): over the real
// database, the click of submitWork and HTTP. A work is submitted under one Lekta release; then a
// release with another line spacing and a required title page comes, the student chooses another
// profile and the institution sets another one. The submitted work keeps its DOCX, ODT, PDF source,
// format rules and title page for the student and the teacher; a withdrawn one follows the new
// rules. Invented people, texts, profiles and rules only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pastRelease } from "../../../scripts/index.ts";
import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createAssignmentTitlePage,
  createLiveStates,
  createWorkExportFormatReader,
  createWorkExportRulesStateReader,
  createWorkExportReader,
  type WithActor,
  LEKTA_CATALOG,
  LEKTA_FIRST_RELEASE,
  LEKTA_RELEASE,
  lektaRulesFrom,
  type LektaCatalog,
  type LektaPackage,
  type LektaRulesOf,
} from "../../database/index.ts";
import { submitWork, type SubmissionDependencies } from "../../evidence/index.ts";
import {
  createDatabases,
  createFormatRulesRoutesFor,
  createLayers,
  createWorkExportOdtRoute,
  createWorkExportRoute,
  createWorkExportRulesRouteFor,
  createWorkPageShapeRoute,
  createWorkPageShapeRouteFor,
  createWorkExportTextRouteFor,
  startServer,
} from "../index.ts";
import { readPdfSource } from "./read-source.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const DOC = "doc-a";
const BODY =
  '{"nodes":[{"children":[{"marks":[],"text":"Izmisljeni tekst rada.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}';
// Real ids, since the settings and the choice take only those; their rules here are invented.
const [HELD, OTHER] = ["efzg-diplomski", "agr-diplomski"] as const;

const rules = (commit: string, spacing: number, sections: string[]): LektaCatalog =>
  Object.fromEntries(
    [HELD, OTHER].map((profil) => {
      const rule = (checkId: string, vrijednost: unknown) => ({
        id: `${profil}--${checkId}`,
        checkId,
        podrucje: "format",
        category: "format",
        opis: checkId,
        vrijednost,
        status: "potvrdeno" as const,
        izvor: { datoteka: "demo.json", lokator: "/x" },
      });
      const pkg: LektaPackage = {
        ...(LEKTA_CATALOG[profil] as LektaPackage),
        lektaCommit: commit,
        pravila: [
          rule("font", profil === HELD ? "Demo Font" : "Drugi Font"),
          rule("line-spacing", spacing),
          rule("required-sections", sections),
        ],
      };
      return [profil, pkg];
    }),
  );
const first = rules(LEKTA_FIRST_RELEASE, 2, ["uvod"]);
const before = rules(LEKTA_RELEASE, 1, ["uvod"]);
const after = rules("ffffffffffff", 1.5, ["naslovnica", "uvod"]);
const OLD = lektaRulesFrom(before, []).rulesOf;
const NEW = lektaRulesFrom(after, [pastRelease(first, before), pastRelease(before, after)]).rulesOf;

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  // A profile set by the institution does not reach an essay, the kind of the fixture (D-349).
  await db.exec(`ALTER TABLE institution.assignment_version DISABLE TRIGGER USER;
    UPDATE institution.assignment_version SET work_type = 'master_thesis';
    ALTER TABLE institution.assignment_version ENABLE TRIGGER USER;`);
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
const tokenOf = async (name: string) =>
  (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
    .token;
const institutionProfile = (profile: string) =>
  db.exec(`DELETE FROM settings.value WHERE key = 'lekta.profile';
    INSERT INTO settings.value (level, institution_id, key, value)
    VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"${profile}"')`);

/** Everything a rule of the faculty shapes, as the student and the teacher get it. */
async function seen(rulesOf: LektaRulesOf, submitted?: Record<string, unknown>) {
  const [ana, vesna] = [await tokenOf("ana"), await tokenOf("vesna")];
  const format = createWorkExportFormatReader(withActor, rulesOf);
  const read = createWorkExportReader(withActor);
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [
      createWorkExportRoute(read, format),
      createWorkExportOdtRoute(read, format),
      createWorkPageShapeRoute(createWorkExportRulesStateReader(withActor), format),
      ...createFormatRulesRoutesFor({ withActor }, rulesOf),
    ],
  });
  try {
    const get = async (path: string, token: string) => {
      const response = await fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, {
        headers: { cookie: `__Host-ductus_session=${token}` },
      });
      expect(response.status, path).toBe(200);
      return response;
    };
    const file = async (path: string, token: string) => {
      const response = await get(`/works/${DOC}/${path}`, token);
      const bytes = Buffer.from(await response.arrayBuffer()).toString("base64");
      return `${response.headers.get("x-export-snapshot-sha256")} ${bytes}`;
    };
    const kept: Record<string, unknown> = {};
    for (const path of ["export?format=docx", "export/odt"]) {
      kept[path] = await file(path, ana);
      expect(await file(path, vesna), `the teacher's ${path}`).toBe((submitted ?? kept)[path]);
    }
    // REPRO-OBLIK-LISTA: the sheet of the replay has the page of the DOCX, for both of them.
    kept.page = await (await get(`/works/${DOC}/page-shape`, ana)).json();
    expect(await (await get(`/works/${DOC}/page-shape`, vesna)).json()).toEqual(
      (submitted ?? kept).page,
    );
    const pdf = await readPdfSource(withActor, format)(ana, ASSIGNMENT, DOC);
    kept.pdf = pdf.status === "found" ? pdf.faculty : pdf.status;
    kept.rules = await (
      await get(`/student/assignments/${ASSIGNMENT}/format-rules/v3`, ana)
    ).json();
    const page = await createAssignmentTitlePage(withActor, rulesOf).read(ana, ASSIGNMENT);
    kept.titlePage = page.status === "found" && page.page.titlePageRequired;
    return kept;
  } finally {
    await running.close();
  }
}

/** The work saved and submitted by Ana with the server's own click; `between`: before the record. */
async function submit(attempt = 1, between = async () => {}): Promise<void> {
  const ana = await tokenOf("ana");
  if (attempt === 1) {
    expect(await createLiveStates(withActor).publish(ana, DOC, null, BODY, 1)).toMatchObject({
      status: "accepted",
    });
    const { rows } = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'demo-rules', pg_temp.descriptor(),
                           0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
      [BODY],
    );
    expect(rows[0]?.outcome).toBe("reserved");
  }
  const none = () => Promise.reject(new Error("not under test"));
  const deps = { withActor, payloads: { read: none }, signer: { current: none } };
  const click = () =>
    submitWork(deps as unknown as SubmissionDependencies, ana, {
      documentId: DOC,
      revision: 1,
    }).catch(() => undefined);
  await click();
  await between();
  // The same click again, as the browser repeats it, before the submission is recorded.
  await click();
  // The reconstruction and the receipt are not under test: the submission of that request.
  await db.exec(`SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
      assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
    SELECT r.id, r.institution_id, r.principal_id, r.assignment_id, r.assignment_version, r.revision,
           r.content_hash, r.requested_at, r.due_at, clock_timestamp()
      FROM evidence.submission_request r
     WHERE r.document_id = '${DOC}' AND NOT EXISTS (
       SELECT 1 FROM evidence.submission s WHERE s.submission_request_id = r.id);
    RESET ROLE;`);
}
const returnWork = () =>
  db.exec(`SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id,
                                            document_id, returned_by, comment)
    SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, '${DOC}', pg_temp.id('vesna'), 'Dopuni.'
      FROM evidence.submission s
      JOIN evidence.submission_request r ON r.id = s.submission_request_id AND r.document_id = '${DOC}';
    RESET ROLE;`);
const recorded = async () =>
  (
    await db.query<{ release: string | null; profile: string | null }>(
      `SELECT lekta_release AS release, rules_profile_id AS profile
         FROM evidence.submission_request WHERE document_id = $1`,
      [DOC],
    )
  ).rows;

it("keeps every export, the rules and the title page of a submitted work", async () => {
  await institutionProfile(HELD);
  await submit();
  expect(await recorded()).toEqual([{ release: LEKTA_RELEASE, profile: HELD }]);
  const then = await seen(OLD);
  expect(then).toMatchObject({
    pdf: { profileId: HELD, spacing: 1 },
    page: { page: { spacing: 1, font: "Demo Font" } },
    rules: { spacing: 1, font: "Demo Font" },
    titlePage: false,
  });

  // A later release alone; then the student's choice and the institution's profile too.
  expect(await seen(NEW)).toEqual(then);
  await withActor(await tokenOf("ana"), (tx) =>
    tx.query("SELECT mode FROM institution.save_work_rules_choice($1::uuid, 'other', $2)", [
      ASSIGNMENT,
      OTHER,
    ]),
  );
  expect(await seen(NEW)).toEqual(then);
  await institutionProfile(OTHER);
  expect(await seen(NEW)).toEqual(then);

  // On return the author follows the current rules, while the teacher still sees the submission.
  await returnWork();
  const now = await seen(NEW, then);
  expect(now).toMatchObject({
    pdf: { profileId: OTHER, spacing: 1.5 },
    page: { page: { spacing: 1.5, font: "Drugi Font" } },
    rules: { spacing: 1.5, font: "Drugi Font" },
    titlePage: true,
  });
  for (const path of ["export?format=docx", "export/odt"]) expect(now[path]).not.toBe(then[path]);
});

it("records the rules of the click, not of the later record or of a repeated click", async () => {
  await institutionProfile(HELD);
  await submit(1, () => institutionProfile(OTHER));
  expect(await recorded()).toEqual([{ release: LEKTA_RELEASE, profile: HELD }]);
  expect(await seen(OLD)).toMatchObject({ rules: { font: "Demo Font" } });
});

it("gives a work in progress the new rules, and a submission without a release the first one", async () => {
  await institutionProfile(HELD);
  await submit();
  const then = await seen(NEW);
  await returnWork();
  expect(await seen(NEW, then)).toMatchObject({ rules: { spacing: 1.5 }, titlePage: true });

  // As clicked on a server from before the record: the same submission, without a release.
  await db.exec(`ALTER TABLE evidence.submission_return DISABLE TRIGGER USER;
    DELETE FROM evidence.submission_return;
    ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET lekta_release = NULL WHERE document_id = '${DOC}';`);
  await institutionProfile(OTHER);
  expect(await seen(NEW)).toMatchObject({
    rules: { spacing: 2, font: "Demo Font" },
    titlePage: false,
  });
});

it("answers unavailable, never other rules, for a release it does not know or a text withdrawn meanwhile", async () => {
  await institutionProfile(HELD);
  await submit();
  const ana = await tokenOf("ana");
  await db.exec(`ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET lekta_release = 'eeeeeeeeeeee' WHERE document_id = '${DOC}';`);
  const format = createWorkExportFormatReader(withActor, NEW);
  expect(await readPdfSource(withActor, format)(ana, ASSIGNMENT, DOC)).toEqual({
    status: "unavailable",
  });
  await db.exec(
    `UPDATE evidence.submission_request SET lekta_release = NULL WHERE document_id = '${DOC}'`,
  );
  // Withdrawn between the text and its rules, and between the first look and the text.
  const withdrawnMeanwhile: typeof format = async (...args) => {
    const formatOf = await format(...args);
    return async (text) => {
      await returnWork();
      return formatOf(text);
    };
  };
  expect(await readPdfSource(withActor, withdrawnMeanwhile)(ana, ASSIGNMENT, DOC)).toEqual({
    status: "unavailable",
  });
});

// LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089, 16 to 18): the exact text needs no rules.
const withdrawWork = (onlyLatest = false) =>
  db.exec(`SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.signing_key
      (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
    SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
           'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
           date_trunc('minute', now()) - interval '1 day';
    INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
      withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
    SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), s.due_at, 'key-a', '1',
           now(), 'izmisljeno', encode(sha256(convert_to('izmisljeno', 'UTF8')), 'hex')
      FROM evidence.submission s
      JOIN evidence.submission_request r ON r.id = s.submission_request_id AND r.document_id = '${DOC}'
     WHERE (${!onlyLatest} OR r.attempt = (
       SELECT max(q.attempt) FROM evidence.submission_request q WHERE q.document_id = r.document_id
     ));
    RESET ROLE;`);

it.each([
  ["held", async () => {}],
  ["returned", returnWork],
  ["withdrawn", withdrawWork],
])("gives the author the exact text of a %s submission without its rules", async (state, then) => {
  await institutionProfile(HELD);
  await submit();
  await then();
  await db.exec(`ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request
       SET rules_source = NULL, rules_profile_id = NULL, lekta_release = NULL WHERE document_id = '${DOC}';`);
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [
      createWorkExportTextRouteFor({ withActor }),
      createWorkExportRulesRouteFor({ withActor }),
      createWorkPageShapeRouteFor({ withActor }),
    ],
  });
  const reads = async () =>
    (
      await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit.access_log WHERE document_id = $1",
        [DOC],
      )
    ).rows[0]!.n;
  try {
    const get = async (name: string, path = `${DOC}/export/text?versionId=1`) =>
      fetch(`http://127.0.0.1:${running.port}/api/v1/works/${path}`, {
        headers: { cookie: `__Host-ductus_session=${await tokenOf(name)}` },
      });
    const before = await reads();
    const own = await get("ana");
    expect(own.status).toBe(200);
    const bytes = Buffer.from(await own.arrayBuffer());
    expect(bytes.includes(Buffer.from(BODY, "utf8"))).toBe(true);
    expect(own.headers.get("x-text-sha256")).toBe(createHash("sha256").update(BODY).digest("hex"));
    expect(await reads()).toBe(before);
    const teacher = await get("vesna");
    const teacherCanRead = state !== "withdrawn";
    if (teacherCanRead) {
      expect(teacher.status).toBe(200);
      expect(Buffer.from(await teacher.arrayBuffer()).equals(bytes)).toBe(true);
      expect(teacher.headers.get("x-text-sha256")).toBe(own.headers.get("x-text-sha256"));
    } else {
      expect(teacher.status).toBe(404);
    }
    const afterText = before + Number(teacherCanRead);
    expect(await reads()).toBe(afterText);

    // The reason the Word export of this version is refused, without an opening of the work.
    for (const name of teacherCanRead ? ["ana", "vesna"] : ["ana"]) {
      const rules = await get(name, `${DOC}/export/rules?versionId=1`);
      expect([rules.status, await rules.json()]).toEqual([200, { rules: "not_recorded" }]);
      const page = await get(name, `${DOC}/page-shape?versionId=1`);
      expect([page.status, await page.json()]).toEqual([200, { page: null }]);
    }
    expect(await reads()).toBe(afterText);

    // Another student, a teacher and a student without the relation, another institution, an
    // unknown work and an unknown version: one answer.
    // One after another: the test has one connection, and it carries the session of the caller.
    const refused: string[] = [];
    const withdrawnPaths = [
      `${DOC}/export/text?versionId=1`,
      `${DOC}/export/rules?versionId=1`,
      `${DOC}/page-shape?versionId=1`,
    ];
    for (const [name, path] of [
      ...(teacherCanRead ? [] : withdrawnPaths.map((path) => ["vesna", path] as const)),
      ["dora"],
      ["petra"],
      ["tomo"],
      ["iva"],
      ["ana", "doc-nema/export/text?versionId=1"],
      ["ana", `${DOC}/export/text?versionId=2`],
      ["dora", `${DOC}/export/rules?versionId=1`],
      ["iva", `${DOC}/export/rules`],
      ["ana", "doc-nema/export/rules"],
      ["ana", `${DOC}/export/rules?versionId=2`],
      ["dora", `${DOC}/page-shape`],
      ["petra", `${DOC}/page-shape?versionId=1`],
      ["tomo", `${DOC}/page-shape`],
      ["iva", `${DOC}/page-shape`],
      ["ana", `${DOC}/page-shape?versionId=2`],
      ["ana", "doc-nema/page-shape"],
    ] as const) {
      const response = await get(name, path);
      const body = (await response.json()) as Record<string, unknown>;
      refused.push(JSON.stringify([response.status, { ...body, requestId: null }]));
    }
    expect(new Set(refused).size).toBe(1);
    expect(refused[0]).toMatch(/^\[404,/u);
    expect(await reads()).toBe(afterText);
  } finally {
    await running.close();
  }
});

// LEKTA-IZVOZ-VERZIJE (attack plan Ductus#2089, 1 to 3, 6, 8, 12, 16 and 20): the version keeps the
// rules it was submitted under, whatever became of the submission.
async function exportsOf(path: string, names: readonly string[]) {
  const format = createWorkExportFormatReader(withActor, NEW);
  const read = createWorkExportReader(withActor);
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkExportRoute(read, format), createWorkExportOdtRoute(read, format)],
  });
  try {
    const answers: string[] = [];
    for (const name of names) {
      const response = await fetch(`http://127.0.0.1:${running.port}/api/v1/works/${DOC}/${path}`, {
        headers: { cookie: `__Host-ductus_session=${await tokenOf(name)}` },
      });
      const body = Buffer.from(await response.arrayBuffer());
      answers.push(
        response.status === 200
          ? `${response.headers.get("x-export-snapshot-sha256")} ${createHash("sha256").update(body).digest("hex")}`
          : `${response.status} ${(JSON.parse(body.toString("utf8")) as { error: string }).error}`,
      );
    }
    expect(new Set(answers).size, `${path} for ${names.join(", ")}`).toBe(1);
    return answers[0]!;
  } finally {
    await running.close();
    spy.mockRestore();
  }
}

it.each([
  ["export?format=docx", "&"],
  ["export/odt", "?"],
])(
  "keeps the rules of a returned and a withdrawn version in %s, by its version",
  async (path, join) => {
    const version = `${path}${join}versionId=1`;
    const both = ["ana", "vesna"];
    await institutionProfile(HELD);
    await submit();
    const held = await exportsOf(version, both);
    expect(held).not.toMatch(/^\d{3} /u);
    expect(await exportsOf(path, both)).toBe(held);

    await returnWork();
    await institutionProfile(OTHER);
    expect(await exportsOf(version, both)).toBe(held);
    const now = await exportsOf(path, ["ana"]);
    expect(now).not.toMatch(/^\d{3} /u);
    expect(now).not.toBe(held);
    expect(await exportsOf(path, ["vesna"])).toBe(held);

    // The author can export the old version even after all its submissions are withdrawn.
    await submit(2);
    await withdrawWork();
    expect(await exportsOf(path, ["ana"])).toBe(now);
    const again = await exportsOf(version, ["ana"]);
    expect(again).not.toMatch(/^\d{3} /u);
    expect(again).not.toBe(held);
    expect(again).not.toBe(now);
    expect(await exportsOf(path, ["vesna"])).toBe("404 not_found");
    expect(await exportsOf(version, ["vesna"])).toBe("404 not_found");
  },
);

it("keeps the teacher's P1 rules when only a later submission of the same version is withdrawn", async () => {
  const path = "export?format=docx";
  const version = path + "&versionId=1";
  await institutionProfile(HELD);
  await submit();
  const held = await exportsOf(version, ["ana", "vesna"]);
  expect(held).not.toMatch(/^\d{3} /u);

  await returnWork();
  await institutionProfile(OTHER);
  await submit(2);
  const second = await exportsOf(version, ["ana", "vesna"]);
  expect(second).not.toMatch(/^\d{3} /u);
  expect(second).not.toBe(held);
  await withdrawWork(true);

  expect(await exportsOf(version, ["ana"])).toBe(second);
  const draft = await exportsOf(path, ["ana"]);
  expect(draft).not.toMatch(/^\d{3} /u);
  expect(draft).not.toBe(held);
  expect(draft).not.toBe(second);
  expect(await exportsOf(version, ["vesna"])).toBe(held);
  expect(await exportsOf(path, ["vesna"])).toBe(held);

  await db.exec(
    `ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
     UPDATE evidence.submission_request
        SET rules_source = CASE attempt WHEN 1 THEN 'found' END
      WHERE document_id = '${DOC}';`,
  );
  const readState = createWorkExportRulesStateReader(withActor);
  const [ana, vesna] = [await tokenOf("ana"), await tokenOf("vesna")];
  expect(await readState(ana, DOC, 1)).toBe("not_recorded");
  expect(await readState(vesna, DOC, 1)).toBe("found");
  expect(await readState(vesna, DOC, null)).toBe("found");
});

it.each([
  "export?format=docx&versionId=1",
  "export/odt?versionId=1",
  "export?format=docx",
  "export/odt",
])(
  "gives no document for a submission without a record of its rules, and tells others nothing: %s",
  async (path) => {
    await institutionProfile(HELD);
    await submit();
    await db.exec(`ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
      UPDATE evidence.submission_request
         SET rules_source = NULL, rules_profile_id = NULL, lekta_release = NULL WHERE document_id = '${DOC}';`);
    expect(await exportsOf(path, ["ana", "vesna"])).toBe("503 unavailable");
    expect(await exportsOf(path, ["dora", "petra", "tomo", "iva"])).toBe("404 not_found");
  },
);

it("gives no PDF for a submission without a record of its rules", async () => {
  await institutionProfile(HELD);
  await submit();
  await db.exec(`ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET rules_source = NULL WHERE document_id = '${DOC}';`);
  const read = readPdfSource(withActor, createWorkExportFormatReader(withActor, NEW));
  expect(await read(await tokenOf("ana"), ASSIGNMENT, DOC)).toEqual({ status: "unavailable" });
});
