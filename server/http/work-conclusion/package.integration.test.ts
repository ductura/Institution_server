import { createHash } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import { WORK_CONCLUSION_MAX_LENGTH } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkConclusionRoutesFor } from "./index.ts";

// SRV-PREDANO-6: the HTTP adapter of the locked draft, the idempotent package and
// the export of the published fields. The database is a fake withActor that keeps
// the same rules as the RPCs (pgTAP 363 proves the RPCs themselves), so here the
// adapter is checked for its input rules, its mapping and its answers, and the
// export is read back to the very package that was published.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "F".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const T1 = new Date("2026-12-13T08:00:00.000Z");
const T2 = new Date("2026-12-13T09:30:00.000Z");
const ID1 = "00000000-0000-4000-8000-000000362b01";
const ID2 = "00000000-0000-4000-8000-000000362b02";

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;

async function fixture(query: Query) {
  const spy = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkConclusionRoutesFor({ withActor }),
  });
  const root = `http://127.0.0.1:${running.port}/api/v1`;
  return {
    draft: `${root}/teacher/works/${DOCUMENT}/conclusion/draft`,
    packages: `${root}/teacher/works/${DOCUMENT}/conclusion/packages`,
    teacherExport: `${root}/teacher/works/${DOCUMENT}/conclusion/export`,
    studentExport: `${root}/works/${DOCUMENT}/conclusion/export`,
    root,
    spy,
  };
}

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const refusal = (code: string) => Object.assign(new Error("refused"), { code });

type Draft = { body: string; rev: string; at: Date };
type Pkg = { id: string; version: number; body: string; at: Date; sha: string };

// The database answers snake_case keys; built from pairs (naming-convention).
const packageColumns = (prefix: string, p: Pkg | null) => [
  [`${prefix}_id`, p?.id ?? null],
  [`${prefix}_version`, p?.version ?? null],
  [`${prefix}_body`, p?.body ?? null],
  [`${prefix}_published_at`, p?.at ?? null],
  [`${prefix}_sha256`, p?.sha ?? null],
];
const stateRow = (draft: Draft | null, latest: Pkg | null, made?: Pkg | null) =>
  Object.fromEntries([
    ["draft_body", draft?.body ?? null],
    ["draft_rev", draft?.rev ?? null],
    ["draft_updated_at", draft?.at ?? null],
    ...packageColumns("package", latest),
    ...(made === undefined ? [] : packageColumns("made", made)),
  ]);

/** A row with one column replaced (snake_case names come as data, naming-convention). */
const withColumn = (row: object, name: string, value: unknown) =>
  Object.fromEntries([...Object.entries(row), [name, value]]);

const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const post = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
const codeOf = async (response: Response) => ((await response.json()) as { code: string }).code;

/** A fake of the four RPCs with their rules: locked revisions, idempotent packages. */
function fakeDatabase() {
  let draft: Draft | null = null;
  let nextRev = 1;
  const packages: (Pkg & { from: string | null })[] = [];
  const latest = () => packages.at(-1) ?? null;
  const query: Query = async (sql, values) => {
    if (sql.includes("teacher_work_conclusion_package(")) return [stateRow(draft, latest())];
    if (sql.includes("save_work_conclusion_draft_rev(")) {
      const [, body, rev] = values as [string, string | null, string | null];
      if ((draft?.rev ?? null) !== rev) throw refusal("ZD409");
      draft = body === null ? null : { body, rev: String(nextRev++), at: T1 };
      return [stateRow(draft, latest())];
    }
    if (sql.includes("publish_work_conclusion_package(")) {
      const [, rev] = values as [string, string];
      if (draft === null || draft.rev !== rev) throw refusal("ZD409");
      let made = packages.find((p) => p.from === rev) ?? null;
      if (made === null) {
        const shown = latest();
        if (shown?.body === draft.body) made = shown;
        else {
          made = {
            id: packages.length === 0 ? ID1 : ID2,
            version: packages.length + 1,
            body: draft.body,
            at: T2,
            sha: sha(draft.body),
            from: rev,
          };
          packages.push(made);
        }
      }
      return [stateRow(draft, latest(), made)];
    }
    if (sql.includes("student_work_conclusion_package(")) {
      const shown = latest();
      return shown === null ? [] : [Object.fromEntries(packageColumns("package", shown))];
    }
    throw new Error(`unexpected ${sql}`);
  };
  return { query, packages };
}

it("locks the draft by revision, publishes an idempotent package and exports only it", async () => {
  const db = fakeDatabase();
  const { draft, packages, teacherExport, studentExport, spy } = await fixture(db.query);

  const empty = await fetch(draft, { headers: { cookie: COOKIE } });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ draft: null, published: null });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("teacher_work_conclusion_package($1)"), [
    DOCUMENT,
  ]);

  // Nothing published yet: both exports read 404.
  expect((await fetch(teacherExport, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect((await fetch(studentExport, { headers: { cookie: COOKIE } })).status).toBe(404);

  const first = "Izmišljeni osvrt: rad je jasan.";
  const created = await put(draft, { text: first, rev: null });
  expect(created.status).toBe(200);
  expect(await created.json()).toEqual({
    draft: { text: first, rev: 1, updatedAt: "2026-12-13T08:00:00.000Z" },
    published: null,
  });
  expect(spy).toHaveBeenCalledWith(
    expect.stringContaining("save_work_conclusion_draft_rev($1, $2, $3)"),
    [DOCUMENT, first, null],
  );

  // A second create, or a save at a revision the caller no longer holds, is 409 and changes nothing.
  const again = await put(draft, { text: "Izmišljeno drugo.", rev: null });
  expect(again.status).toBe(409);
  expect(await codeOf(again)).toBe("conflict");
  const saved = await put(draft, { text: `${first} Dopuna.`, rev: 1 });
  expect(saved.status).toBe(200);
  expect(((await saved.json()) as { draft: { rev: number } }).draft.rev).toBe(2);
  const stale = await put(draft, { text: "Izmišljeno zastarjelo.", rev: 1 });
  expect(stale.status).toBe(409);

  // Publishing a revision the caller does not hold is 409; the held one makes version 1.
  expect((await post(packages, { rev: 1 })).status).toBe(409);
  const published = await post(packages, { rev: 2 });
  expect(published.status).toBe(200);
  const one = {
    id: ID1,
    version: 1,
    text: `${first} Dopuna.`,
    publishedAt: "2026-12-13T09:30:00.000Z",
    contentSha256: sha(`${first} Dopuna.`),
  };
  expect(await published.json()).toEqual({
    draft: { text: `${first} Dopuna.`, rev: 2, updatedAt: "2026-12-13T08:00:00.000Z" },
    published: one,
    package: one,
  });
  expect(spy).toHaveBeenCalledWith(
    expect.stringContaining("publish_work_conclusion_package($1, $2)"),
    [DOCUMENT, "2"],
  );

  // The same revision again is a retry: the same package, nothing added.
  const retry = await post(packages, { rev: 2 });
  expect(retry.status).toBe(200);
  expect(((await retry.json()) as { package: unknown }).package).toEqual(one);
  expect(db.packages).toHaveLength(1);

  // The export holds only the published fields, as a file, for the teacher and the owner.
  for (const url of [teacherExport, studentExport]) {
    const file = await fetch(url, { headers: { cookie: COOKIE } });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toBe(
      'attachment; filename="zavrsni-osvrt-v1.json"',
    );
    expect(file.headers.get("cache-control")).toBe("no-store");
    expect(await file.json()).toEqual({
      format: "ductura.work-conclusion.v1",
      documentId: DOCUMENT,
      packageId: ID1,
      version: 1,
      text: one.text,
      publishedAt: one.publishedAt,
      contentSha256: one.contentSha256,
    });
  }
});

it("reads the export back to the published package, with edge characters and the longest text", async () => {
  // Round trip (§11, 12. 12.): what is published is what the export file carries, character for
  // character, and its SHA-256 is that of the text; nothing is cut.
  const edges = [
    "Izmišljeni osvrt: { } \\ ~ i „navodnici” and 'jednostruki'.\n\tRedak s tabom; 😀 emoji; ﬁ ligatura.",
    "Izmišljena organizacija kao autor: Hrvatska udruga izmišljenih autora and partneri.",
    "č".repeat(WORK_CONCLUSION_MAX_LENGTH),
    `${"a".repeat(WORK_CONCLUSION_MAX_LENGTH - 2)}😀`,
  ];
  for (const text of edges) {
    const db = fakeDatabase();
    const { draft, packages, teacherExport, studentExport } = await fixture(db.query);
    expect((await put(draft, { text, rev: null })).status).toBe(200);
    const made = (await (await post(packages, { rev: 1 })).json()) as {
      package: { text: string; contentSha256: string };
    };
    expect(made.package.text).toBe(text);
    for (const url of [teacherExport, studentExport]) {
      const raw = await (await fetch(url, { headers: { cookie: COOKIE } })).text();
      const file = JSON.parse(raw) as { text: string; contentSha256: string; version: number };
      expect(file.text).toBe(text);
      expect(file.text.length).toBe(text.length);
      expect(file.contentSha256).toBe(sha(text));
      expect(file.contentSha256).toBe(made.package.contentSha256);
      expect(file.version).toBe(1);
    }
    await running?.close();
    running = undefined;
  }
});

it("refuses a bad revision, text or field before the database", async () => {
  const { draft, packages, spy } = await fixture(async () => {
    throw new Error("the database is not reached");
  });
  for (const body of [
    { text: "Izmišljeno." },
    { text: "Izmišljeno.", rev: -1 },
    { text: "Izmišljeno.", rev: 1.5 },
    { text: "Izmišljeno.", rev: "3" },
    { text: "Izmišljeno.", rev: Number.MAX_SAFE_INTEGER + 2 },
    { text: "Izmišljeno.", rev: 1, author: "x" },
    { text: "", rev: 1 },
    { text: "   ", rev: 1 },
    { text: "Izmi\u0001šljeno", rev: 1 },
    { text: "Izmi‮šljeno", rev: 1 },
    { text: "é", rev: 1 },
    { text: "a".repeat(WORK_CONCLUSION_MAX_LENGTH + 1), rev: 1 },
  ]) {
    const answer = await put(draft, body);
    expect(answer.status, JSON.stringify(body).slice(0, 60)).toBe(422);
  }
  for (const body of [{}, { rev: -1 }, { rev: 1.5 }, { rev: null }, { rev: 1, text: "x" }]) {
    expect((await post(packages, body)).status, JSON.stringify(body)).toBe(422);
  }
  expect((await post(packages, { rev: 1 }, { cookie: COOKIE, origin: ORIGIN })).status).toBe(415);
  expect(
    (
      await fetch(packages, {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify({ rev: 1, pad: "x".repeat(2000) }),
      })
    ).status,
  ).toBe(413);
  expect(spy).not.toHaveBeenCalled();
});

it("answers 401 without a session, 404 for a malformed id and 403 from another site", async () => {
  const { draft, packages, teacherExport, studentExport, root, spy } = await fixture(async () => {
    throw new Error("the database is not reached");
  });
  expect((await fetch(draft)).status).toBe(401);
  expect((await fetch(teacherExport)).status).toBe(401);
  expect((await fetch(studentExport)).status).toBe(401);
  const anonymous = { origin: ORIGIN, "content-type": "application/json" };
  expect((await put(draft, { text: "Izmišljeno.", rev: null }, anonymous)).status).toBe(401);
  expect((await post(packages, { rev: 1 }, anonymous)).status).toBe(401);
  const blank = `${root}/teacher/works/%20/conclusion`;
  expect((await fetch(`${blank}/draft`, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect((await fetch(`${blank}/export`, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect(
    (await fetch(`${root}/works/%20/conclusion/export`, { headers: { cookie: COOKIE } })).status,
  ).toBe(404);
  expect((await post(`${blank}/packages`, { rev: 1 })).status).toBe(404);
  const foreign = { ...HEADERS, origin: "https://drugo.example.invalid" };
  expect((await put(draft, { text: "Izmišljeno.", rev: null }, foreign)).status).toBe(403);
  expect((await post(packages, { rev: 1 }, foreign)).status).toBe(403);
  expect(spy).not.toHaveBeenCalled();
});

it("maps the database refusals to closed answers", async () => {
  for (const [code, status, wire] of [
    ["ZD401", 401, "unauthorized"],
    ["ZD403", 404, "not_found"],
    ["ZD409", 409, "conflict"],
    ["ZD422", 422, "invalid_input"],
    ["XX000", 503, "unavailable"],
  ] as const) {
    const { draft, packages, teacherExport, studentExport } = await fixture(async () => {
      throw refusal(code);
    });
    const answers = [
      await put(draft, { text: "Izmišljeno.", rev: 7 }),
      await post(packages, { rev: 7 }),
    ];
    // A read has no conflict or invalid input of its own; those codes still map the same way.
    answers.push(await fetch(draft, { headers: { cookie: COOKIE } }));
    answers.push(await fetch(teacherExport, { headers: { cookie: COOKIE } }));
    answers.push(await fetch(studentExport, { headers: { cookie: COOKIE } }));
    for (const answer of answers) {
      expect(answer.status, code).toBe(status);
      expect(await codeOf(answer)).toBe(wire);
    }
    await running?.close();
    running = undefined;
  }
});

it("answers 503, never a broken body, for a row of an unexpected shape", async () => {
  const good: Pkg = { id: ID1, version: 1, body: "Izmišljeno.", at: T2, sha: sha("Izmišljeno.") };
  const draftRow: Draft = { body: "Izmišljeno.", rev: "4", at: T1 };
  const broken: [string, object[]][] = [
    ["a revision that is not a decimal", [stateRow({ ...draftRow, rev: "4.5" }, null)]],
    ["a revision past a safe integer", [stateRow({ ...draftRow, rev: "90071992547409930" }, null)]],
    ["a revision as a number", [withColumn(stateRow(draftRow, null), "draft_rev", 4)]],
    ["a draft without its revision", [withColumn(stateRow(draftRow, null), "draft_rev", null)]],
    ["a digest that is not hex", [stateRow(null, { ...good, sha: "Z".repeat(64) })]],
    ["a version of 0", [stateRow(null, { ...good, version: 0 })]],
    ["an id that is not a UUID", [stateRow(null, { ...good, id: "izmisljeni" })]],
    ["a package without its digest", [withColumn(stateRow(null, good), "package_sha256", null)]],
    ["two rows", [stateRow(null, null), stateRow(null, null)]],
    ["no row", []],
  ];
  for (const [label, rows] of broken) {
    const { draft } = await fixture(async () => rows);
    const answer = await fetch(draft, { headers: { cookie: COOKIE } });
    expect(answer.status, label).toBe(503);
    expect(await codeOf(answer)).toBe("unavailable");
    await running?.close();
    running = undefined;
  }
  // A publication must answer its own package; the student read must be one well-formed package.
  {
    const { packages } = await fixture(async () => [stateRow(draftRow, good, null)]);
    expect((await post(packages, { rev: 4 })).status).toBe(503);
    await running?.close();
    running = undefined;
  }
  {
    const row = Object.fromEntries(packageColumns("package", { ...good, sha: "0".repeat(63) }));
    const { studentExport } = await fixture(async () => [row]);
    expect((await fetch(studentExport, { headers: { cookie: COOKIE } })).status).toBe(503);
  }
});

it("never puts the draft or its revision into the teacher's export", async () => {
  const pkg: Pkg = {
    id: ID2,
    version: 2,
    body: "Izmišljena objava.",
    at: T2,
    sha: sha("Izmišljena objava."),
  };
  const { teacherExport } = await fixture(async () => [
    stateRow({ body: "Izmišljeni tajni nacrt.", rev: "9", at: T1 }, pkg),
  ]);
  const file = await fetch(teacherExport, { headers: { cookie: COOKIE } });
  expect(file.status).toBe(200);
  const raw = await file.text();
  expect(raw).not.toContain("tajni nacrt");
  expect(Object.keys(JSON.parse(raw) as object).sort()).toEqual([
    "contentSha256",
    "documentId",
    "format",
    "packageId",
    "publishedAt",
    "text",
    "version",
  ]);
  expect(file.headers.get("content-disposition")).toBe(
    'attachment; filename="zavrsni-osvrt-v2.json"',
  );
});

// ARH-C1: the route for the submission the teacher saw. The comparison under the lock is in
// db/main/tests/428-assessment-expected-submission.sql and in the race tests.
const SEEN = "00000000-0000-4000-8000-000000000a01";
/** The calls of the act itself, without the session's touch that follows a successful answer. */
const acts = (spy: {
  readonly mock: { readonly calls: readonly (readonly [string, ...unknown[]])[] };
}) => spy.mock.calls.filter(([sql]) => !sql.includes("touch_current_session("));

it("saves the draft at a revision only for the submission the teacher saw", async () => {
  const { draft, spy } = await fixture(async (sql, values) => {
    if (sql.includes("hold_shown_submission(")) {
      if (values?.[1] !== SEEN && values?.[1] !== null) throw refusal("ZD409");
      return [{}];
    }
    return [stateRow({ body: "Izmišljeno.", rev: "1", at: T1 }, null)];
  });
  const input = { text: "Izmišljeno.", rev: null };
  for (const expectedSubmissionId of [SEEN, null]) {
    spy.mockClear();
    expect((await put(draft, { ...input, expectedSubmissionId })).status).toBe(200);
    expect(acts(spy).map(([, values]) => values)).toEqual([
      [DOCUMENT, expectedSubmissionId],
      [DOCUMENT, "Izmišljeno.", null],
    ]);
  }
  spy.mockClear();
  expect((await put(draft, input)).status).toBe(200);
  expect(acts(spy)).toHaveLength(1); // a client that names no submission: as before
  const other = SEEN.replace("a01", "a02");
  const outdated = await put(draft, { ...input, expectedSubmissionId: other });
  expect(outdated.status).toBe(409);
  expect(((await outdated.json()) as { code: string }).code).toBe("conflict");
  expect((await put(draft, { ...input, expectedSubmissionId: "nije-uuid" })).status).toBe(422);
});

// ED-PREDANO-STUDENT-OSVRT-SRV: the withdrawal of the package the teacher was shown. The rules are
// pgTAP's (db/main/tests/449-work-conclusion-withdrawal.sql); here the adapter alone.
it("withdraws the package the teacher was shown and answers the state without one", async () => {
  const { root, spy } = await fixture(async () => [
    stateRow({ body: "Nacrt ostaje.", rev: "8", at: T1 }, null),
  ]);
  const url = `${root}/teacher/works/${DOCUMENT}/conclusion/withdraw`;
  const answer = await post(url, { expectedPackageId: ID1 });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({
    draft: { text: "Nacrt ostaje.", rev: 8, updatedAt: "2026-12-13T08:00:00.000Z" },
    published: null,
  });
  expect(acts(spy)).toEqual([
    [
      expect.stringContaining("collaboration.withdraw_work_conclusion($1, $2::uuid)"),
      [DOCUMENT, ID1],
    ],
  ]);
});

it("refuses a withdrawal without a session, an id or this origin before the database", async () => {
  const { root, spy } = await fixture(async () => {
    throw new Error("the database is not reached");
  });
  const url = `${root}/teacher/works/${DOCUMENT}/conclusion/withdraw`;
  const good = { expectedPackageId: ID1 };
  for (const body of [
    {},
    { expectedPackageId: null },
    { expectedPackageId: "x" },
    { ...good, reason: "x" },
  ])
    expect((await post(url, body)).status, JSON.stringify(body)).toBe(422);
  const anonymous = { origin: ORIGIN, "content-type": "application/json" };
  expect((await post(url, good, anonymous)).status).toBe(401);
  expect(
    (await post(url, good, { ...HEADERS, origin: "https://drugo.example.invalid" })).status,
  ).toBe(403);
  expect((await post(url, good, { cookie: COOKIE, origin: ORIGIN })).status).toBe(415);
  expect((await post(url, { ...good, pad: "x".repeat(2000) })).status).toBe(413);
  expect((await post(`${root}/teacher/works/%20/conclusion/withdraw`, good)).status).toBe(404);
  expect(spy).not.toHaveBeenCalled();
});

it("maps the refusals of a withdrawal, and an answer that still has a package is 503", async () => {
  const kept: Pkg = { id: ID1, version: 1, body: "Osvrt.", at: T2, sha: sha("Osvrt.") };
  const cases: [Query, number][] = [
    ...(
      [
        ["ZD401", 401],
        ["ZD403", 404],
        ["ZD409", 409],
        ["ZD422", 422],
        ["XX000", 503],
      ] as const
    ).map(([code, status]): [Query, number] => [
      async () => {
        throw refusal(code);
      },
      status,
    ]),
    [async () => [stateRow(null, kept)], 503],
    [async () => [], 503],
  ];
  for (const [query, status] of cases) {
    const { root } = await fixture(query);
    const url = `${root}/teacher/works/${DOCUMENT}/conclusion/withdraw`;
    expect((await post(url, { expectedPackageId: ID1 })).status).toBe(status);
    await running?.close();
    running = undefined;
  }
});
