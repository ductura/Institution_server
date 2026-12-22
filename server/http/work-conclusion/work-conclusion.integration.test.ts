import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkConclusionRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

// SRV-PREDANO-4: the HTTP adapter of the mentor's closing review. The database
// is a fake withActor; who may is decided by the RPCs (pgTAP 356), so here the
// adapter is checked for its mapping, its input rules and its answers.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const T1 = new Date("2026-12-13T08:00:00.000Z");
const T2 = new Date("2026-12-13T09:30:00.000Z");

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
    routes: createWorkConclusionRoutesFor({ withActor: withRefs(withActor) }),
  });
  const root = `http://127.0.0.1:${running.port}/api/v1`;
  return {
    teacher: `${root}/teacher/works/${DOCUMENT}/conclusion`,
    publish: `${root}/teacher/works/${DOCUMENT}/conclusion/publish`,
    student: `${root}/works/${DOCUMENT}/conclusion`,
    root,
    spy,
  };
}

const refusal = (code: string) => Object.assign(new Error("refused"), { code });
// The database answers snake_case keys; built from pairs (naming-convention).
const view = (draft: [string, Date] | null, published: [string, Date] | null) =>
  Object.fromEntries([
    ["draft_body", draft?.[0] ?? null],
    ["draft_updated_at", draft?.[1] ?? null],
    ["published_body", published?.[0] ?? null],
    ["published_at", published?.[1] ?? null],
  ]);
const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const post = (url: string, headers: Record<string, string> = { cookie: COOKIE, origin: ORIGIN }) =>
  fetch(url, { method: "POST", headers });

it("keeps a draft, publishes it, and shows the student only the publication", async () => {
  let draft: [string, Date] | null = null;
  let published: [string, Date] | null = null;
  const { teacher, publish, student, spy } = await fixture(async (sql, values) => {
    if (sql.includes("teacher_work_conclusion(")) return [view(draft, published)];
    if (sql.includes("save_work_conclusion_draft(")) {
      draft = values?.[1] === null ? null : [String(values?.[1]), T1];
      return [view(draft, published)];
    }
    if (sql.includes("publish_work_conclusion(")) {
      if (draft === null) throw refusal("ZD409");
      published = [draft[0], T2];
      return [view(draft, published)];
    }
    if (sql.includes("student_work_conclusion(")) {
      return published === null
        ? []
        : [
            Object.fromEntries([
              ["body", published[0]],
              ["published_at", published[1]],
            ]),
          ];
    }
    throw new Error(`unexpected ${sql}`);
  });

  const empty = await fetch(teacher, { headers: { cookie: COOKIE } });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ draft: null, published: null });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("teacher_work_conclusion($1)"), [
    DOCUMENT,
  ]);

  // Before a publication the student reads 404, as everyone without a relation.
  const before = await fetch(student, { headers: { cookie: COOKIE } });
  expect(before.status).toBe(404);
  expect(((await before.json()) as { code: string }).code).toBe("not_found");

  const nothing = await post(publish);
  expect(nothing.status).toBe(409);
  expect(((await nothing.json()) as { code: string }).code).toBe("conflict");

  const text = "Izmišljeni osvrt: rad je jasan.\n\tPreporuka: proširiti zaključak.";
  const saved = await put(teacher, { text });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    draft: { text, updatedAt: "2026-12-13T08:00:00.000Z" },
    published: null,
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("save_work_conclusion_draft($1, $2)"), [
    DOCUMENT,
    text,
  ]);
  const stillHidden = await fetch(student, { headers: { cookie: COOKIE } });
  expect(stillHidden.status).toBe(404); // a draft never reaches the student

  const done = await post(publish);
  expect(done.status).toBe(200);
  expect(await done.json()).toEqual({
    draft: { text, updatedAt: "2026-12-13T08:00:00.000Z" },
    published: { text, publishedAt: "2026-12-13T09:30:00.000Z" },
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("publish_work_conclusion($1)"), [
    DOCUMENT,
  ]);

  const read = await fetch(student, { headers: { cookie: COOKIE } });
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual({ text, publishedAt: "2026-12-13T09:30:00.000Z" });

  const cleared = await put(teacher, { text: null });
  expect(await cleared.json()).toEqual({
    draft: null,
    published: { text, publishedAt: "2026-12-13T09:30:00.000Z" },
  });
});

it("refuses a bad text before the database, and any field but text", async () => {
  const { teacher, spy } = await fixture(async () => [view(null, null)]);
  for (const body of [
    { text: "" },
    { text: "   \n\t" },
    { text: "Izmi\u0001šljeno" },
    { text: "Izmi‮šljeno" },
    { text: "Izmi⁦šljeno" },
    { text: "é" },
    { text: "a".repeat(8001) },
    { text: 7 },
    { text: "Izmišljeno.", grade: 5 },
    {},
  ]) {
    const answer = await put(teacher, body);
    expect(answer.status, JSON.stringify(body).slice(0, 40)).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
  const longest = await put(teacher, { text: "a".repeat(8000) });
  expect(longest.status).toBe(200); // the database fake answers an empty view
  const plain = await fetch(teacher, {
    method: "PUT",
    headers: { ...HEADERS, "content-type": "text/plain" },
    body: "Izmišljeno.",
  });
  expect(plain.status).toBe(415);
  const broken = await fetch(teacher, { method: "PUT", headers: HEADERS, body: '{"text":' });
  expect(broken.status).toBe(400);
});

it("answers 401 without a session and 404 for a malformed id, without the database", async () => {
  const { teacher, publish, student, root, spy } = await fixture(async () => [view(null, null)]);
  expect((await fetch(teacher)).status).toBe(401);
  expect((await fetch(student)).status).toBe(401);
  expect(
    (
      await put(
        teacher,
        { text: "Izmišljeno." },
        { origin: ORIGIN, "content-type": "application/json" },
      )
    ).status,
  ).toBe(401);
  expect((await post(publish, { origin: ORIGIN })).status).toBe(401);
  const bad = `${root}/teacher/works/%20razmak/conclusion`;
  expect((await fetch(bad, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect(
    (await fetch(`${root}/works/%20razmak/conclusion`, { headers: { cookie: COOKIE } })).status,
  ).toBe(404);
  expect(spy).not.toHaveBeenCalled();
});

it("refuses a mutation from another site before the database", async () => {
  const { teacher, publish, spy } = await fixture(async () => [view(null, null)]);
  expect(
    (
      await put(
        teacher,
        { text: "Izmišljeno." },
        { cookie: COOKIE, "content-type": "application/json" },
      )
    ).status,
  ).toBe(403);
  expect(
    (await post(publish, { cookie: COOKIE, origin: "https://drugo.example.invalid" })).status,
  ).toBe(403);
  expect(spy).not.toHaveBeenCalled();
});

it("maps the database refusals to closed answers and a malformed row to 503", async () => {
  const cases: [string, number, string][] = [
    ["ZD401", 401, "unauthorized"],
    ["ZD403", 404, "not_found"],
    ["ZD409", 409, "conflict"],
    ["ZD422", 422, "invalid_input"],
    ["XX000", 503, "unavailable"],
  ];
  for (const [code, status, wire] of cases) {
    const { teacher, publish, student } = await fixture(async () => {
      throw refusal(code);
    });
    const answers = [
      await fetch(teacher, { headers: { cookie: COOKIE } }),
      await put(teacher, { text: "Izmišljeno." }),
      await post(publish),
      await fetch(student, { headers: { cookie: COOKIE } }),
    ];
    for (const answer of answers) {
      expect(answer.status, code).toBe(status);
      const body = (await answer.json()) as Record<string, unknown>;
      expect(body.code).toBe(wire);
      expect(JSON.stringify(body)).not.toContain(code); // never the SQLSTATE
    }
    await running?.close();
    running = undefined;
  }

  // A draft without its time, two rows, a publication without its draft: unavailable.
  for (const rows of [
    [view(null, null), view(null, null)],
    [
      Object.fromEntries([
        ["draft_body", "Izmišljeno."],
        ["draft_updated_at", null],
        ["published_body", null],
        ["published_at", null],
      ]),
    ],
    [view(null, ["Izmišljeno.", T2])],
  ]) {
    const { publish } = await fixture(async () => rows);
    expect((await post(publish)).status).toBe(503);
    await running?.close();
    running = undefined;
  }
  const { student } = await fixture(async () => [
    Object.fromEntries([
      ["body", ""],
      ["published_at", T2],
    ]),
  ]);
  expect((await fetch(student, { headers: { cookie: COOKIE } })).status).toBe(503);
});

// ARH-C1: the route for the submission the teacher saw. The comparison under the lock is in
// db/main/tests/428-assessment-expected-submission.sql and in the race tests.
const SEEN = "00000000-0000-4000-8000-000000000a01";
/** The calls of the act itself, without the session's touch that follows a successful answer. */
const acts = (spy: {
  readonly mock: { readonly calls: readonly (readonly [string, ...unknown[]])[] };
}) => spy.mock.calls.filter(([sql]) => !sql.includes("touch_current_session("));

it("saves the draft for the submission the teacher saw, or for a work shown without one", async () => {
  const text = "Izmišljeni osvrt.";
  const { teacher, spy } = await fixture(async (sql, values) => {
    if (sql.includes("hold_shown_submission(")) {
      if (values?.[1] !== SEEN && values?.[1] !== null) throw refusal("ZD409");
      return [{}];
    }
    return [view([text, T1], null)];
  });
  const url = `${teacher}/submission`;
  for (const expectedSubmissionId of [SEEN, null]) {
    spy.mockClear();
    const saved = await put(url, { text, expectedSubmissionId });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ draft: { text }, published: null });
    expect(acts(spy)).toEqual([
      [expect.stringContaining("hold_shown_submission("), [DOCUMENT, expectedSubmissionId]],
      [expect.stringContaining("save_work_conclusion_draft("), [DOCUMENT, text]],
    ]);
  }

  spy.mockClear();
  const other = SEEN.replace("a01", "a02");
  const outdated = await put(url, { text, expectedSubmissionId: other });
  expect(outdated.status).toBe(409);
  expect(((await outdated.json()) as { code: string }).code).toBe("conflict");
  expect(acts(spy)).toHaveLength(1);

  spy.mockClear();
  expect((await put(teacher, { text, expectedSubmissionId: SEEN })).status).toBe(422);
  expect((await put(url, { text })).status).toBe(422);
  expect((await put(url, { text, expectedSubmissionId: "nije-uuid" })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
});

// ARH-S9b: the key itself is tested in db/main/tests/490-request-key-work-conclusion-publication.sql.
const KEY = "00000000-0000-4000-8000-00000000AB01";
const postJson = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });

it("publishes once per request key, and answers the repeat even when the draft is gone", async () => {
  const text = "Izmišljeni osvrt.";
  let draft: [string, Date] | null = [text, T1];
  const { publish, spy } = await fixture(async (sql, values) => {
    if (sql.includes("touch_current_session(")) return [];
    if (values?.[2] !== SEEN) throw refusal("ZD409");
    return [view(draft, [text, T2])];
  });
  const url = `${publish}/submission`;
  const published = { text, publishedAt: T2.toISOString() };
  const first = await postJson(url, { expectedSubmissionId: SEEN, requestKey: KEY });
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ draft: { text }, published });
  draft = null;
  const again = await postJson(url, { expectedSubmissionId: SEEN, requestKey: KEY.toLowerCase() });
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ draft: null, published });
  const call = [
    expect.stringContaining("publish_work_conclusion_for_submission_with_key("),
    [DOCUMENT, KEY.toLowerCase(), SEEN],
  ];
  expect(acts(spy)).toEqual([call, call]);

  const other = await postJson(url, {
    expectedSubmissionId: SEEN.replace("a01", "a02"),
    requestKey: KEY,
  });
  expect(other.status).toBe(409);
  expect(((await other.json()) as { code: string }).code).toBe("conflict");

  spy.mockClear();
  for (const body of [
    { expectedSubmissionId: SEEN, requestKey: "nije-uuid" },
    { expectedSubmissionId: SEEN, requestKey: null },
    { requestKey: KEY },
  ]) {
    expect((await postJson(url, body)).status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
});
