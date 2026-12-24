// The edge of the five channels of mentoring (STUDIO-13-SRV) on a real server
// with the real pipeline, over a fake port: the vectors of the fourteen
// contracts, the answers before the port (401, 404 for a path that is no id,
// 415, 400, 422), the mapping of each body to a call of the port, the grouping
// of the reads, the port's refusals mapped to statuses and 503 for a throw or a
// reading the contract does not allow. Who may and whose turn it is are the
// database's (20261225200000); studio-mentoring.pg.integration.test.ts runs it.
// All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { StudioMentoring } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createStudioMentoringRoutes, prepRoundsOf, proposalsOf } from "./index.ts";

type Body = Record<string, unknown>;
type Vector = {
  name: string;
  kind: string;
  code?: string;
  request: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    body?: Body;
    rawBody?: string;
  };
  response: { status: number; body?: Body };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const ORIGIN = "https://ductura.example.invalid";
const WORK = "izmisljeni-rad-0001";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const GUIDE = "00000000-0000-4000-8000-0000000000b1";
// The vectors show an illustrative token; the edge takes only the 43 characters of a real one.
const TOKEN = "A".repeat(43);
const headersOf = (v: Vector): Record<string, string> =>
  Object.fromEntries(
    Object.entries(v.request.headers ?? {}).map(([k, value]) =>
      k === "cookie" ? [k, `__Host-ductus_session=${TOKEN}`] : [k, value],
    ),
  );

type Call = { method: string; args: unknown[] };
const calls: Call[] = [];
let answers: Record<string, (...args: never[]) => unknown> = {};
const method =
  (name: string, fallback: () => unknown) =>
  (...args: unknown[]) => {
    calls.push({ method: name, args });
    return Promise.resolve((answers[name] ?? fallback)(...(args as never[])));
  };
const written =
  (extra: Body = {}) =>
  () => ({ status: "written", ...extra });
const makePort = (): StudioMentoring =>
  ({
    prep: {
      read: method("prep.read", () => ({ status: "ok", events: [] })),
      act: method("prep.act", written({ round: 1, step: 1, revision: 1 })),
    },
    twoMentors: {
      read: method("twoMentors.read", () => ({ status: "ok", events: [] })),
      act: method("twoMentors.act", written({ proposal: 1, step: 1, revision: 1 })),
    },
    readingNotes: {
      list: method("readingNotes.list", () => ({ status: "ok", notes: [] })),
      add: method("readingNotes.add", written({ id: GUIDE })),
      setVisibility: method("readingNotes.setVisibility", written({ id: GUIDE })),
      withdraw: method("readingNotes.withdraw", written({ id: GUIDE })),
    },
    agreements: {
      list: method("agreements.list", () => ({ status: "ok", agreements: [] })),
      create: method("agreements.create", written({ id: GUIDE, revision: 1 })),
      update: method("agreements.update", written({ id: GUIDE, revision: 2 })),
      complete: method("agreements.complete", written({ id: GUIDE, revision: 2 })),
    },
    groupGuides: {
      listForTeacher: method("groupGuides.listForTeacher", () => ({ status: "ok", guides: [] })),
      publish: method("groupGuides.publish", written({ id: GUIDE })),
      withdraw: method("groupGuides.withdraw", written({ id: GUIDE })),
      listForStudent: method("groupGuides.listForStudent", () => ({ status: "ok", guides: [] })),
      markStep: method("groupGuides.markStep", written({ done: [] })),
    },
  }) as StudioMentoring;

let running: Running | undefined;
async function start(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createStudioMentoringRoutes(makePort()),
  });
  return `http://127.0.0.1:${running.port}`;
}
afterEach(async () => {
  calls.length = 0;
  answers = {};
  await running?.close();
  running = undefined;
});

const problem = async (got: Response) => ((await got.json()) as { code: string }).code;
const send = (base: string, v: Vector, path: string, body?: string) =>
  fetch(base + path, {
    method: "POST",
    headers: headersOf(v),
    body: body ?? v.request.rawBody ?? JSON.stringify(v.request.body),
  });
const vector = (list: Vector[], name: string) => list.find((v) => v.name === name)!;
const asList = (value: unknown) => value as Body[];

// The reads: the vector's body is what the edge must send for the port's rows.
type Read = {
  id: string;
  path: string;
  port: string;
  rows: (body: Body) => Body;
  corrupt: (body: Body) => Body;
};
const flat = (steps: Body[], key: "round" | "proposal", n: unknown, fields: (s: Body) => Body) =>
  steps.map((s) => ({ [key]: n, ...fields(s) }));
const READS: Read[] = [
  {
    id: "work.prep.get",
    path: `/api/v1/works/${WORK}/prep`,
    port: "prep.read",
    rows: (body) => ({
      status: "ok",
      events: asList(body.rounds).flatMap((r) =>
        flat(asList(r.steps), "round", r.round, (s) => ({
          step: s.step,
          kind: s.kind,
          items: s.items,
          body: s.text,
          own: s.own,
        })),
      ),
    }),
    corrupt: (rows) => ({ status: "ok", events: [{ ...asList(rows.events)[0], kind: "ask" }] }),
  },
  {
    id: "teacher.two-mentors.get",
    path: `/api/v1/teacher/works/${WORK}/two-mentors`,
    port: "twoMentors.read",
    rows: (body) => ({
      status: "ok",
      events: asList(body.proposals).flatMap((p) =>
        flat(asList(p.steps), "proposal", p.proposal, (s) => ({
          step: s.step,
          kind: s.kind,
          body: s.text,
          anchor: s.anchor,
          own: s.own,
          mentor: s.mentor,
        })),
      ),
    }),
    corrupt: (rows) => ({
      status: "ok",
      events: [{ ...asList(rows.events)[0], anchor: { x: 1 } }],
    }),
  },
  {
    id: "work.reading-notes.get",
    path: `/api/v1/works/${WORK}/reading-notes`,
    port: "readingNotes.list",
    rows: (body) => ({
      status: "ok",
      notes: asList(body.notes).map((n) => ({ ...n, body: n.text, text: undefined })),
    }),
    corrupt: (rows) => ({ status: "ok", notes: [{ ...asList(rows.notes)[0], aspect: "style" }] }),
  },
  {
    id: "work.agreements.get",
    path: `/api/v1/works/${WORK}/agreements`,
    port: "agreements.list",
    rows: (body) => ({
      status: "ok",
      agreements: asList(body.agreements).map((a) => ({ ...a, body: a.text, text: undefined })),
    }),
    corrupt: (rows) => ({
      status: "ok",
      agreements: [{ ...asList(rows.agreements)[0], state: "finished" }],
    }),
  },
  {
    id: "teacher.group-guides.get",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/group-guides`,
    port: "groupGuides.listForTeacher",
    rows: (body) => ({ status: "ok", guides: body.guides }),
    corrupt: (rows) => ({ status: "ok", guides: [{ ...asList(rows.guides)[0], steps: [] }] }),
  },
  {
    id: "student.group-guides.get",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/group-guides`,
    port: "groupGuides.listForStudent",
    rows: (body) => ({ status: "ok", guides: body.guides }),
    corrupt: (rows) => ({ status: "ok", guides: [{ ...asList(rows.guides)[0], done: [0] }] }),
  },
];

describe.each(READS)("$id", (read) => {
  const vectors = load(read.id);
  const base = vector(vectors, "none");
  it.each(vectors.filter((v) => v.kind === "success").map((v) => v.name))(
    "answers vector %s, grouping the port's rows",
    async (name) => {
      const v = vector(vectors, name);
      answers[read.port] = () => read.rows(v.response.body!);
      const got = await fetch((await start()) + read.path, { headers: headersOf(v) });
      expect(got.status).toBe(200);
      expect(got.headers.get("cache-control")).toBe("no-store");
      expect(await got.json()).toEqual(v.response.body);
      expect(calls.map((c) => c.method)).toEqual([read.port]);
    },
  );

  it("asks the port with the session token and the id of the path, nothing else", async () => {
    await fetch((await start()) + read.path, { headers: headersOf(base) });
    const id = read.path.includes("assignments") ? ASSIGNMENT : WORK;
    expect(calls).toEqual([{ method: read.port, args: [TOKEN, id] }]);
  });

  it("401 without a session, before the port", async () => {
    const got = await fetch((await start()) + read.path);
    expect(got.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no id, before the port", async () => {
    const bad = read.path.includes("assignments")
      ? read.path.replace(ASSIGNMENT, "nije-uuid")
      : read.path.replace(WORK, "%00");
    const got = await fetch((await start()) + bad, { headers: headersOf(base) });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["unauthenticated", 401, "unauthorized"],
    ["conflict", 409, "conflict"],
    ["invalid", 422, "invalid_input"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    answers[read.port] = () => ({ status });
    const got = await fetch((await start()) + read.path, { headers: headersOf(base) });
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    answers[read.port] = () => {
      throw new Error("izmišljeni kvar");
    };
    const got = await fetch((await start()) + read.path, { headers: headersOf(base) });
    expect(got.status).toBe(503);
    expect(await problem(got)).toBe("unavailable");
  });

  it("503 for a reading the contract does not allow", async () => {
    const full = vectors.find((v) => v.kind === "success" && v.name !== "none")!;
    answers[read.port] = () => read.corrupt(read.rows(full.response.body!));
    const got = await fetch((await start()) + read.path, { headers: headersOf(base) });
    expect(got.status).toBe(503);
    expect(await problem(got)).toBe("unavailable");
  });
});

describe("the grouping of the reads", () => {
  it("names a round confirmed only by its last step", () => {
    const step = (round: number, step: number, kind: "plan" | "reflect" | "confirm") => ({
      round,
      step,
      kind,
      items: kind === "plan" ? ["a"] : null,
      body: null,
      own: false,
    });
    const { revision, rounds } = prepRoundsOf([
      step(1, 1, "plan"),
      step(1, 2, "confirm"),
      step(2, 1, "plan"),
    ]);
    expect(revision).toBe(3);
    expect(rounds.map((r) => [r.round, r.state])).toEqual([
      [1, "confirmed"],
      [2, "open"],
    ]);
  });

  it("names a proposal open, returned or agreed by its last step", () => {
    const step = (proposal: number, step: number, kind: "propose" | "return" | "agree") => ({
      proposal,
      step,
      kind,
      body: "Izmišljeno.",
      anchor: null,
      own: false,
      mentor: 1,
    });
    const { proposals } = proposalsOf([
      step(1, 1, "propose"),
      step(2, 1, "propose"),
      step(2, 2, "return"),
      step(3, 1, "propose"),
      step(3, 2, "agree"),
    ]);
    expect(proposals.map((p) => [p.proposal, p.state])).toEqual([
      [1, "open"],
      [2, "returned"],
      [3, "agreed"],
    ]);
  });
});

// The writes: each success vector must reach the port as this call.
type Write = {
  id: string;
  path: string;
  params?: [string, string];
  /** The port call a vector's body makes. */
  call: (body: Body) => Call;
  /** A vector name and a text field whose bad text is 422 before the port. */
  text: [string, string][];
};
const T = (m: string, ...args: unknown[]): Call => ({ method: m, args: [TOKEN, ...args] });
const WRITES: Write[] = [
  {
    id: "teacher.prep.post",
    path: `/api/v1/teacher/works/${WORK}/prep`,
    call: (b) =>
      T("prep.act", WORK, {
        round: b.round,
        after: b.after,
        kind: b.action,
        items: b.action === "plan" ? b.items : null,
        body: b.action === "plan" ? null : b.text,
      }),
    text: [
      ["extra", "text"],
      ["plan", "items"],
    ],
  },
  {
    id: "student.prep.post",
    path: `/api/v1/student/works/${WORK}/prep`,
    call: (b) =>
      T("prep.act", WORK, {
        round: b.round,
        after: b.after,
        kind: "reflect",
        items: null,
        body: b.reflection,
      }),
    text: [["reflected", "reflection"]],
  },
  {
    id: "teacher.two-mentors.post",
    path: `/api/v1/teacher/works/${WORK}/two-mentors`,
    call: (b) =>
      T("twoMentors.act", WORK, {
        proposal: b.proposal,
        after: b.after,
        kind: b.action,
        body: b.text,
        anchor: "anchor" in b ? b.anchor : null,
      }),
    text: [["propose", "text"]],
  },
  {
    id: "teacher.reading-note.post",
    path: `/api/v1/teacher/works/${WORK}/reading-notes`,
    call: (b) =>
      b.action === "add"
        ? T("readingNotes.add", WORK, {
            aspect: b.aspect,
            visibility: b.visibility,
            body: b.text,
            anchor: b.anchor,
          })
        : b.action === "visibility"
          ? T("readingNotes.setVisibility", WORK, b.id, b.visibility)
          : T("readingNotes.withdraw", WORK, b.id),
    text: [["added", "text"]],
  },
  {
    id: "teacher.agreement.post",
    path: `/api/v1/teacher/works/${WORK}/agreements`,
    call: (b) =>
      b.action === "create"
        ? T("agreements.create", WORK, { body: b.text, before: b.before, after: b.after })
        : T("agreements.update", WORK, b.id, b.revision, {
            state: b.state ?? null,
            after: b.after ?? null,
          }),
    text: [["created", "text"]],
  },
  {
    id: "student.agreement.post",
    path: `/api/v1/student/works/${WORK}/agreements`,
    call: (b) => T("agreements.complete", WORK, b.id, b.revision),
    text: [],
  },
  {
    id: "teacher.group-guides.post",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/group-guides`,
    call: (b) =>
      b.action === "publish"
        ? T("groupGuides.publish", ASSIGNMENT, {
            title: b.title,
            group: b.group,
            intro: b.intro,
            steps: b.steps,
          })
        : T("groupGuides.withdraw", ASSIGNMENT, b.id),
    text: [
      ["published", "title"],
      ["published", "group"],
      ["published", "intro"],
      ["published", "steps"],
    ],
  },
  {
    id: "student.group-guide-step.post",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/group-guides/${GUIDE}/steps`,
    call: (b) => T("groupGuides.markStep", ASSIGNMENT, GUIDE, b.step, b.done),
    text: [],
  },
];

describe.each(WRITES)("$id", (write) => {
  const vectors = load(write.id);
  const successes = vectors.filter((v) => v.kind === "success");
  const first = successes[0]!;

  it.each(successes.map((v) => v.name))(
    "maps vector %s to its call and answers 201",
    async (name) => {
      const v = vector(vectors, name);
      const expected = write.call(v.request.body!);
      answers[expected.method] = () => ({ status: "written", ...v.response.body });
      const got = await send(await start(), v, write.path);
      expect(got.status).toBe(201);
      expect(await got.json()).toEqual(v.response.body);
      expect(calls).toEqual([expected]);
    },
  );

  it.each([
    ["unsupported-media-type", 415],
    ["invalid-json", 400],
    ["invalid-input", 422],
    ["unauthorized", 401],
    ["origin-missing", 403],
    ["origin-mismatch", 403],
    ["cross-site", 403],
  ])("vector %s is %i before the port", async (name, status) => {
    const v = vector(vectors, name);
    const got = await send(await start(), v, write.path);
    expect(got.status).toBe(status);
    expect(await problem(got)).toBe(v.code);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no id, before the port", async () => {
    const bad = write.path.includes("assignments")
      ? write.path.replace(ASSIGNMENT, "nije-uuid")
      : write.path.replace(WORK, "%00");
    const got = await send(await start(), first, bad);
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["conflict", 409, "conflict"],
    ["invalid", 422, "invalid_input"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    answers[write.call(first.request.body!).method] = () => ({ status });
    const got = await send(await start(), first, write.path);
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    answers[write.call(first.request.body!).method] = () => {
      throw new Error("izmišljeni kvar");
    };
    const got = await send(await start(), first, write.path);
    expect(got.status).toBe(503);
  });

  it("422 for a body with an unknown field, before the port", async () => {
    const body = JSON.stringify({ ...first.request.body, studentId: "x" });
    const got = await send(await start(), first, write.path, body);
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it.each(["\u202E", "\u0007", "\u0000", "e\u030C"])(
    "422 for a text with %j, before the port",
    async (bad) => {
      for (const [name, field] of write.text) {
        const v = vector(vectors, name);
        const value = v.request.body![field];
        const body = {
          ...v.request.body,
          [field]: Array.isArray(value) ? [`Izmišljeno ${bad} tekst`] : `Izmišljeno ${bad} tekst`,
        };
        const got = await send(await start(), v, write.path, JSON.stringify(body));
        expect(got.status, `${name}.${field}`).toBe(422);
        await running?.close();
        running = undefined;
      }
      expect(calls).toEqual([]);
    },
  );
});

describe("student.group-guide-step.post", () => {
  it("404 for a guide id that is no uuid, before the port", async () => {
    const v = vector(load("student.group-guide-step.post"), "marked");
    const path = `/api/v1/student/assignments/${ASSIGNMENT}/group-guides/nije-uuid/steps`;
    const got = await send(await start(), v, path);
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("teacher.reading-note.post", () => {
  it("422 for a NUL in the quote of an anchor, before the port", async () => {
    const v = vector(load("teacher.reading-note.post"), "added");
    const body = v.request.body as { anchor: Body };
    const got = await send(
      await start(),
      v,
      `/api/v1/teacher/works/${WORK}/reading-notes`,
      JSON.stringify({ ...body, anchor: { ...body.anchor, quote: "a\u0000b" } }),
    );
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });
});

describe("the request key of an agreement and a group guide (ARH-S9b)", () => {
  const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
  const KEYED = [
    [
      "teacher.agreement.post",
      "created",
      `/api/v1/teacher/works/${WORK}/agreements`,
      "agreements.create",
    ],
    [
      "teacher.group-guides.post",
      "published",
      `/api/v1/teacher/assignments/${ASSIGNMENT}/group-guides`,
      "groupGuides.publish",
    ],
  ] as const;

  it.each(KEYED)("%s hands the port the key in lower case", async (id, name, path, port) => {
    const v = vector(load(id), name);
    const base = await start();
    const got = await send(base, v, path, JSON.stringify({ ...v.request.body, requestKey: KEY }));
    expect(got.status).toBe(v.response.status);
    const call = calls.find((c) => c.method === port);
    expect(call?.args.at(-1)).toMatchObject({ requestKey: KEY.toLowerCase() });
  });

  it.each(KEYED)("%s refuses a key that is not one before the port", async (id, name, path) => {
    const v = vector(load(id), name);
    const base = await start();
    const body = JSON.stringify({ ...v.request.body, requestKey: "nije-uuid" });
    const got = await send(base, v, path, body);
    expect(got.status).toBe(422);
    expect(await problem(got)).toBe("invalid_input");
    expect(calls).toEqual([]);
  });

  it.each(KEYED)(
    "%s answers 409 when the port says the key is taken",
    async (id, name, path, port) => {
      answers = { [port]: () => ({ status: "conflict" }) };
      const v = vector(load(id), name);
      const base = await start();
      const got = await send(base, v, path, JSON.stringify({ ...v.request.body, requestKey: KEY }));
      expect(got.status).toBe(409);
    },
  );
});
