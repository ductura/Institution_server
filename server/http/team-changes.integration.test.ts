// IP-6, attack plan Ductus#2103: the changes of a team's shared document on a
// real server with the real pipeline and router, over a scripted database
// (app.team_document_changes_since) and an in-memory store. Every vector of
// evidence.team-changes.post is sent as its bytes and answered as the vector
// says (403 by status only: pipeline step 7, docs/vs1-rute.md). The real
// database is tests/db/team-changes-route.integration.test.ts. Every token,
// identifier, name and text is invented.
import { readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../../test-support/deferred/index.ts";
import type { ActorReader, ActorTransaction, WithActor } from "../database/index.ts";
import { withRefs } from "../../test-support/work-ref/index.ts";
import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createTeamChangesGate } from "./team-changes-gate.ts";
import { createTeamChangesRoute } from "./team-changes.ts";

type Vector = {
  name: string;
  request: { headers: Record<string, string>; body?: unknown; rawBody?: string };
  response: { status: number; headers: Record<string, string>; body: Record<string, unknown> };
};
const { vectors } = JSON.parse(
  readFileSync(
    new URL("../contracts/vectors/evidence.team-changes.post.json", import.meta.url),
    "utf8",
  ),
) as { vectors: Vector[] };
const FIRST = vectors.find((v) => v.name === "from-the-start")!;
const ORIGIN = FIRST.request.headers.origin!;
const TOKEN = "izmisljeni-token-evidencije-000000000000001";
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "paket-izmisljeni-zv-1";
const DOC = "dokument-izmisljeni-zv-1";
type Change = {
  revision: number;
  segmentHash: string;
  segment: string;
  author: { givenName: string; familyName: string };
};
const CHANGE = (FIRST.response.body.changes as Change[])[0]!;

type Listed = { hash: string; bytes: number };
const LISTED: Listed = {
  hash: CHANGE.segmentHash,
  bytes: Buffer.byteLength(CHANGE.segment, "utf8"),
};
// What the database holds per document for this session: its changes, an
// outcome without a list, or an error it throws.
let records: Record<string, Listed[] | "unavailable" | Error> = {};
const queries: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];

const WAIT_MS = 200;
// A query on this document stays on its connection until the test lets it go.
const SLOW = "dokument-izmisljeni-spori-1";
let slow = deferred<void>();

// The rows of app.team_document_changes_since. Only server/database names the
// columns in code, so they are built from pairs here.
function rowsOf(id: string, from: number, limit: number): Record<string, unknown>[] {
  const record = records[id];
  if (record instanceof Error) throw record;
  if (record === undefined) return [{ outcome: "not_found" }];
  if (record === "unavailable") return [{ outcome: record }];
  if (from > record.length) return [{ outcome: "ahead" }];
  const after = record.slice(from, from + limit);
  return (after.length === 0 ? [null] : after).map((change, index) =>
    Object.fromEntries([
      ["outcome", "found"],
      ["institution_id", INSTITUTION],
      ["evidence_package_id", PACKAGE],
      ["head_revision", record.length],
      ["head_segment_hash", record.at(-1)?.hash ?? null],
      ["base_segment_hash", record[from - 1]?.hash ?? null],
      ["revision", change === null ? null : from + index + 1],
      ["segment_hash", change?.hash ?? null],
      ["payload_bytes", change?.bytes ?? null],
      ["given_name", change === null ? null : CHANGE.author.givenName],
      ["family_name", change === null ? null : CHANGE.author.familyName],
    ]),
  );
}
const withActor = (async (token, fn) => {
  const tx: ActorTransaction = {
    async query(text, values) {
      queries.push({ text, values, token });
      if (values?.[0] === SLOW) await slow.promise;
      const rows = rowsOf(String(values?.[0]), Number(values?.[1]), Number(values?.[2]));
      return { rows: rows as never[], rowCount: rows.length };
    },
  };
  return fn(tx);
}) as WithActor;
const actors: ActorReader = {
  currentActor: () => Promise.reject(new Error("the fetch does not ask the session first")),
  currentActorWithInstitution: () => Promise.reject(new Error("not used")),
};
const store = new InMemoryEvidencePayloadStore();
const reads = vi.spyOn(store, "readImmutable");

type Answer = { status: number; head: Record<string, string>; body: string };
function send(raw: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect(server.port, "127.0.0.1");
    let text = "";
    socket.write(raw);
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const headers: Record<string, string> = {};
      for (const field of head.split("\r\n").slice(1)) {
        const at = field.indexOf(":");
        headers[field.slice(0, at).toLowerCase()] = field.slice(at + 1).trim();
      }
      const body = rest.join("\r\n\r\n");
      if (Buffer.byteLength(body) >= Number(headers["content-length"])) {
        socket.destroy();
        resolve({ status: Number(head.split(" ")[1]), head: headers, body });
      }
    });
    socket.on("error", reject);
    // Node's own parser answers some requests (400) without a body and closes.
    socket.on("close", () => {
      const [head = ""] = text.split("\r\n\r\n");
      resolve({ status: Number(head.split(" ")[1]), head: {}, body: "" });
    });
  });
}
function request(headers: Record<string, string>, body: string): string {
  const all = { host: "127.0.0.1", "content-length": String(Buffer.byteLength(body)), ...headers };
  const lines = Object.entries(all).map(([k, v]) => `${k}: ${v}`);
  return `POST /api/v1/evidence/team-changes HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n${body}`;
}
const post = (body: string) => send(request(FIRST.request.headers, body));
const ask = (documentId: string, fromRevision = "0") =>
  post(JSON.stringify({ documentId, fromRevision }));

/** The lines the server writes on stderr while `work` runs. */
async function stderrDuring(work: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    await work();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

let server: Running;
beforeAll(async () => {
  await store.putImmutable({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: CHANGE.segmentHash,
    canonicalPayload: CHANGE.segment,
  });
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createTeamChangesRoute({
        actorReader: actors,
        withActor: withRefs(withActor),
        // One place and a short wait, so a test can fill the gate with one request.
        gate: createTeamChangesGate(1, WAIT_MS),
        payloads: store,
        timeoutMs: 300,
      }),
    ],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  queries.length = 0;
  reads.mockClear();
  records = {
    [DOC]: [LISTED],
    "dokument-izmisljeni-zv-2": [],
    "dokument-izmisljeni-zv-4": "unavailable",
    // Listed, but its object is not in the institution's storage.
    "dokument-izmisljeni-zv-5": [{ hash: "c".repeat(64), bytes: 10 }],
  };
});

describe("every vector of evidence.team-changes.post", () => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const body = v.request.rawBody ?? JSON.stringify(v.request.body);
    const answer = await send(request(v.request.headers, body));
    expect(answer.status).toBe(v.response.status);
    // Content-Length -1 is refused by Node's parser before any route: status only.
    if (v.name === "bad-request") return;
    expect(answer.head["cache-control"]).toBe("no-store");
    expect(answer.head["set-cookie"]).toBeUndefined();
    if (v.name === "forbidden") return expect(queries).toEqual([]);
    for (const [key, value] of Object.entries(v.response.headers)) {
      expect(answer.head[key]).toBe(value);
    }
    expect(JSON.parse(answer.body)).toEqual(v.response.body);
  });
});

describe("access comes from the session and the database only", () => {
  it("the token goes only to the session; the RPC gets the id, the revision and the limit", async () => {
    await ask(DOC);
    expect(queries.map((q) => [q.values, q.token])).toEqual([[[DOC, 0, 256], TOKEN]]);
  });

  it("2.5: whoever has no access gets one 404, before the revision is compared", async () => {
    const answers = [
      await ask("dokument-izmisljeni-tudji-1"),
      await ask("dokument-izmisljeni-tudji-1", "9"),
      await ask("dokument-nepostojeci-1"),
      await ask("d".repeat(257)),
    ];
    const seen = answers.map(({ status, head, body }) => {
      const rest = Object.entries(head).filter(([key]) => key !== "x-request-id" && key !== "date");
      return JSON.stringify([status, rest, body]);
    });
    expect(answers[0]?.status).toBe(404);
    expect(new Set(seen).size).toBe(1);
    expect(reads).not.toHaveBeenCalled();
  });

  it("8.4: ZD401 from the database is 401", async () => {
    records[DOC] = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await ask(DOC);
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
  });

  it("11.4: nothing new reads no storage", async () => {
    expect((await ask(DOC, "1")).status).toBe(200);
    expect(reads).not.toHaveBeenCalled();
  });
});

describe("the closed body", () => {
  const from = (value: string) => `{"documentId":"${DOC}","fromRevision":${value}}`;
  it.each([
    ...["-1", "1.5", "0", "null", "[]", "1e400"].map((v) => [`from ${v}`, from(v)]),
    ...["-1", "1.5", "1e3", "01", "", " 1", "+1", "tekst", "NaN", "1\\u0000", "\\u0661"].map(
      (v) => [`from "${v}"`, from(`"${v}"`)],
    ),
    ["from 2^53", from('"9007199254740992"')],
    ["from of 400 digits", from(`"${"9".repeat(400)}"`)],
    ["no revision", `{"documentId":"${DOC}"}`],
    ["a repeated revision", `{"documentId":"${DOC}","fromRevision":"0","fromRevision":"1"}`],
    ["an author", `{"documentId":"${DOC}","fromRevision":"0","author":"Izmisljeni"}`],
    ["a page size", `{"documentId":"${DOC}","fromRevision":"0","limit":100000}`],
    ["an institution", `{"documentId":"${DOC}","fromRevision":"0","institutionId":"x"}`],
    ["__proto__", `{"documentId":"${DOC}","fromRevision":"0","__proto__":{"x":1}}`],
    ["a document id as a number", '{"documentId":1,"fromRevision":"0"}'],
    ["an array", `["${DOC}","0"]`],
    ["not JSON", "documentId"],
    ["an empty body", ""],
  ])("%s is 422 invalid and never reaches the database", async (_name, body) => {
    const answer = await post(body!);
    expect(answer.status).toBe(422);
    expect(JSON.parse(answer.body)).toEqual({ status: "invalid" });
    expect(queries).toEqual([]);
  });

  it.each(["", "doc ", "a\tb", "rad\u0000", "rad\ud800", "d".repeat(257)])(
    "2.4: the id %j cannot exist: 404 and the database is never asked",
    async (documentId) => {
      expect((await ask(documentId)).status).toBe(404);
      expect(queries).toEqual([]);
    },
  );
});

describe("failures are whole and never look like nothing new", () => {
  it("a throw is 503 context; the record has the class only", async () => {
    records[DOC] = new Error(`kanarinac ${TOKEN}`);
    let answer: Answer | undefined;
    const lines = await stderrDuring(async () => {
      answer = await ask(DOC);
    });
    expect(answer?.status).toBe(503);
    expect(answer?.head["retry-after"]).toBe("5");
    expect(JSON.parse(answer!.body)).toEqual({ status: "unavailable", stage: "context" });
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toMatch(/kanarinac|izmisljeni/);
  });

  it("6.5: one missing segment among two is 503 without the other one", async () => {
    records[DOC] = [LISTED, { hash: "c".repeat(64), bytes: 10 }];
    const answer = await ask(DOC);
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "storage" });
  });

  it("12.5: one line with a closed reason and the request id; success, 404 and 409 write none", async () => {
    let answer: Answer | undefined;
    const lines = await stderrDuring(async () => {
      answer = await ask("dokument-izmisljeni-zv-5");
    });
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        event: "team_changes_unavailable",
        reason: "payload_missing",
        requestId: answer?.head["x-request-id"],
      },
    ]);
    const quiet = await stderrDuring(async () => {
      await ask(DOC);
      await ask("dokument-izmisljeni-tudji-1");
      await ask(DOC, "9");
    });
    expect(quiet).toEqual([]);
  });

  it("12.5: a broken stderr does not change the answer", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("EPIPE");
    });
    try {
      expect((await ask("dokument-izmisljeni-zv-5")).status).toBe(503);
    } finally {
      spy.mockRestore();
    }
  });

  it("4.9: a client that leaves stops the reading of its page", async () => {
    const many = Array.from({ length: 40 }, () => LISTED);
    records[DOC] = many;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = InMemoryEvidencePayloadStore.prototype.readImmutable;
    reads.mockImplementation(async function (this: InMemoryEvidencePayloadStore, input) {
      await held;
      return original.call(store, input);
    });
    let socket: Socket | undefined;
    try {
      socket = connect(server.port, "127.0.0.1");
      socket.on("error", () => {});
      socket.write(
        request(FIRST.request.headers, JSON.stringify({ documentId: DOC, fromRevision: "0" })),
      );
      await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(0));
      const started = reads.mock.calls.length;
      socket.destroy();
      // Another request answers after the close was seen; only then reads go on.
      expect((await ask("dokument-izmisljeni-tudji-1")).status).toBe(404);
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(started).toBeLessThan(many.length);
      expect(reads.mock.calls.length).toBe(started);
    } finally {
      release();
      socket?.destroy();
      reads.mockImplementation((input) => original.call(store, input));
    }
  });

  // The gate: what a request that finds no place gets, and what it costs.
  const slowRequest = () =>
    request(FIRST.request.headers, JSON.stringify({ documentId: SLOW, fromRevision: "0" }));
  const asked = () => queries.map((query) => query.values?.[0]);

  it("a request without a place waits a bounded time, then 503 to come back, and no query", async () => {
    slow = deferred<void>();
    const holding = send(slowRequest());
    try {
      await vi.waitFor(() => expect(asked()).toEqual([SLOW]));
      let answer: Answer | undefined;
      const start = performance.now();
      const lines = await stderrDuring(async () => {
        answer = await ask(DOC);
      });
      expect(performance.now() - start).toBeGreaterThanOrEqual(WAIT_MS - 5);
      expect(answer?.status).toBe(503);
      expect(answer?.head["retry-after"]).toBe("5");
      expect(JSON.parse(answer!.body)).toEqual({ status: "unavailable", stage: "context" });
      expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
        {
          event: "team_changes_unavailable",
          reason: "database_busy",
          requestId: answer?.head["x-request-id"],
        },
      ]);
      expect(asked()).toEqual([SLOW]);
    } finally {
      slow.resolve();
    }
    expect((await holding).status).toBe(404);
    expect((await ask(DOC)).status).toBe(200);
  });

  it("a request that leaves while it waits never reaches the database and writes no line", async () => {
    slow = deferred<void>();
    const holding = send(slowRequest());
    const lines = await stderrDuring(async () => {
      try {
        await vi.waitFor(() => expect(asked()).toEqual([SLOW]));
        const socket = connect(server.port, "127.0.0.1");
        socket.on("error", () => {});
        await new Promise((resolve) => {
          socket.write(
            request(FIRST.request.headers, JSON.stringify({ documentId: DOC, fromRevision: "0" })),
            resolve,
          );
        });
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS / 4));
        socket.destroy();
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS / 4));
      } finally {
        slow.resolve();
      }
      await holding;
      // The place went to nobody: the next request has it.
      expect((await ask(DOC, "1")).status).toBe(200);
    });
    expect(queries.map((query) => query.values?.slice(0, 2).map(String))).toEqual([
      [SLOW, "0"],
      [DOC, "1"],
    ]);
    expect(lines).toEqual([]);
  });

  it("a failed query and a client that left while its query ran give the place back", async () => {
    records["dokument-izmisljeni-greska-1"] = new Error("connection lost");
    for (let round = 0; round < 2; round++) {
      await stderrDuring(async () => {
        expect((await ask("dokument-izmisljeni-greska-1")).status).toBe(503);
      });
      expect((await ask(DOC)).status).toBe(200);
    }
    queries.length = 0;
    slow = deferred<void>();
    const socket = connect(server.port, "127.0.0.1");
    try {
      socket.on("error", () => {});
      socket.write(slowRequest());
      await vi.waitFor(() => expect(asked()).toEqual([SLOW]));
      socket.destroy();
    } finally {
      slow.resolve();
    }
    expect((await ask(DOC)).status).toBe(200);
  });
});
