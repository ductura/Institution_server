// POST /api/v1/submission on a real server with the real pipeline, over a
// fake submission port (B-12 step 4b2): every vector of the contract a socket
// can reach, the closed mapping of every outcome onto the wire, and the body
// check before the port (Ductus submission-route.ts at 078c780). The port
// itself is Ductus submitWork, not mounted yet (submission.ts). All values
// are invented.
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type ActorReader,
  createSubmissionWordRangeReader,
  type SubmissionWordRangeRead,
  type WithActor,
} from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import {
  createSubmissionRoute,
  gatedSubmit,
  type SubmissionMajor,
  type SubmissionOutcome,
  type SubmitInput,
  submissionAnswer,
  wordRangeSubmit,
  submissionPortFor,
} from "./submission.ts";

type Vector = {
  name: string;
  request: { headers: Record<string, string>; body?: unknown; rawBody?: string };
  response: { status: number; body: Record<string, unknown>; headers?: Record<string, string> };
};
const vectorsOf = (route: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const VECTORS = vectorsOf("submission.submit.post");
// PIL-K-IZJAVA-SRV: the second major of the route, the same vectors and 409 declaration_required.
const SECOND = vectorsOf("submission.submit-second.post");
const SECOND_PATH = "/api/v1/submission/v2";
// IDE-F3-SRV-PREDAJA-BLOK: the third major, the second's vectors and the word range warnings.
const THIRD = vectorsOf("submission.submit-third.post");
const THIRD_PATH = "/api/v1/submission/v3";
// ED-OGL-6-SRV: the fourth major, the third's vectors with the student's message to the mentor.
const FOURTH = vectorsOf("submission.submit-fourth.post");
const FOURTH_PATH = "/api/v1/submission/v4";
const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/submission";

let server: Running | undefined;
const calls: unknown[][] = [];
const activity: string[] = [];
let outcome: SubmissionOutcome | (() => never) = { status: "invalid" };
// PIL-K-IZJAVA-SRV: the declaration gate in front of the port; null is no gate.
let gate: (() => Promise<"proceed" | "declaration_required">) | null = null;
const gated: unknown[][] = [];
let major: SubmissionMajor = 1;
// IDE-F3-SRV-PREDAJA-BLOK: the word range reader of the third major; null is no port of a major.
let wordRange: ((token: string) => Promise<SubmissionWordRangeRead>) | null = null;
const ranged: string[] = [];

async function start() {
  const port = async (token: string, input: SubmitInput) => {
    calls.push([token, input]);
    return typeof outcome === "function" ? outcome() : outcome;
  };
  const current = gate;
  const reader = wordRange;
  const submit =
    reader === null
      ? current === null
        ? port
        : gatedSubmit(async (token, input) => {
            gated.push([token, input]);
            return current();
          }, port)
      : submissionPortFor(
          major,
          {
            gate: async () => (current === null ? "proceed" : current()),
            wordRange: async (token) => {
              ranged.push(token);
              return reader(token);
            },
          },
          port,
        );
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createSubmissionRoute({
        submit,
        actors: {} as ActorReader,
        recordActivity: async (token) => activity.push(token),
        timeoutMs: 300,
        major,
      }),
    ],
  });
}
afterEach(async () => {
  calls.length = 0;
  gated.length = 0;
  gate = null;
  major = 1;
  wordRange = null;
  ranged.length = 0;
  activity.length = 0;
  await server?.close();
  server = undefined;
});

type Answer = { status: number; head: Record<string, string>; body: string };
function send(raw: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect(server!.port, "127.0.0.1");
    let text = "";
    socket.write(raw);
    const finish = (): Answer => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const headers: Record<string, string> = {};
      for (const field of head.split("\r\n").slice(1)) {
        const at = field.indexOf(":");
        headers[field.slice(0, at).toLowerCase()] = field.slice(at + 1).trim();
      }
      return { status: Number(head.split(" ")[1]), head: headers, body: rest.join("\r\n\r\n") };
    };
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (!text.includes("\r\n\r\n")) return;
      const got = finish();
      if (Buffer.byteLength(got.body) >= Number(got.head["content-length"] ?? 0)) {
        socket.destroy();
        resolve(got);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(finish()));
  });
}

function raw(path: string, headers: [string, string][], body: string): Buffer {
  const all: [string, string][] = [["host", "127.0.0.1"], ...headers];
  const framed = all.some(([k]) => /^(content-length|transfer-encoding)$/i.test(k));
  if (!framed) all.push(["content-length", String(Buffer.byteLength(body))]);
  const head = `POST ${path} HTTP/1.1\r\n${all.map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`;
  return Buffer.concat([Buffer.from(head, "latin1"), Buffer.from(body)]);
}

// A short body under a longer Content-Length is a wait or a client gone on a
// real socket; the reader's own 400 is mutation-request.test.ts.

/** The outcome of submitWork each vector that reaches the port stands for. */
function outcomeOf(v: Vector): SubmissionOutcome | undefined {
  const body = v.response.body;
  // ED-OGL-6-SRV: the fourth major's 200 carries the message the port answers.
  const message = "message" in body ? { message: body.message as string | null } : {};
  switch (v.name) {
    case "submitted":
    case "submitted-after-deadline":
    case "submitted-with-message":
    case "submitted-empty-message":
      return { status: "submitted", receipt: body.receipt, ...message };
    case "not-found":
      return { status: "not_found" };
    case "blocked-no-evidence":
    case "blocked-record-mismatch":
      return { status: "blocked", reason: body.reason as "no_evidence" };
    case "stale-revision":
      return { status: "stale_revision", currentRevision: body.currentRevision as number };
    case "already-requested":
      return { status: "already_requested", revision: body.revision as number };
    case "not-acknowledged":
      return { status: "not_acknowledged" };
    case "not-open":
      return { status: "not_open" };
    case "unavailable-signing":
    case "unavailable-verification":
      return { status: "unavailable", stage: body.stage as "signing", code: "izmisljeno" };
    case "declaration-required":
      return { status: "declaration_required" };
    case "submitted-word-min-warning":
    case "submitted-word-max-warning":
      return {
        status: "submitted",
        receipt: body.receipt,
        warnings: body.warnings as { rule: "word_min"; required: number; actual: number }[],
        ...message,
      };
    default:
      return undefined;
  }
}

describe("every vector a socket can reach", () => {
  it.each([
    ...VECTORS.map((v) => [`${v.name}`, v, 1, PATH] as const),
    ...SECOND.map((v) => [`second major: ${v.name}`, v, 2, SECOND_PATH] as const),
    ...THIRD.map((v) => [`third major: ${v.name}`, v, 3, THIRD_PATH] as const),
    ...FOURTH.map((v) => [`fourth major: ${v.name}`, v, 4, FOURTH_PATH] as const),
  ])("%s", async (_name, v, routeMajor, path) => {
    const arranged = outcomeOf(v);
    outcome = arranged ?? { status: "invalid" };
    major = routeMajor;
    await start();
    const body = v.request.rawBody ?? JSON.stringify(v.request.body);
    const got = await send(raw(path, Object.entries(v.request.headers), body));
    expect(got.status).toBe(v.response.status);
    if (v.name === "bad-request") return; // Node's parser answers a negative length itself.
    expect(got.head["cache-control"]).toBe("no-store");
    // Pipeline step 7 answers the problem of its reason, as on every evidence
    // route (evidence-commit.integration.test.ts); the status is the contract's.
    if (v.name.startsWith("forbidden")) return;
    for (const [name, value] of Object.entries(v.response.headers ?? {})) {
      expect(got.head[name]).toBe(value);
    }
    expect(JSON.parse(got.body)).toEqual(v.response.body);
    const token = v.request.headers.cookie?.slice("__Host-ductus_session=".length);
    const sent = v.request.body as { documentId: string; revision: number } | undefined;
    // The fourth major hands the port the normalized message, null for none.
    const input =
      routeMajor === 4 && sent !== undefined
        ? {
            documentId: sent.documentId,
            revision: sent.revision,
            message: (v.response.status === 200 ? v.response.body.message : null) ?? null,
          }
        : sent;
    expect(calls).toEqual(arranged === undefined ? [] : [[token, input]]);
    expect(activity).toEqual(got.status === 200 ? [token] : []);
  });
});

describe("the closed mapping", () => {
  it("a status it does not name, and a port that throws, are 503 submission", async () => {
    expect(submissionAnswer({ status: "accepted" } as unknown as SubmissionOutcome)).toEqual({
      status: 503,
      body: { status: "unavailable", stage: "submission" },
      headers: { "retry-after": "5" },
    });
    outcome = () => {
      throw new Error("izmišljeno");
    };
    await start();
    const v = VECTORS.find((x) => x.name === "submitted")!;
    const got = await send(
      raw(PATH, Object.entries(v.request.headers), JSON.stringify(v.request.body)),
    );
    expect([got.status, JSON.parse(got.body)]).toEqual([
      503,
      { status: "unavailable", stage: "submission" },
    ]);
    expect(activity).toEqual([]);
  });

  it("a stage outside the contract or an unknown block reason is 500, never another answer", async () => {
    const v = VECTORS.find((x) => x.name === "submitted")!;
    for (const answer of [
      { status: "unavailable", stage: "izmisljeno", code: "x" },
      { status: "blocked", reason: "izmisljeno" },
      { status: "already_requested", revision: 0 },
    ] as unknown as SubmissionOutcome[]) {
      outcome = answer;
      await start();
      const got = await send(
        raw(PATH, Object.entries(v.request.headers), JSON.stringify(v.request.body)),
      );
      expect(got.status).toBe(500);
      await server?.close();
      server = undefined;
    }
  });
});

describe("the body before the port", () => {
  const v = VECTORS.find((x) => x.name === "submitted")!;
  const headers = Object.entries(v.request.headers);
  it.each([
    ["an empty document id", '{"documentId":"","revision":1}'],
    ["a document id with a NUL", '{"documentId":"rad\\u0000","revision":1}'],
    ["a document id with half a pair", '{"documentId":"rad\\ud800","revision":1}'],
    ["a revision as text", '{"documentId":"rad","revision":"1"}'],
    ["a fractional revision", '{"documentId":"rad","revision":1.5}'],
    ["a revision past 2^53", '{"documentId":"rad","revision":9007199254740992}'],
    ["a time from the client", '{"documentId":"rad","revision":1,"requestedAt":"2026-11-16"}'],
    ["a hash from the client", '{"documentId":"rad","revision":1,"artifactSha256":"00"}'],
    ["one key", '{"documentId":"rad"}'],
    ["an array", '["rad",1]'],
  ])("%s is 422 invalid without a call", async (_name, text) => {
    await start();
    const got = await send(raw(PATH, headers, text));
    expect([got.status, JSON.parse(got.body)]).toEqual([422, { status: "invalid" }]);
    expect(calls).toEqual([]);
  });

  it("revision 0 reaches the port (the database answers no_evidence)", async () => {
    outcome = { status: "blocked", reason: "no_evidence" };
    await start();
    expect((await send(raw(PATH, headers, '{"documentId":"rad","revision":0}'))).status).toBe(409);
    expect(calls).toHaveLength(1);
  });
});

// PIL-K-IZJAVA-SRV (owner decision of 23. 11. 2026): while the assignment
// requires a declaration, the port runs only after the gate's pass; nothing is
// requested otherwise. The second major answers 409 declaration_required; the
// first has no such answer (a new 409 branch breaks its clients), so it keeps
// its 503 request, without retry-after: only a confirmed declaration helps.
describe("the declaration gate", () => {
  const v = VECTORS.find((x) => x.name === "submitted")!;
  const headers = Object.entries(v.request.headers);
  const token = v.request.headers.cookie?.slice("__Host-ductus_session=".length);
  const unavailableRequest = [503, { status: "unavailable", stage: "request" }];

  it("a missing declaration never reaches the port", async () => {
    gate = async () => "declaration_required";
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await send(raw(PATH, headers, JSON.stringify(v.request.body)));
    expect([got.status, JSON.parse(got.body)]).toEqual(unavailableRequest);
    expect(got.head["retry-after"]).toBeUndefined();
    expect(gated).toEqual([[token, v.request.body]]);
    expect(calls).toEqual([]);
    expect(activity).toEqual([]);
  });

  it("a gate that fails is never a pass", async () => {
    gate = async () => {
      throw new Error("izmišljeno");
    };
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await send(raw(PATH, headers, JSON.stringify(v.request.body)));
    expect([got.status, JSON.parse(got.body)]).toEqual(unavailableRequest);
    expect(got.head["retry-after"]).toBe("5");
    expect(calls).toEqual([]);
    expect(activity).toEqual([]);
  });

  it("a pass reaches the port with the same input, and its answer goes out", async () => {
    gate = async () => "proceed";
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await send(raw(PATH, headers, JSON.stringify(v.request.body)));
    expect([got.status, JSON.parse(got.body)]).toEqual([200, v.response.body]);
    expect(gated).toEqual([[token, v.request.body]]);
    expect(calls).toEqual([[token, v.request.body]]);
  });

  it("the refusal is declaration_required inside the process", async () => {
    const refused = await gatedSubmit(
      async () => "declaration_required",
      () => {
        throw new Error("the port must not run");
      },
    )("t", { documentId: "izmisljeni-rad", revision: 1 });
    expect(refused).toEqual({ status: "declaration_required" });
  });

  it("on the second major a missing declaration is 409 declaration_required, without retry-after", async () => {
    gate = async () => "declaration_required";
    major = 2;
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await send(raw(SECOND_PATH, headers, JSON.stringify(v.request.body)));
    expect([got.status, JSON.parse(got.body)]).toEqual([409, { status: "declaration_required" }]);
    expect(got.head["retry-after"]).toBeUndefined();
    expect(calls).toEqual([]);
    expect(activity).toEqual([]);
  });

  it("on the second major a gate that fails stays 503 request, never a pass", async () => {
    gate = async () => {
      throw new Error("izmišljeno");
    };
    major = 2;
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await send(raw(SECOND_PATH, headers, JSON.stringify(v.request.body)));
    expect([got.status, JSON.parse(got.body)]).toEqual(unavailableRequest);
    expect(got.head["retry-after"]).toBe("5");
    expect(calls).toEqual([]);
  });

  it("the closed mapping: 409 on the second major, 503 request on the first, retry-after on neither", () => {
    const refused = { status: "declaration_required" } as const;
    expect(submissionAnswer(refused, 2)).toEqual({
      status: 409,
      body: { status: "declaration_required" },
    });
    expect(submissionAnswer(refused, 1)).toEqual({
      status: 503,
      body: { status: "unavailable", stage: "request" },
      headers: { "retry-after": null },
    });
  });
});

// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026, Ductus#2074 c.7837637082): on
// the third major the word count of the caller's own submitted revision is
// read against the word range of the assignment version after the declaration
// and before the port. The range never refuses: the port always runs, and
// outside the range the 200 carries `warnings`. A range that cannot be read
// is no warning and a closed code in the log. The second major never reads it.
describe("the word range of the third major", () => {
  const v = THIRD.find((x) => x.name === "submitted")!;
  const headers = Object.entries(v.request.headers);
  const token = v.request.headers.cookie!.slice("__Host-ductus_session=".length);
  const sent = v.request.body as { documentId: string; revision: number };
  const count = (words: number, wordMin: number | null, wordMax: number | null) => async () =>
    ({ status: "count", words, range: { wordMin, wordMax } }) as const;
  const post = (path: string) => send(raw(path, headers, JSON.stringify(v.request.body)));

  it("a count inside the range is submitted without warnings", async () => {
    major = 3;
    wordRange = count(1500, 1500, 2500);
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await post(THIRD_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([200, v.response.body]);
    expect(JSON.parse(got.body)).not.toHaveProperty("warnings");
    expect(calls).toEqual([[token, sent]]);
    expect(activity).toEqual([token]);
  });

  it("below word_min is submitted, and the 200 warns with the bound and the count", async () => {
    major = 3;
    wordRange = count(1499, 1500, 2500);
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await post(THIRD_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([
      200,
      {
        ...v.response.body,
        warnings: [{ rule: "word_min", required: 1500, actual: 1499 }],
      },
    ]);
    expect(calls).toEqual([[token, sent]]);
    expect(activity).toEqual([token]);
  });

  it("above word_max is submitted with the word_max warning", async () => {
    major = 3;
    wordRange = count(2501, null, 2500);
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await post(THIRD_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([
      200,
      {
        ...v.response.body,
        warnings: [{ rule: "word_max", required: 2500, actual: 2501 }],
      },
    ]);
    expect(calls).toEqual([[token, sent]]);
  });

  it("a refused submission carries no warning: the submission's own answer stands", async () => {
    major = 3;
    wordRange = count(1, 1500, null);
    outcome = { status: "stale_revision", currentRevision: 9 };
    await start();
    const got = await post(THIRD_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([
      409,
      { status: "stale_revision", currentRevision: 9 },
    ]);
    expect(calls).toEqual([[token, sent]]);
  });

  it("a range that cannot be read or counted is submitted without a warning and logs a closed code", async () => {
    for (const [read, code] of [
      [
        async (): Promise<SubmissionWordRangeRead> => ({ status: "unreadable" }),
        "word_range_unreadable",
      ],
      [
        async (): Promise<SubmissionWordRangeRead> => {
          throw new Error("izmišljeno");
        },
        "word_range_failed",
      ],
    ] as const) {
      const logged: string[] = [];
      const submitted: unknown[] = [];
      const port = wordRangeSubmit(
        read,
        async (t, input) => {
          submitted.push([t, input]);
          return { status: "submitted", receipt: v.response.body.receipt };
        },
        (c) => logged.push(c),
      );
      expect(await port(token, sent)).toEqual({
        status: "submitted",
        receipt: v.response.body.receipt,
      });
      expect(submitted).toEqual([[token, sent]]);
      expect(logged).toEqual([code]);
    }
    for (const read of [
      async (): Promise<SubmissionWordRangeRead> => ({ status: "unreadable" }),
      async (): Promise<SubmissionWordRangeRead> => {
        throw new Error("izmišljeno");
      },
    ]) {
      major = 3;
      wordRange = read;
      outcome = { status: "submitted", receipt: v.response.body.receipt };
      await start();
      const got = await post(THIRD_PATH);
      expect([got.status, JSON.parse(got.body)]).toEqual([200, v.response.body]);
      expect(calls).toEqual([[token, sent]]);
      calls.length = 0;
      await server?.close();
      server = undefined;
    }
  });

  it("a missing declaration is answered first and the range is not read", async () => {
    major = 3;
    gate = async () => "declaration_required";
    wordRange = count(1, 1500, null);
    await start();
    const got = await post(THIRD_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([409, { status: "declaration_required" }]);
    expect(ranged).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("someone else's document is the submission's 404 not_found: no row, no count, no body read", async () => {
    const queries: string[] = [];
    const withActor: WithActor = (_token, run) =>
      run({
        query: async (sql: string) => {
          queries.push(sql);
          // app.read_submission_word_source: no row for a document of someone else.
          return { rows: [], rowCount: 0 };
        },
      });
    const reader = createSubmissionWordRangeReader(withActor);
    major = 3;
    wordRange = (t) => reader(t, sent);
    outcome = { status: "not_found" };
    await start();
    const got = await post(THIRD_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([404, { status: "not_found" }]);
    expect(queries).toHaveLength(1);
    expect(calls).toEqual([[token, sent]]);
  });

  it("the second major answers the same document without reading the range", async () => {
    major = 2;
    wordRange = count(1, 1500, null);
    outcome = { status: "submitted", receipt: v.response.body.receipt };
    await start();
    const got = await post(SECOND_PATH);
    expect([got.status, JSON.parse(got.body)]).toEqual([200, v.response.body]);
    expect(ranged).toEqual([]);
    expect(calls).toEqual([[token, sent]]);
  });

  it("warnings reach the wire only on the third major", async () => {
    for (const routeMajor of [1, 2] as const) {
      major = routeMajor;
      wordRange = count(1, 1500, null);
      outcome = {
        status: "submitted",
        receipt: v.response.body.receipt,
        warnings: [{ rule: "word_min", required: 1500, actual: 1 }],
      };
      await start();
      const got = await post(routeMajor === 1 ? PATH : SECOND_PATH);
      expect([got.status, JSON.parse(got.body)]).toEqual([200, v.response.body]);
      await server?.close();
      server = undefined;
    }
  });
});

// ED-OGL-6-SRV (Ductus#2074 c.7825274188): the student's message to the
// mentor on the fourth major. The edge normalizes it once (NFC, then trimmed,
// empty is none), refuses a text outside the revision text rule before the
// port, and answers the message the port says is stored with the submission.
// The earlier majors take no message. The text never reaches a log line.
describe("the message of the fourth major", () => {
  const v = FOURTH.find((x) => x.name === "submitted")!;
  const headers = Object.entries(v.request.headers);
  const receipt = v.response.body.receipt;
  const doc = "izmisljeni-rad-predaje-0001";
  const body = (message: unknown) => JSON.stringify({ documentId: doc, revision: 7, message });
  const post = (path: string, text: string) => send(raw(path, headers, text));

  it("is normalized before the port: NFC, trimmed, and an empty one is none", async () => {
    major = 4;
    outcome = { status: "submitted", receipt, message: null };
    await start();
    for (const [sentText, expected] of [
      ["  Poruka mentoru: uvod je dopunjen.\n", "Poruka mentoru: uvod je dopunjen."],
      ["Cafe\u0301 i \u010dlanak", "Caf\u00e9 i \u010dlanak"],
      ["prvi red\ndrugi red", "prvi red\ndrugi red"],
      [" \t\n ", null],
      ["", null],
      [null, null],
    ] as const) {
      await post(FOURTH_PATH, body(sentText));
      expect(calls.at(-1)).toEqual([
        "izmisljeni-token-predaje-000000000000000000",
        {
          documentId: doc,
          revision: 7,
          message: expected,
        },
      ]);
    }
    await post(FOURTH_PATH, JSON.stringify({ documentId: doc, revision: 7 }));
    expect(calls.at(-1)?.[1]).toEqual({ documentId: doc, revision: 7, message: null });
  });

  it("answers the message stored with the submission, not the one sent (the first click binds)", async () => {
    major = 4;
    outcome = { status: "submitted", receipt, message: "Prva poruka." };
    await start();
    const got = await post(FOURTH_PATH, body("Druga poruka."));
    expect([got.status, JSON.parse(got.body)]).toEqual([
      200,
      { status: "submitted", receipt, message: "Prva poruka." },
    ]);
  });

  it("is always in the 200: null when the port answers none", async () => {
    major = 4;
    outcome = { status: "submitted", receipt };
    await start();
    const got = await post(FOURTH_PATH, body(null));
    expect(JSON.parse(got.body)).toEqual({ status: "submitted", receipt, message: null });
  });

  it("2000 code points pass, also as escaped surrogate pairs in the 32 KiB body", async () => {
    major = 4;
    outcome = { status: "submitted", receipt, message: null };
    await start();
    const astral = "\u{1D11E}".repeat(2000);
    const escaped = body(astral).replace(
      /[\uD800-\uDFFF]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16)}`,
    );
    expect(Buffer.byteLength(escaped)).toBeGreaterThan(16 * 1024);
    expect((await post(FOURTH_PATH, escaped)).status).toBe(200);
    expect((await post(FOURTH_PATH, body("m".repeat(2000)))).status).toBe(200);
    expect(calls.map(([, input]) => (input as SubmitInput).message)).toEqual([
      astral,
      "m".repeat(2000),
    ]);
  });

  it.each([
    ["2001 code points", body("m".repeat(2001))],
    ["2001 code points after the trim of 2003", body(` ${"m".repeat(2001)} `)],
    ["a control character", body("Poruka\u0007mentoru.")],
    ["a bidi control", body("Poruka \u202Ementoru.")],
    ["only a zero width space", body("\u200B")],
    ["a number", body(42)],
    ["an object", body({ text: "Poruka." })],
    ["a lone surrogate", `{"documentId":"${doc}","revision":7,"message":"\\ud800"}`],
    ["a kind (review_copy)", JSON.stringify({ documentId: doc, revision: 7, kind: "review_copy" })],
    [
      "a kind (final)",
      JSON.stringify({ documentId: doc, revision: 7, kind: "final", message: null }),
    ],
    ["a message twice", `{"documentId":"${doc}","revision":7,"message":"a","message":"b"}`],
  ])("%s is 422 invalid without a call", async (_name, text) => {
    major = 4;
    outcome = { status: "submitted", receipt, message: null };
    await start();
    const got = await post(FOURTH_PATH, text);
    expect([got.status, JSON.parse(got.body)]).toEqual([422, { status: "invalid" }]);
    expect(calls).toEqual([]);
  });

  it("a body over 32 KiB is 413 too_large", async () => {
    major = 4;
    await start();
    const got = await post(FOURTH_PATH, body("m".repeat(32 * 1024)));
    expect([got.status, JSON.parse(got.body)]).toEqual([413, { status: "too_large" }]);
    expect(calls).toEqual([]);
  });

  it("the earlier majors take no message: 422 on each, and no message in their 200", async () => {
    for (const [routeMajor, path] of [
      [1, PATH],
      [2, SECOND_PATH],
      [3, THIRD_PATH],
    ] as const) {
      major = routeMajor;
      outcome = { status: "submitted", receipt, message: "Prva poruka." };
      await start();
      expect((await post(path, body("Poruka."))).status).toBe(422);
      const got = await post(path, JSON.stringify({ documentId: doc, revision: 7 }));
      expect(JSON.parse(got.body)).toEqual({ status: "submitted", receipt });
      expect(calls.at(-1)?.[1]).toEqual({ documentId: doc, revision: 7 });
      await server?.close();
      server = undefined;
      calls.length = 0;
    }
  });

  it("never reaches a log line: not on a refusal, not when the port throws", async () => {
    const secret = "Izmišljena tajna poruka mentoru 7f3a.";
    const lines: string[] = [];
    const keep = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    const spies = [
      vi.spyOn(console, "error").mockImplementation(keep),
      vi.spyOn(console, "log").mockImplementation(keep),
      vi.spyOn(console, "warn").mockImplementation(keep),
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        lines.push(String(chunk));
        return true;
      }),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
        lines.push(String(chunk));
        return true;
      }),
    ];
    try {
      major = 4;
      outcome = () => {
        throw new Error("izmišljeni kvar");
      };
      await start();
      const thrown = await post(FOURTH_PATH, body(secret));
      expect(thrown.status).toBe(503);
      const refused = await post(FOURTH_PATH, body(`${secret}\u0007`));
      expect(refused.status).toBe(422);
      expect(lines.join("\n")).toContain("server_error");
      expect(lines.join("\n")).not.toContain("tajna poruka");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
