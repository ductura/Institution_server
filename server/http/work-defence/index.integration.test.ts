// The edge of the live defence of a work (STUDIO-15-SRV) on a real server with
// the real pipeline, over a fake port: the vectors of the three contracts, the
// answers before the port (401, 404 for a path that is no id, 415, 400, 422),
// the mapping of the teacher's and the student's body to a step, the rounds of
// the read, the port's refusals mapped to statuses and 503 for a throw or a
// reading the contract does not allow. Who may and whose turn it is are the
// database's (20261223990000); work-defence.pg.integration.test.ts runs it.
// All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { DefenceEvent, WorkDefence } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWorkDefenceRoutes, roundsOf } from "./index.ts";

type Vector = {
  name: string;
  kind: string;
  code?: string;
  request: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body?: Record<string, unknown> };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const GET = load("work.defence.get");
const TEACHER = load("teacher.defence.post");
const STUDENT = load("student.defence.post");
const ORIGIN = "https://ductura.example.invalid";
const WORK = "izmisljeni-rad-0001";
// The vectors show an illustrative token; the edge takes only the 43 characters of a real one.
const TOKEN = "A".repeat(43);
const headersOf = (v: Vector): Record<string, string> =>
  Object.fromEntries(
    Object.entries(v.request.headers ?? {}).map(([k, value]) =>
      k === "cookie" ? [k, `__Host-ductus_session=${TOKEN}`] : [k, value],
    ),
  );

type Step = {
  step: number;
  kind: DefenceEvent["kind"];
  text: string | null;
  anchor: Record<string, unknown> | null;
  feedback: string | null;
  own: boolean;
};
type Round = { round: number; state: string; steps: Step[] };

type Call = { method: string; args: unknown[] };
const calls: Call[] = [];
type Port = WorkDefence;
let port: Port;
type Refusal = "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
const refusal = (status: Refusal) => ({ status }) as const;
const reset = () => {
  port = {
    read: async (...args) => (calls.push({ method: "read", args }), { status: "ok", events: [] }),
    act: async (...args) => (
      calls.push({ method: "act", args }),
      { status: "written", round: 1, step: 1, revision: 1 }
    ),
  };
};
reset();

let running: Running | undefined;
async function start(): Promise<string> {
  const proxy = {
    read: (...a: Parameters<Port["read"]>) => port.read(...a),
    act: (...a: Parameters<Port["act"]>) => port.act(...a),
  } satisfies WorkDefence;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkDefenceRoutes(proxy),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  calls.length = 0;
  reset();
  await running?.close();
  running = undefined;
});

const readPath = (work = WORK) => `/api/v1/works/${work}/defence`;
const teacherPath = (work = WORK) => `/api/v1/teacher/works/${work}/defence`;
const studentPath = (work = WORK) => `/api/v1/student/works/${work}/defence`;
const vector = (list: Vector[], name: string) => list.find((v) => v.name === name)!;
const problem = async (got: Response) => ((await got.json()) as { code: string }).code;
const post = (base: string, v: Vector, path: string, body?: string) =>
  fetch(base + path, {
    method: "POST",
    headers: headersOf(v),
    body: body ?? v.request.rawBody ?? JSON.stringify(v.request.body),
  });
const eventsOf = (rounds: Round[]): DefenceEvent[] =>
  rounds.flatMap((round) =>
    round.steps.map((s) => ({
      round: round.round,
      step: s.step,
      kind: s.kind,
      body: s.text,
      anchor: s.anchor,
      feedback: s.feedback,
      own: s.own,
    })),
  );

describe("work.defence.get", () => {
  it.each(["none", "rounds"])("answers vector %s, grouping the port's steps", async (name) => {
    const v = vector(GET, name);
    const rounds = v.response.body!.rounds as Round[];
    port.read = async () => ({ status: "ok", events: eventsOf(rounds) });
    const got = await fetch((await start()) + readPath(), { headers: headersOf(v) });
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual(v.response.body);
  });

  it("asks the port with the session token and the work, nothing else", async () => {
    const v = vector(GET, "none");
    await fetch((await start()) + readPath(), { headers: headersOf(v) });
    expect(calls).toEqual([{ method: "read", args: [TOKEN, WORK] }]);
  });

  it("401 without a session, before the port", async () => {
    const got = await fetch((await start()) + readPath());
    expect(got.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const v = vector(GET, "none");
    const got = await fetch((await start()) + readPath("%00"), { headers: headersOf(v) });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
    ["conflict", 409, "conflict"],
    ["invalid", 422, "invalid_input"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    port.read = async () => refusal(status);
    const v = vector(GET, "none");
    const got = await fetch((await start()) + readPath(), { headers: headersOf(v) });
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    port.read = async () => {
      throw new Error("izmišljeni kvar");
    };
    const v = vector(GET, "none");
    const got = await fetch((await start()) + readPath(), { headers: headersOf(v) });
    expect(got.status).toBe(503);
    expect(await problem(got)).toBe("unavailable");
  });

  it.each<[string, Partial<DefenceEvent>]>([
    ["a step with no kind", { kind: undefined as never }],
    ["a step with a kind outside the six", { kind: "ask" as never }],
    ["an anchor that is not a text anchor", { anchor: { nodeId: "x" } }],
    ["a reply with a body that is blank", { kind: "reply", body: "" }],
  ])("503 for a reading the contract does not allow: %s", async (_why, patch) => {
    const v = vector(GET, "rounds");
    const events = eventsOf(v.response.body!.rounds as Round[]);
    port.read = async () => ({ status: "ok", events: [{ ...events[0]!, ...patch }, ...events] });
    const got = await fetch((await start()) + readPath(), { headers: headersOf(v) });
    expect(got.status).toBe(503);
    expect(await problem(got)).toBe("unavailable");
  });
});

describe("roundsOf", () => {
  const event = (round: number, step: number, kind: DefenceEvent["kind"]): DefenceEvent => ({
    round,
    step,
    kind,
    body: null,
    anchor: null,
    feedback: null,
    own: false,
  });

  it("answers no rounds and revision 0 for no steps", () => {
    expect(roundsOf([])).toEqual({ revision: 0, rounds: [] });
  });

  it("names each round's state from its last step; the revision is the number of steps", () => {
    const answer = roundsOf([
      event(1, 1, "open"),
      event(1, 2, "reply"),
      event(1, 3, "conclude"),
      event(2, 1, "open"),
      event(2, 2, "stop"),
      event(3, 1, "open"),
      event(3, 2, "reply"),
    ]);
    expect(answer.revision).toBe(7);
    expect(answer.rounds.map((r) => [r.round, r.state, r.steps.length])).toEqual([
      [1, "concluded", 3],
      [2, "stopped", 2],
      [3, "open", 2],
    ]);
  });
});

describe("teacher.defence.post", () => {
  // ARH-C1: without the field the port is called as before (every other test here).
  it("passes the submission the teacher saw, or null for none", async () => {
    port.act = async (...args) => (calls.push({ method: "act", args }), refusal("conflict"));
    const v = vector(TEACHER, "written");
    const base = await start();
    const send = (expectedSubmissionId: unknown) =>
      post(
        base,
        { ...v, request: { ...v.request, body: { ...v.request.body, expectedSubmissionId } } },
        teacherPath(),
      );
    const seen = "00000000-0000-4000-8000-000000000a01";
    for (const shown of [seen, null]) {
      const got = await send(shown);
      expect(got.status).toBe(409);
      expect(await problem(got)).toBe("conflict");
    }
    expect(calls.map(({ args }) => args[3])).toEqual([seen, null]);
    expect((await send("nije-uuid")).status).toBe(422);
    expect(calls).toHaveLength(2);
  });

  it("answers the written vector and maps open to question as body and claim as anchor", async () => {
    const v = vector(TEACHER, "written");
    port.act = async (...args) => (
      calls.push({ method: "act", args }),
      { status: "written", ...(v.response.body as { round: 1; step: 1; revision: 1 }) }
    );
    const got = await post(await start(), v, teacherPath());
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(v.response.body);
    const body = v.request.body!;
    expect(calls).toEqual([
      {
        method: "act",
        args: [
          TOKEN,
          WORK,
          {
            round: 1,
            after: 0,
            kind: "open",
            body: body.question,
            anchor: body.claim,
            feedback: null,
          },
        ],
      },
    ]);
  });

  it.each([
    ["follow-up", "follow_up"],
    ["counter", "counter"],
  ])("maps vector %s to kind %s with the question as body and the feedback", async (name, kind) => {
    const v = vector(TEACHER, name);
    await post(await start(), v, teacherPath());
    const body = v.request.body!;
    expect(calls).toEqual([
      {
        method: "act",
        args: [
          TOKEN,
          WORK,
          {
            round: body.round,
            after: body.after,
            kind,
            body: body.question,
            anchor: null,
            feedback: body.feedback,
          },
        ],
      },
    ]);
  });

  it.each([
    ["conclude", "conclude"],
    ["stop", "stop"],
  ])("maps vector %s to kind %s with no body, no anchor and the feedback", async (name, kind) => {
    const v = vector(TEACHER, name);
    await post(await start(), v, teacherPath());
    const body = v.request.body!;
    expect(calls).toEqual([
      {
        method: "act",
        args: [
          TOKEN,
          WORK,
          {
            round: body.round,
            after: body.after,
            kind,
            body: null,
            anchor: null,
            feedback: body.feedback,
          },
        ],
      },
    ]);
  });

  it.each([
    ["unsupported-media-type", 415],
    ["invalid-json", 400],
    ["invalid-input", 422],
    ["unauthorized", 401],
  ])("vector %s is %i before the port", async (name, status) => {
    const v = vector(TEACHER, name);
    const got = await post(await start(), v, teacherPath());
    expect(got.status).toBe(status);
    expect(await problem(got)).toBe(v.code);
    expect(calls).toEqual([]);
  });

  const claim = vector(TEACHER, "written").request.body!.claim;
  it.each<[string, Record<string, unknown>]>([
    ["an unknown action", { action: "ask", round: 1, after: 0, feedback: null }],
    ["an unknown field", { action: "stop", round: 1, after: 1, feedback: null, studentId: "x" }],
    ["no feedback key on a close", { action: "stop", round: 1, after: 1 }],
    ["an open with no claim", { action: "open", round: 1, after: 0, question: "Izmišljeno?" }],
    ["round 0", { action: "stop", round: 0, after: 1, feedback: null }],
    ["round 11", { action: "stop", round: 11, after: 1, feedback: null }],
    ["after 30", { action: "stop", round: 1, after: 30, feedback: null }],
    ["a fractional after", { action: "stop", round: 1, after: 1.5, feedback: null }],
    [
      "a bidi control in the question",
      { action: "open", round: 1, after: 0, question: "Izmišljeno \u202E tekst", claim },
    ],
    [
      "a question not in NFC",
      { action: "open", round: 1, after: 0, question: "Izmis\u030Cljeno pitanje?", claim },
    ],
    [
      "a control character in the question",
      { action: "open", round: 1, after: 0, question: "Izmišljeno\u0007", claim },
    ],
    [
      "a bidi control in the feedback",
      { action: "stop", round: 1, after: 1, feedback: "Izmišljeno \u2067 tekst" },
    ],
    [
      "a feedback not in NFC",
      { action: "conclude", round: 1, after: 6, feedback: "Izmis\u030Cljeno." },
    ],
    [
      "a claim with an extra key",
      {
        action: "open",
        round: 1,
        after: 0,
        question: "Izmišljeno?",
        claim: { ...(claim as object), extra: 1 },
      },
    ],
  ])("422 for %s, before the port", async (_name, body) => {
    const v = vector(TEACHER, "written");
    const got = await post(await start(), v, teacherPath(), JSON.stringify(body));
    expect(got.status).toBe(422);
    expect(await problem(got)).toBe("invalid_input");
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const v = vector(TEACHER, "written");
    const got = await post(await start(), v, teacherPath("%00"));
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
    port.act = async () => refusal(status);
    const got = await post(await start(), vector(TEACHER, "written"), teacherPath());
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    port.act = async () => {
      throw new Error("izmišljeni kvar");
    };
    const got = await post(await start(), vector(TEACHER, "written"), teacherPath());
    expect(got.status).toBe(503);
  });

  it("refuses a cross-site write before the port", async () => {
    const got = await post(await start(), vector(TEACHER, "cross-site"), teacherPath());
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("student.defence.post", () => {
  it("answers the written vector and maps the answer to a reply: argument as body, evidence as anchor", async () => {
    const v = vector(STUDENT, "written");
    port.act = async (...args) => (
      calls.push({ method: "act", args }),
      { status: "written", ...(v.response.body as { round: 1; step: 2; revision: 2 }) }
    );
    const got = await post(await start(), v, studentPath());
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(v.response.body);
    const body = v.request.body!;
    expect(calls).toEqual([
      {
        method: "act",
        args: [
          TOKEN,
          WORK,
          {
            round: body.round,
            after: body.after,
            kind: "reply",
            body: body.argument,
            anchor: body.evidence,
            feedback: null,
          },
        ],
      },
    ]);
  });

  it.each([
    ["unsupported-media-type", 415],
    ["invalid-json", 400],
    ["unauthorized", 401],
  ])("vector %s is %i before the port", async (name, status) => {
    const v = vector(STUDENT, name);
    const got = await post(await start(), v, studentPath());
    expect(got.status).toBe(status);
    expect(await problem(got)).toBe(v.code);
    expect(calls).toEqual([]);
  });

  it("passes an evidence span the schema allows to the port, whose refusal is 422", async () => {
    // The vector's span runs backwards (startHint after endHint): only the database knows.
    const v = vector(STUDENT, "invalid-input");
    port.act = async (...args) => (calls.push({ method: "act", args }), refusal("invalid"));
    const got = await post(await start(), v, studentPath());
    expect(got.status).toBe(422);
    expect(await problem(got)).toBe(v.code);
    expect(calls).toHaveLength(1);
  });

  const evidence = vector(STUDENT, "written").request.body!.evidence;
  it.each<[string, Record<string, unknown>]>([
    ["an unknown field", { round: 1, after: 1, argument: "Izmišljeno.", evidence, studentId: "x" }],
    ["no evidence", { round: 1, after: 1, argument: "Izmišljeno." }],
    ["a null evidence", { round: 1, after: 1, argument: "Izmišljeno.", evidence: null }],
    [
      "an action key of the teacher",
      { action: "reply", round: 1, after: 1, argument: "x", evidence },
    ],
    ["a bidi control", { round: 1, after: 1, argument: "Izmišljeno \u202E tekst", evidence }],
    ["an argument not in NFC", { round: 1, after: 1, argument: "Izmis\u030Cljeno", evidence }],
    ["a control character", { round: 1, after: 1, argument: "Izmišljeno\u0007", evidence }],
    ["after 30", { round: 1, after: 30, argument: "Izmišljeno.", evidence }],
  ])("422 for %s, before the port", async (_name, body) => {
    const v = vector(STUDENT, "written");
    const got = await post(await start(), v, studentPath(), JSON.stringify(body));
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const got = await post(await start(), vector(STUDENT, "written"), studentPath("%00"));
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
    port.act = async () => refusal(status);
    const got = await post(await start(), vector(STUDENT, "written"), studentPath());
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    port.act = async () => {
      throw new Error("izmišljeni kvar");
    };
    const got = await post(await start(), vector(STUDENT, "written"), studentPath());
    expect(got.status).toBe(503);
  });

  it("refuses a cross-site write before the port", async () => {
    const got = await post(await start(), vector(STUDENT, "cross-site"), studentPath());
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });
});
