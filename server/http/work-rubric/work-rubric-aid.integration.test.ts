import { afterEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkRubricAidRoutesFor } from "./aid.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

// STUDIO-07-SRV: the HTTP edge of the teacher's own linked passages and reasoned examples per
// criterion of a work. The database is a stand-in that answers as the RPCs do; the rules
// themselves are in db/main/tests/384-work-rubric-aid.sql.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "F".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const EXAMPLE = {
  kind: "good",
  title: "Izmišljeni navod",
  text: "Izmišljeni odlomak.\nDrugi redak.",
  why: "Izmišljeno obrazloženje.",
};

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
    routes: createWorkRubricAidRoutesFor({ withActor: withRefs(withActor) }),
  });
  const work = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}`;
  return {
    list: `${work}/rubric-aids`,
    passages: (id: string) => `${work}/rubric/${id}/passages`,
    examples: (id: string) => `${work}/rubric/${id}/examples`,
    spy,
  };
}

const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const row = (id: string, passages: unknown[] = [], examples: unknown[] = [], version = 3) => ({
  version,
  id,
  passages,
  examples,
});

it("reads the aids of the latest version in order and replaces the passages and the examples", async () => {
  const state = new Map<string, { passages: unknown[]; examples: unknown[] }>();
  const { list, passages, examples, spy } = await fixture(async (sql, values) => {
    if (sql.includes("list_work_rubric_aid(")) {
      return ["tema", "ton"].map((id) => {
        const aid = state.get(id);
        return row(id, aid?.passages, aid?.examples);
      });
    }
    const id = String(values?.[1]);
    const aid = state.get(id) ?? { passages: [], examples: [] };
    const next = JSON.parse(String(values?.[3])) as unknown[];
    if (values?.[2] === "passages") aid.passages = next;
    else aid.examples = next;
    state.set(id, aid);
    return [row(id, aid.passages, aid.examples)];
  });
  const first = await fetch(list, { headers: { cookie: COOKIE } });
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("no-store");
  expect(await first.json()).toEqual({
    rubricVersion: 3,
    criteria: [
      { criterionId: "tema", passages: [], examples: [] },
      { criterionId: "ton", passages: [], examples: [] },
    ],
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("list_work_rubric_aid("), [DOCUMENT]);

  const linked = await put(passages("ton"), { passages: ["blok-1", "blok.2:a_b"] });
  expect(linked.status).toBe(200);
  expect(await linked.json()).toEqual({
    criterionId: "ton",
    passages: ["blok-1", "blok.2:a_b"],
    examples: [],
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("save_work_rubric_aid("), [
    DOCUMENT,
    "ton",
    "passages",
    JSON.stringify(["blok-1", "blok.2:a_b"]),
  ]);
  const kept = await put(examples("ton"), { examples: [EXAMPLE] });
  expect(await kept.json()).toEqual({
    criterionId: "ton",
    passages: ["blok-1", "blok.2:a_b"],
    examples: [EXAMPLE],
  });
  const reread = (await (await fetch(list, { headers: { cookie: COOKIE } })).json()) as {
    criteria: { criterionId: string; passages: string[]; examples: unknown[] }[];
  };
  expect(reread.criteria.map((c) => [c.passages.length, c.examples.length])).toEqual([
    [0, 0],
    [2, 1],
  ]);
  const cleared = await put(passages("ton"), { passages: [] });
  expect(await cleared.json()).toEqual({ criterionId: "ton", passages: [], examples: [EXAMPLE] });
});

it("answers the same 404 for the student, another teacher, an unknown work and criterion", async () => {
  const { list, passages, examples, spy } = await fixture(async () => {
    throw refusal("ZD403");
  });
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect((await put(passages("ton"), { passages: [] })).status).toBe(404);
  expect((await put(examples("ton"), { examples: [] })).status).toBe(404);
  // A criterion id that is no id at all never reaches the database.
  const before = spy.mock.calls.length;
  expect((await put(passages("Ocjena!"), { passages: [] })).status).toBe(404);
  expect((await put(examples("Ocjena!"), { examples: [] })).status).toBe(404);
  expect(spy.mock.calls.length).toBe(before);
  // A malformed work id is the same 404.
  expect((await fetch(list.replace(DOCUMENT, "%20"), { headers: { cookie: COOKIE } })).status).toBe(
    404,
  );
});

it("refuses before the database: no session, wrong body, repeated or bad passages, bad examples", async () => {
  const { list, passages, examples, spy } = await fixture(async () => [row("topic")]);
  expect((await fetch(list)).status).toBe(401);
  const noSession = { origin: ORIGIN, "content-type": "application/json" };
  expect((await put(passages("topic"), { passages: [] }, noSession)).status).toBe(401);
  expect((await put(examples("topic"), { examples: [] }, noSession)).status).toBe(401);
  for (const bad of [
    { passages: ["a", "a"] },
    { passages: ["a b"] },
    { passages: [""] },
    { passages: [1] },
    { passages: Array.from({ length: 21 }, (_, i) => `p${i}`) },
    { passages: [], extra: 1 },
    {},
  ]) {
    expect((await put(passages("topic"), bad)).status).toBe(422);
  }
  for (const bad of [
    { examples: [{ ...EXAMPLE, kind: "fine" }] },
    { examples: [{ ...EXAMPLE, score: 3 }] },
    { examples: [{ kind: "good", title: "a", text: "b" }] },
    { examples: [{ ...EXAMPLE, title: "   " }] },
    { examples: [{ ...EXAMPLE, title: "a\nb" }] },
    { examples: [{ ...EXAMPLE, text: "a\u0000b" }] },
    { examples: [{ ...EXAMPLE, why: "a‮b" }] },
    { examples: [{ ...EXAMPLE, text: "x".repeat(1601) }] },
    { examples: Array.from({ length: 9 }, () => EXAMPLE) },
  ]) {
    expect((await put(examples("topic"), bad)).status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
});

it("maps database refusals and malformed answers", async () => {
  let mode = "ZD422";
  const { list, passages } = await fixture(async (sql) => {
    if (mode === "empty" && sql.includes("list_")) return [];
    if (mode === "mixed" && sql.includes("list_")) {
      return [row("tema", [], [], 1), row("ton", [], [], 2)];
    }
    if (mode === "duplicate" && sql.includes("list_")) return [row("tema"), row("tema")];
    if (mode === "shape" && sql.includes("list_")) return [row("tema", ["a b"])];
    if (mode === "other" && sql.includes("save_")) return [row("ton")];
    throw refusal(mode);
  });
  expect((await put(passages("topic"), { passages: [] })).status).toBe(422);
  mode = "ZD401";
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(401);
  for (const bad of ["empty", "mixed", "duplicate", "shape"]) {
    mode = bad;
    expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(503);
  }
  mode = "other";
  expect((await put(passages("topic"), { passages: [] })).status).toBe(503);
  mode = "XX000";
  expect((await put(passages("topic"), { passages: [] })).status).toBe(503);
});

it("keeps the private aids out of every student-facing and export contract", () => {
  const ids = [
    "teacher.work-rubric-aids.get",
    "teacher.work-rubric-passages.put",
    "teacher.work-rubric-passages-for-submission.put",
    "teacher.work-rubric-passages-for-version.put",
    "teacher.work-rubric-examples.put",
    "teacher.work-rubric-examples-for-submission.put",
  ];
  expect(ROUTES.filter((route) => ids.includes(route.id)).map((route) => route.access)).toEqual([
    "course_teacher",
    "course_teacher",
    "course_teacher",
    "course_teacher",
    "course_teacher",
    "course_teacher",
  ]);
  const found = ROUTES.filter((route) => !ids.includes(route.id))
    .filter((route) => route.access !== "course_teacher" && route.access !== "teacher")
    .filter((route) =>
      /rubric-aids|rubric\/\{criterionId\}\/(passages|examples)/u.test(route.path),
    );
  expect(found.map((route) => route.id)).toEqual([]);
});

// ARH-C1: the route for the submission the teacher saw. The comparison under the lock is in
// db/main/tests/428-assessment-expected-submission.sql and in the race tests.
const SEEN = "00000000-0000-4000-8000-000000000a01";
/** The calls of the act itself, without the session's touch that follows a successful answer. */
const acts = (spy: {
  readonly mock: { readonly calls: readonly (readonly [string, ...unknown[]])[] };
}) => spy.mock.calls.filter(([sql]) => !sql.includes("touch_current_session("));

it.each(["passages", "examples"] as const)(
  "replaces the %s for the submission the teacher saw, or for a work shown without one",
  async (kind) => {
    const list = kind === "passages" ? ["blok-1"] : [EXAMPLE];
    const aids = await fixture(async (sql, values) => {
      if (sql.includes("hold_shown_submission(")) {
        if (values?.[1] !== SEEN && values?.[1] !== null) throw refusal("ZD409");
        return [{}];
      }
      return [kind === "passages" ? row("ton", list) : row("ton", [], list)];
    });
    const { spy } = aids;
    const old = aids[kind]("ton");
    const url = `${old}/submission`;
    for (const expectedSubmissionId of [SEEN, null]) {
      spy.mockClear();
      const saved = await put(url, { [kind]: list, expectedSubmissionId });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ criterionId: "ton", [kind]: list });
      expect(acts(spy)).toEqual([
        [expect.stringContaining("hold_shown_submission("), [DOCUMENT, expectedSubmissionId]],
        [
          expect.stringContaining("save_work_rubric_aid("),
          [DOCUMENT, "ton", kind, JSON.stringify(list)],
        ],
      ]);
    }

    spy.mockClear();
    const other = SEEN.replace("a01", "a02");
    const outdated = await put(url, { [kind]: list, expectedSubmissionId: other });
    expect(outdated.status).toBe(409);
    expect(await outdated.json()).toMatchObject({ code: "conflict" });
    expect(acts(spy)).toHaveLength(1);

    spy.mockClear();
    expect((await put(old, { [kind]: list, expectedSubmissionId: SEEN })).status).toBe(422);
    expect((await put(url, { [kind]: list })).status).toBe(422);
    expect((await put(url, { [kind]: list, expectedSubmissionId: "nije-uuid" })).status).toBe(422);
    expect(spy).not.toHaveBeenCalled();
  },
);

it("checks both the shown submission and rubric version before replacing passages", async () => {
  let version = 0;
  let writes = 0;
  const { passages, spy } = await fixture(async (sql, values) => {
    if (sql.includes("hold_shown_submission(")) {
      if (values?.[1] !== SEEN) throw refusal("ZD409");
      return [{}];
    }
    if (sql.includes("list_work_rubric_aid(")) return [row("topic", [], [], version)];
    if (sql.includes("save_work_rubric_aid(")) writes++;
    return [row("topic", ["blok-1"], [], version)];
  });
  const old = passages("topic") + "/submission";
  const url = old + "/version";
  const body = { passages: ["blok-1"], expectedSubmissionId: SEEN };
  for (const expectedRubricVersion of [null, -1, 0.1, 2_147_483_648, "0", undefined]) {
    expect((await put(url, { ...body, expectedRubricVersion })).status).toBe(422);
  }
  expect((await put(url, { passages: [], expectedRubricVersion: 0 })).status).toBe(422);
  expect((await put(old, { ...body, expectedRubricVersion: 0 })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
  expect((await put(url, { ...body, expectedRubricVersion: 0 })).status).toBe(200);
  expect(acts(spy).map(([sql]) => sql)).toEqual([
    expect.stringContaining("hold_shown_submission("),
    expect.stringContaining("list_work_rubric_aid("),
    expect.stringContaining("save_work_rubric_aid("),
  ]);
  version = 1;
  const stale = await put(url, { ...body, expectedRubricVersion: 0 });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "conflict" });
  expect(
    (await put(url, { ...body, expectedSubmissionId: null, expectedRubricVersion: 1 })).status,
  ).toBe(409);
  expect(writes).toBe(1);
  expect((await put(url, { ...body, expectedRubricVersion: 1 })).status).toBe(200);
  expect((await put(old, body)).status).toBe(200);
  expect(writes).toBe(3);
});
