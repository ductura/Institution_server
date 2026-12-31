// DAN-818, attack plan ductura/server#136 A, B, C and E: the replay route on a
// real server with the real pipeline and router, over a scripted database
// (the two replay RPCs) and an in-memory store. Every vector of
// evidence.replay.post is sent as its bytes and answered as the vector says
// (403 by status only: pipeline step 7, docs/vs1-rute.md). The real database
// is tests/db/evidence-replay-route.integration.test.ts. Every token,
// identifier and text is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorReader, ActorTransaction, WithActor } from "../database/index.ts";
import { withRefs } from "../../test-support/work-ref/index.ts";
import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";

import { createDatabases } from "./databases.ts";
import { createEvidenceReplayRoute } from "./evidence-replay.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

type Vector = {
  name: string;
  request: { headers: Record<string, string>; body?: unknown; rawBody?: string };
  response: { status: number; headers: Record<string, string>; body: Record<string, unknown> };
};
const read = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../contracts/vectors/${name}.json`, import.meta.url), "utf8"),
  ) as { vectors: Vector[] };
const { vectors } = read("evidence.replay.post");
const FIRST = vectors.find((v) => v.name === "first-page")!;
// OPORAVAK-SLANJA: the vector of a page whose one segment has the client's statement.
const STATED = vectors.find((v) => v.name === "first-page-steps-not-received")!;
const STATED_SEGMENT = (STATED.response.body as { segments: string[] }).segments[0]!;
const ORIGIN = FIRST.request.headers.origin!;
const TOKEN = "izmisljeni-token-evidencije-000000000000001";
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "paket-izmisljeni-zv-1";
const DOC = "dokument-izmisljeni-zv-1";
const page = FIRST.response.body as { segments: string[]; startDocument: string };
const SEGMENT = page.segments[0]!;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const HASH = sha(SEGMENT);
// SRV-VRACANJE-VERZIJE-DNEVNIK: the same segment ending in the editor's
// restore, its last change of the source `unattributed`; the vector's ends in a paste.
const RESTORE_SEGMENT = SEGMENT.replace('"source":"paste"', '"source":"unattributed"');
const RESTORE_HASH = sha(RESTORE_SEGMENT);
const STATED_DOC = "dokument-izmisljeni-zv-6";
const STATED_HASH = sha(STATED_SEGMENT);
// R-169: the work whose commit named the UTC offset of the device.
const OFFSET = vectors.find((v) => v.name === "first-page-device-utc-offset")!;
const OFFSET_SEGMENT = (OFFSET.response.body as { segments: string[] }).segments[0]!;
const OFFSET_DOC = "dokument-izmisljeni-zv-9";
const OFFSET_HASH = sha(OFFSET_SEGMENT);

type Row = Record<string, unknown>;
// The source row per document: what app.read_replay_source answers for this session.
let sources: Record<string, Row | Error> = {};
let checkpoints: Row[] = [];
// F4-EDI-R05-SRV (B2): what app.read_replay_resolutions answers for this session.
let resolutions: Row[] | Error = [];
const mark = (hash: string, base: unknown): Row =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["conflict_base_revision", base],
  ]);
// SRV-VRACANJE-VERZIJE-DNEVNIK: what app.read_replay_restores answers for this session.
let restores: Row[] | Error = [];
const restoreRow = (hash: string, revision: unknown, from: unknown): Row =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["revision", revision],
    ["restored_from_revision", from],
  ]);
// REPRO-SESIJE-SRV: what app.read_replay_sessions_with_arrivals answers for this session.
let sessions: Row[] | Error = [];
const sessionRow = (hash: string, session: unknown, minute: unknown): Row =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["session_id", session],
    ["accepted_at", minute],
    ["received_offline", false],
  ]);
const MINUTE = "2026-10-12T08:03:00.000Z";
// SRV-PRIJEDLOG-DNEVNIK: what app.read_replay_suggestions answers for this session.
let suggestions: Row[] | Error = [];
const SUGGESTION_ID = "0e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b";
const SUGGESTION_ANCHOR = {
  nodeId: "5f0c1e8a-3b7d-4c2e-9a61-0d4e8b2f7c13",
  quote: "čaju",
  prefix: "o ",
  suffix: " i",
  startHint: 24,
  endHint: 28,
};
const suggestionRow = (hash: string, revision: unknown, before: unknown): Row => ({
  segmentHash: hash,
  suggestionId: SUGGESTION_ID,
  authorRole: "teacher",
  anchor: SUGGESTION_ANCHOR,
  revision,
  beforeRevision: before,
});
// OPORAVAK-SLANJA: what app.read_replay_steps_not_received answers for this session, per document.
let stated: Record<string, Row[] | Error> = {};
const statedRow = (hash: string, by: unknown): Row =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["stated_by", by],
  ]);
// R-169: what app.read_replay_device_offsets answers for this session, per document.
let offsets: Record<string, Row[] | Error> = {};
const offsetRow = (hash: string, minutes: unknown): Row =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["utc_offset_minutes", minutes],
    ["stated_by", "client"],
  ]);
const queries: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];
// A row of app.read_replay_source; its column names are the database's, which
// only server/database names in code, so the row is built from pairs here.
const found = (hashes: string[]): Row =>
  Object.fromEntries([
    ["outcome", "found"],
    ["institution_id", INSTITUTION],
    ["evidence_package_id", PACKAGE],
    ["segment_hashes", hashes],
  ]);
const withActor = (async (token, fn) => {
  const tx: ActorTransaction = {
    async query(text, values) {
      queries.push({ text, values, token });
      if (text.includes("read_replay_checkpoints")) {
        const asked = (values?.[1] ?? []) as string[];
        const rows = checkpoints.filter((r) => asked.includes(r.content_hash as string));
        return { rows: rows as never[], rowCount: rows.length };
      }
      if (text.includes("read_replay_steps_not_received")) {
        const rows = stated[String(values?.[0])] ?? [];
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: rows.length };
      }
      if (text.includes("read_replay_device_offsets")) {
        const rows = offsets[String(values?.[0])] ?? [];
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: rows.length };
      }
      if (text.includes("read_replay_suggestions")) {
        if (suggestions instanceof Error) throw suggestions;
        return { rows: suggestions as never[], rowCount: suggestions.length };
      }
      if (text.includes("read_replay_sessions_with_arrivals")) {
        if (sessions instanceof Error) throw sessions;
        return { rows: sessions as never[], rowCount: sessions.length };
      }
      if (text.includes("read_replay_restores")) {
        if (restores instanceof Error) throw restores;
        return { rows: restores as never[], rowCount: restores.length };
      }
      if (text.includes("read_replay_resolutions")) {
        if (resolutions instanceof Error) throw resolutions;
        return { rows: resolutions as never[], rowCount: resolutions.length };
      }
      const row = sources[String(values?.[0])] ?? { outcome: "not_found" };
      if (row instanceof Error) throw row;
      return { rows: [row] as never[], rowCount: 1 };
    },
  };
  return fn(tx);
}) as WithActor;
const actors: ActorReader = {
  currentActor: () => Promise.reject(new Error("replay does not ask the session first")),
  currentActorWithInstitution: () => Promise.reject(new Error("not used")),
};
const store = new InMemoryEvidencePayloadStore();
const reads = vi.spyOn(store, "readImmutable");

function reset() {
  queries.length = 0;
  reads.mockClear();
  checkpoints = [{ content_hash: sha(page.startDocument), body: page.startDocument }];
  resolutions = [];
  restores = [];
  sessions = [
    sessionRow(HASH, "sesija-izmisljena-zv-1", MINUTE),
    sessionRow(STATED_HASH, "sesija-izmisljena-zv-1", MINUTE),
    sessionRow(OFFSET_HASH, "sesija-izmisljena-zv-1", MINUTE),
  ];
  suggestions = [];
  stated = { [STATED_DOC]: [statedRow(STATED_HASH, "client")] };
  offsets = { [OFFSET_DOC]: [offsetRow(OFFSET_HASH, -210)] };
  sources = {
    [DOC]: found([HASH]),
    [STATED_DOC]: found([STATED_HASH]),
    [OFFSET_DOC]: found([OFFSET_HASH]),
    "dokument-izmisljeni-zv-2": found([]),
    "dokument-izmisljeni-zv-4": { outcome: "unavailable" },
    // Listed, but its object is not in the institution's storage.
    "dokument-izmisljeni-zv-5": found(["c".repeat(64)]),
  };
}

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
  return `POST /api/v1/evidence/replay HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n${body}`;
}
const post = (body: string) => send(request(FIRST.request.headers, body));

let server: Running;
beforeAll(async () => {
  await store.putImmutable({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: HASH,
    canonicalPayload: SEGMENT,
  });
  await store.putImmutable({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: RESTORE_HASH,
    canonicalPayload: RESTORE_SEGMENT,
  });
  await store.putImmutable({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: STATED_HASH,
    canonicalPayload: STATED_SEGMENT,
  });
  await store.putImmutable({
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    segmentHash: OFFSET_HASH,
    canonicalPayload: OFFSET_SEGMENT,
  });
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createEvidenceReplayRoute({
        actorReader: actors,
        withActor: withRefs(withActor),
        payloads: store,
        timeoutMs: 300,
      }),
    ],
  });
});
afterAll(async () => server.close());
beforeEach(reset);

describe("every vector of evidence.replay.post", () => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const body = v.request.rawBody ?? JSON.stringify(v.request.body);
    const answer = await send(request(v.request.headers, body));
    expect(answer.status).toBe(v.response.status);
    // Content-Length -1 is refused by Node's parser before any route: status only.
    if (v.name === "bad-request") return;
    expect(answer.head["cache-control"]).toBe("no-store");
    expect(answer.head["set-cookie"]).toBeUndefined();
    if (v.name === "forbidden") return;
    expect(answer.head["content-type"]).toBe("application/json; charset=utf-8");
    for (const [key, value] of Object.entries(v.response.headers)) {
      expect(answer.head[key]).toBe(value);
    }
    expect(JSON.parse(answer.body)).toEqual(v.response.body);
    // A page goes out as the JCS text the vector is: the same bytes.
    if (v.response.status === 200) expect(answer.body).toBe(JSON.stringify(v.response.body));
  });
});

describe("A. access comes from the session and the database only", () => {
  it("the token goes only to withActor; the RPC gets only the document id", async () => {
    await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(queries.map((q) => q.token)).toEqual(Array(8).fill(TOKEN));
    expect(queries[0]?.values).toEqual([DOC]);
    // F4-EDI-R05-SRV (B2): the resolutions are read last, by the document id only.
    expect(queries[2]?.text).toContain("read_replay_resolutions");
    expect(queries[2]?.values).toEqual([DOC]);
    // SRV-VRACANJE-VERZIJE-DNEVNIK: the restores after them, by the document id only.
    expect(queries[3]?.text).toContain("read_replay_restores");
    expect(queries[3]?.values).toEqual([DOC]);
    // OPORAVAK-SLANJA: the client's statements before the sessions, by the document id only.
    expect(queries[4]?.text).toContain("read_replay_steps_not_received");
    expect(queries[4]?.values).toEqual([DOC]);
    // R-169: the UTC offsets of the device after them, by the document id only.
    expect(queries[5]?.text).toContain("read_replay_device_offsets");
    expect(queries[5]?.values).toEqual([DOC]);
    // SRV-PRIJEDLOG-DNEVNIK: the accepted suggestions after them, by the document id only.
    expect(queries[6]?.text).toContain("read_replay_suggestions");
    expect(queries[6]?.values).toEqual([DOC]);
    // REPRO-SESIJE-SRV: the sessions last, by the document id only.
    expect(queries[7]?.text).toContain("read_replay_sessions_with_arrivals");
    expect(queries[7]?.values).toEqual([DOC]);
    for (const q of queries) expect(JSON.stringify(q.values)).not.toContain(TOKEN);
  });

  it("A2: a work the source does not find is 404 and the storage is never read", async () => {
    const answer = await post(JSON.stringify({ documentId: "dokument-tudji-1", from: 0 }));
    expect(answer.status).toBe(404);
    expect(reads).not.toHaveBeenCalled();
  });

  it("A7: a foreign work with a head is 404, never 409", async () => {
    const head = { segmentHash: "0".repeat(64), segmentCount: 9 };
    const answer = await post(JSON.stringify({ documentId: "dokument-tudji-1", from: 3, head }));
    expect(answer.status).toBe(404);
  });

  it("A4: the storage of the institution named by the row, never one from the request", async () => {
    await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(reads.mock.calls.map(([input]) => input.institutionId)).toEqual([INSTITUTION]);
  });

  it("A6: ZD401 from the database is 401", async () => {
    sources[DOC] = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
  });
});

describe("B. the closed body", () => {
  const head = `{"segmentHash":"${HASH}","segmentCount":1}`;
  it.each([
    ["a later page without its head", `{"documentId":"${DOC}","from":1}`],
    ["a first page with a head", `{"documentId":"${DOC}","from":0,"head":${head}}`],
    ["from -1", `{"documentId":"${DOC}","from":-1}`],
    ["from 1.5", `{"documentId":"${DOC}","from":1.5,"head":${head}}`],
    ["from as text", `{"documentId":"${DOC}","from":"0"}`],
    ["from 2^53", `{"documentId":"${DOC}","from":9007199254740992,"head":${head}}`],
    ["from 1e400", `{"documentId":"${DOC}","from":1e400,"head":${head}}`],
    ["an uppercase head hash", `{"documentId":"${DOC}","from":1,"head":${head.toUpperCase()}}`],
    [
      "a head count of 0",
      `{"documentId":"${DOC}","from":1,"head":{"segmentHash":"${HASH}","segmentCount":0}}`,
    ],
    [
      "a head with a third key",
      `{"documentId":"${DOC}","from":1,"head":{"segmentHash":"${HASH}","segmentCount":1,"x":1}}`,
    ],
    ["a null head", `{"documentId":"${DOC}","from":1,"head":null}`],
    ["an institution", `{"documentId":"${DOC}","from":0,"institutionId":"${INSTITUTION}"}`],
    ["a role", `{"documentId":"${DOC}","from":0,"role":"teacher"}`],
    ["__proto__", `{"documentId":"${DOC}","from":0,"__proto__":{"x":1}}`],
    ["a document id as a number", '{"documentId":1,"from":0}'],
    ["a BOM", `﻿{"documentId":"${DOC}","from":0}`],
    ["an array", `["${DOC}",0]`],
    ["not JSON", "documentId"],
    ["an empty body", ""],
  ])("%s is 422 invalid and never reaches the database", async (_name, body) => {
    const answer = await post(body);
    expect(answer.status).toBe(422);
    expect(JSON.parse(answer.body)).toEqual({ status: "invalid" });
    expect(queries).toEqual([]);
  });

  // Ductus src/server/evidence/replay-route.test.ts (DAN-537): every head
  // that is not exactly {segmentHash, segmentCount} of the right forms.
  const later = (headValue: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ documentId: DOC, from: 1, head: headValue, ...extra });
  const good = { segmentHash: HASH, segmentCount: 1 };
  it.each([
    ...[[], "head", 1, {}].map((value) => [`a head of ${JSON.stringify(value)}`, later(value)]),
    ["a head without its count", later({ segmentHash: HASH })],
    ["a head without its hash", later({ segmentCount: 1 })],
    ...["a".repeat(63), "a".repeat(65), "g".repeat(64), 7, null].map((segmentHash) => [
      `a head hash of ${JSON.stringify(segmentHash)}`,
      later({ segmentHash, segmentCount: 1 }),
    ]),
    ...[-1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1, null].map((segmentCount) => [
      `a head count of ${JSON.stringify(segmentCount)}`,
      later({ segmentHash: HASH, segmentCount }),
    ]),
    ["a head and a role", later(good, { role: "teacher" })],
    ["a head and an institution", later(good, { institutionId: INSTITUTION })],
    [
      "__proto__ inside the head",
      `{"documentId":"${DOC}","from":1,"head":{"segmentHash":"${HASH}","segmentCount":1,"__proto__":{}}}`,
    ],
  ])("%s is 422 invalid and never reaches the database", async (_name, body) => {
    const answer = await post(body);
    expect(answer.status).toBe(422);
    expect(JSON.parse(answer.body)).toEqual({ status: "invalid" });
    expect(queries).toEqual([]);
  });

  it.each(["", "doc ", "a\tb", "rad\u0000", "rad\ud800", "d".repeat(257)])(
    "B11: the id %j cannot exist: 404 and the database is never asked",
    async (documentId) => {
      const answer = await post(JSON.stringify({ documentId, from: 0 }));
      expect(answer.status).toBe(404);
      expect(queries).toEqual([]);
    },
  );
});

describe("C and E. failures are whole and never look like absence", () => {
  it("C14: an object that does not hash to its listed hash is 503 storage, never a page", async () => {
    sources[DOC] = found(["d".repeat(64)]);
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: "d".repeat(64),
      canonicalPayload: SEGMENT,
    });
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "storage" });
  });

  it("C18: no checkpoint for the start is 503 context", async () => {
    checkpoints = [];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
  });

  it("E23, E24: a throw is 503 context; the record has the class only, never the message or token", async () => {
    sources[DOC] = new Error(`kanarinac ${TOKEN}`);
    const lines: string[] = [];
    const stderr = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    let answer: Answer;
    try {
      answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    } finally {
      stderr.mockRestore();
    }
    expect(answer.status).toBe(503);
    expect(answer.head["retry-after"]).toBe("5");
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
    expect(answer.body).not.toContain("kanarinac");
    for (const line of lines) {
      expect(line).not.toContain("kanarinac");
      expect(line).not.toContain(TOKEN);
    }
  });
});

describe("F4-EDI-R05-SRV (B2): the resolutions of the record on the page", () => {
  it("names keep_local and its base for a listed segment, as the JCS text", async () => {
    resolutions = [mark(HASH, "0"), mark("e".repeat(64), 3)];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.resolutions).toEqual({ [HASH]: { kind: "keep_local", conflictBaseRevision: 0 } });
    expect(answer.body).toBe(JSON.stringify(body));
    expect(answer.body).not.toContain("e".repeat(64));
  });

  it("a malformed resolution row is 503 context, never a page without it", async () => {
    resolutions = [mark(HASH, -1)];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
  });

  it("ZD401 from the resolutions is 401", async () => {
    resolutions = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
  });

  it("a throw from the resolutions is 503 context", async () => {
    resolutions = new Error("izmisljeno");
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
  });
});

describe("SRV-VRACANJE-VERZIJE-DNEVNIK: the restores of the record on the page", () => {
  it("names the restore and the revision restored from for a restore-shaped segment, as the JCS text", async () => {
    expect(RESTORE_SEGMENT).not.toBe(SEGMENT);
    sources[DOC] = found([RESTORE_HASH]);
    sessions = [sessionRow(RESTORE_HASH, "sesija-izmisljena-zv-1", MINUTE)];
    restores = [restoreRow(RESTORE_HASH, "3", "1"), restoreRow("e".repeat(64), "5", "2")];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.restores).toEqual({
      [RESTORE_HASH]: { kind: "restore", revision: 3, restoredFromRevision: 1 },
    });
    // The segment bytes are as stored: the mark is beside them, never in them.
    expect(body.segments).toEqual([RESTORE_SEGMENT]);
    expect(answer.body).toBe(JSON.stringify(body));
    expect(answer.body).not.toContain("e".repeat(64));
  });

  it("reads the restores and shows no mark on a segment whose last change is not a restore's", async () => {
    // The vector's one segment ends with a paste: a record naming it (the
    // lowest later revision with the same text) is never shown as a restore.
    restores = [restoreRow(HASH, "3", "1"), restoreRow("e".repeat(64), "5", "2")];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.restores).toEqual({});
    // The segment bytes are as stored: a mark is only ever beside them, never in them.
    expect(body.segments).toEqual([SEGMENT]);
    expect(answer.body).toBe(JSON.stringify(body));
    expect(queries.some((q) => q.text.includes("read_replay_restores"))).toBe(true);
  });

  it("a restore of a later revision is 503 context, never a page without it", async () => {
    restores = [restoreRow(HASH, "1", "3")];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
  });

  it("ZD401 from the restores is 401", async () => {
    restores = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
  });

  it("a throw from the restores is 503 context", async () => {
    restores = new Error("izmisljeno");
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
  });
});

describe("OPORAVAK-SLANJA: the client's statement of a segment on the page", () => {
  const ask = () => post(JSON.stringify({ documentId: DOC, from: 0 }));

  it("names only the segments of the page, beside their stored bytes, as the JCS text", async () => {
    stated[DOC] = [statedRow(HASH, "client"), statedRow("e".repeat(64), "client")];
    const answer = await ask();
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.stepsNotReceived).toEqual({ [HASH]: { statedBy: "client" } });
    expect(body.segments).toEqual([SEGMENT]);
    expect(answer.body).toBe(JSON.stringify(body));
    expect(answer.body).not.toContain("e".repeat(64));
  });

  it("a page without the statement has no key", async () => {
    stated[DOC] = [statedRow("e".repeat(64), "client")];
    const answer = await ask();
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual(FIRST.response.body);
  });

  it("a statement by anyone else, or one that cannot be read, is 503 context, never a page without it", async () => {
    for (const rows of [
      [statedRow(HASH, "server")],
      [statedRow(HASH, "client"), statedRow(HASH, "client")],
      new Error("izmisljeno"),
    ]) {
      stated[DOC] = rows;
      const answer = await ask();
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
    }
  });

  it("ZD401 from the statements is 401; a work the source does not find never asks for them", async () => {
    stated[DOC] = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await ask();
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
    queries.length = 0;
    const foreign = await post(JSON.stringify({ documentId: "dokument-tudji-1", from: 0 }));
    expect(foreign.status).toBe(404);
    expect(queries.some((q) => q.text.includes("steps_not_received"))).toBe(false);
  });
});

describe("REPRO-SESIJE-SRV: the writing sessions of the record on the first page", () => {
  it("names each session with its index range and server minutes, as the JCS text", async () => {
    sessions = [
      sessionRow(HASH, "sesija-izmisljena-zv-1", MINUTE),
      // A row past the listing (the record grew since) is not named.
      sessionRow("e".repeat(64), "sesija-izmisljena-zv-2", "2026-10-13T08:00:00.000Z"),
    ];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.arrivals).toEqual({ [HASH]: { receivedAt: MINUTE, late: false } });
    expect(body.sessions).toEqual([
      { number: 1, firstIndex: 0, lastIndex: 0, startedAt: MINUTE, endedAt: MINUTE },
    ]);
    expect(answer.body).toBe(JSON.stringify(body));
    // The client session id stays on the server; only the boundaries go out.
    expect(answer.body.split("sesija-izmisljena-zv-1").length).toBe(2);
    expect(answer.body).not.toContain("sesija-izmisljena-zv-2");
  });

  it("an empty record has no session and reads none", async () => {
    const answer = await post(JSON.stringify({ documentId: "dokument-izmisljeni-zv-2", from: 0 }));
    expect(answer.status).toBe(200);
    expect((JSON.parse(answer.body) as Record<string, unknown>).sessions).toEqual([]);
    expect(queries.some((q) => q.text.includes("read_replay_sessions_with_arrivals"))).toBe(false);
  });

  for (const [label, rows] of [
    ["a minute with seconds", [sessionRow(HASH, "s", "2026-10-12T08:03:07.000Z")]],
    ["a session id with a control character", [sessionRow(HASH, "s\u0001", MINUTE)]],
    ["a malformed hash", [sessionRow("X".repeat(64), "s", MINUTE)]],
    ["the same segment twice", [sessionRow(HASH, "s", MINUTE), sessionRow(HASH, "t", MINUTE)]],
    ["no row for a listed segment", []],
  ] as const) {
    it(`${label} is 503 context, never a page without its sessions`, async () => {
      sessions = [...rows];
      const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
    });
  }

  it("ZD401 from the sessions is 401", async () => {
    sessions = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
  });

  it("a throw from the sessions is 503 context", async () => {
    sessions = new Error("izmisljeno");
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
  });
});

describe("SRV-PRIJEDLOG-DNEVNIK: the accepted teacher's suggestions on the page", () => {
  it("names the event at its listed segment, with the version before it, as the JCS text", async () => {
    suggestions = [
      suggestionRow(HASH, "2", "1"),
      // A segment past the listing (the record grew since) is not named.
      {
        ...suggestionRow("e".repeat(64), 3, 2),
        suggestionId: "1e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b",
      },
    ];
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.suggestions).toEqual({
      [HASH]: {
        kind: "accepted_suggestion",
        suggestionId: SUGGESTION_ID,
        authorRole: "teacher",
        anchor: SUGGESTION_ANCHOR,
        beforeRevision: 1,
      },
    });
    expect(answer.body).toBe(JSON.stringify(body));
    expect(answer.body).not.toContain("1e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b");
  });

  for (const [label, rows] of [
    ["a role other than teacher", [{ ...suggestionRow(HASH, 2, 1), authorRole: "student" }]],
    ["a revision before that is not the one before", [suggestionRow(HASH, 2, 0)]],
    [
      "an anchor with an extra field",
      [{ ...suggestionRow(HASH, 2, 1), anchor: { ...SUGGESTION_ANCHOR, authorId: "x" } }],
    ],
  ] as const) {
    it(`${label} is 503 context, never a page without it`, async () => {
      suggestions = rows as unknown as Row[];
      const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
    });
  }

  it("ZD401 from the suggestions is 401", async () => {
    suggestions = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    const answer = await post(JSON.stringify({ documentId: DOC, from: 0 }));
    expect(answer.status).toBe(401);
    expect(JSON.parse(answer.body)).toEqual({ status: "unauthenticated" });
  });
});

describe("R-169: the UTC offset of the device of a segment on the page", () => {
  const ask = () => post(JSON.stringify({ documentId: DOC, from: 0 }));

  it("names only the segments of the page, as the JCS text; a page without one has no key", async () => {
    offsets[DOC] = [offsetRow(HASH, 0), offsetRow("e".repeat(64), 120)];
    const answer = await ask();
    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as Record<string, unknown>;
    expect(body.deviceOffsets).toEqual({ [HASH]: { utcOffsetMinutes: 0, statedBy: "client" } });
    expect(answer.body).toBe(JSON.stringify(body));
    expect(answer.body).not.toContain("e".repeat(64));
    offsets[DOC] = [offsetRow("e".repeat(64), 120)];
    expect(JSON.parse((await ask()).body)).toEqual(FIRST.response.body);
  });

  it("an offset no device can have, or one that cannot be read, is 503 context; ZD401 is 401", async () => {
    for (const rows of [
      [offsetRow(HASH, 61)],
      [offsetRow(HASH, 60), offsetRow(HASH, 60)],
      new Error("izmisljeno"),
    ]) {
      offsets[DOC] = rows;
      const answer = await ask();
      expect(answer.status).toBe(503);
      expect(JSON.parse(answer.body)).toEqual({ status: "unavailable", stage: "context" });
    }
    offsets[DOC] = Object.assign(new Error("izmisljeno"), { code: "ZD401" });
    expect((await ask()).status).toBe(401);
  });
});
