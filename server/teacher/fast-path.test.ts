import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryEvidencePayloadStore } from "../external/storage/in-memory-evidence-payload-store.ts";
import { readProcessSummary } from "../projection/process-summary-reader.ts";
import {
  EDIT_STEP_FORMAT_V1,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
} from "../domain/document/edit-step.ts";
import documentV4Vectors from "../domain/document/golden-vectors-v4.json" with { type: "json" };
import { headingNode, paragraphNode, textNode, type NodeId } from "../domain/document/schema.ts";
import { sha256WebCrypto } from "../domain/forensics/crypto.ts";
import {
  canonicalEvidenceSegmentV2,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
} from "../domain/forensics/evidence-segment-v2.ts";
import { canonicalizeJcs } from "../domain/forensics/jcs.ts";
import type { ActorTransaction, WithActor } from "../database/with-actor.ts";
import { STORAGE_NOT_CONFIGURED } from "../evidence/payload-reader.ts";
import { handleProcessSummaryRequest } from "../projection/process-summary.ts";

import { slidesSnapshotText } from "../domain/index.ts";
import { workExportHr } from "../../locales/index.ts";
import {
  handleFastPathRequest,
  readFastPath,
  readFastPathSecond,
  type FastPathRouteDeps,
} from "./fast-path.ts";

// Synthetic only: invented ids and names (Ana Testić, Čedo Izmišljeni, Branka
// Primjer), Vesna the teacher, Lorem ipsum text.
const ORIGIN = "http://localhost:3000";
const VESNA = "V".repeat(43);
const ASSIGNMENT = "33333333-3333-4333-8333-333333333333";
const FAK_A = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "pkg-ana-z1";
const THRESHOLDS = { sessionBreakAboveMinutes: 30, pasteListedAboveCharacters: 200 };
const STUDENT = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const NODE = (n: number) =>
  `00000000-0000-4000-8000-${(100 + n).toString().padStart(12, "0")}` as NodeId;

const BODY = canonicalizeJcs({
  schemaVersion: 1,
  nodes: [
    headingNode(NODE(1), 1, [textNode("Uvod")]),
    paragraphNode(NODE(2), [textNode("Lorem ipsum "), textNode("dolor", ["italic"])]),
  ],
});

async function record(
  documentId: string,
  store = new InMemoryEvidencePayloadStore(),
  transactionFormat:
    | typeof EDIT_STEP_FORMAT_V1
    | typeof EDIT_STEP_FORMAT_V4
    | typeof EDIT_STEP_FORMAT_V5 = EDIT_STEP_FORMAT_V1,
) {
  const hash = (n: number) => n.toString(16).padStart(64, "0");
  const hashes: string[] = [];
  for (const [i, minute] of ["10:00", "10:20"].entries()) {
    const at = `2026-10-20T${minute}:00.000Z`;
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "session-ana",
      segmentId: `segment-${i + 1}`,
      sequenceFrom: i + 1,
      sequenceTo: i + 1,
      observedStartedAt: at,
      observedEndedAt: at,
      initialDocumentHash: hash(i + 1),
      finalDocumentHash: hash(i + 2),
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [
        {
          sequence: i + 1,
          source: i === 0 ? "editor" : "paste",
          steps: [
            {
              stepType: "replace",
              from: 1,
              to: 1,
              slice: { content: [{ type: "text", text: "Lorem ipsum" }] },
            },
          ],
          beforeDocumentHash: hash(i + 1),
          afterDocumentHash: hash(i + 2),
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat },
      evidenceProfileId: "standard-v1",
    });
    const segmentHash = await sha256WebCrypto(payload);
    await store.putImmutable({
      institutionId: FAK_A,
      evidencePackageId: PACKAGE,
      segmentHash,
      canonicalPayload: payload,
    });
    hashes.push(segmentHash);
  }
  return { store, hashes };
}

type Row = Record<string, unknown>;

function work(n: number, hashes: string[], over: Row = {}): Row {
  return {
    student_id: STUDENT(n),
    given_name: "Ana",
    family_name: "Testić",
    document_id: `doc-${n}`,
    submitted: false,
    revision: "7",
    evidence_package_id: PACKAGE,
    head_segment_hash: hashes.at(-1) ?? null,
    segment_hashes: hashes,
    body: BODY,
    institution_id: FAK_A,
    ...over,
  };
}

function pending(n: number, over: Row = {}): Row {
  return {
    student_id: STUDENT(n),
    given_name: "Branka",
    family_name: "Primjer",
    document_id: null,
    submitted: null,
    revision: null,
    evidence_package_id: null,
    head_segment_hash: null,
    segment_hashes: null,
    body: null,
    institution_id: FAK_A,
    ...over,
  };
}

/** A database stand-in: each call answers the next row set, or throws. */
function database(...answers: (Row[] | Error)[]) {
  const queries: unknown[][] = [];
  const tokens: unknown[] = [];
  const withActor = vi.fn(async (token, fn) => {
    tokens.push(token);
    const answer = answers[Math.min(queries.length, answers.length - 1)]!;
    const tx: ActorTransaction = {
      async query(_text, values) {
        queries.push([...(values ?? [])]);
        if (answer instanceof Error) throw answer;
        return { rows: structuredClone(answer), rowCount: answer.length } as never;
      },
    };
    return fn(tx);
  }) as unknown as WithActor;
  return { withActor, queries, tokens };
}

function failure(code: string, message = "Ana Testić doc-1") {
  return Object.assign(new Error(message), { code });
}

function logger() {
  const lines: string[][] = [];
  return { lines, log: (message: string, code: string) => void lines.push([message, code]) };
}

function post(body: unknown, headers: Record<string, string> = {}, method = "POST") {
  return new Request(`${ORIGIN}/api/teacher/fast-path`, {
    method,
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

function deps(over: Partial<FastPathRouteDeps>): FastPathRouteDeps {
  return {
    withActor: database([]).withActor,
    payloads: STORAGE_NOT_CONFIGURED,
    thresholds: THRESHOLDS,
    expectedOrigin: ORIGIN,
    sessionToken: VESNA,
    log: () => undefined,
    ...over,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("readFastPath (B-11c, #757 D1 and D5)", () => {
  it("opens a canonical submitted V4 work and projects its citations and text blocks", async () => {
    const body = Buffer.from(documentV4Vectors.documentsV4[0]!.utf8Hex, "hex").toString("utf8");
    const { store, hashes } = await record("doc-1", undefined, EDIT_STEP_FORMAT_V4);
    const db = database([work(1, hashes, { submitted: true, body })]);
    const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
      payloads: store,
      thresholds: THRESHOLDS,
      log: logger().log,
    });
    expect(read).toMatchObject({
      kind: "ok",
      students: [
        {
          documentId: "doc-1",
          work: "submitted",
          record: {
            blocks: [
              { kind: "heading", text: "Kompostiranje u gradu" },
              {
                kind: "paragraph",
                text: "Prema podacima (Izmišljeni, 1973, cit. prema Izmišljena, 2019: str. 12) udio je x2 in situ vidi zalijepljeno uvezeno",
              },
              { kind: "paragraph", text: "Druga inačica." },
              { kind: "paragraph", text: "def prosjek(xs):\n    return sum(xs) / len(xs)" },
              { kind: "paragraph", text: "Svaki konačan skup je ograničen." },
            ],
          },
        },
      ],
    });
    expect(db.tokens).toStrictEqual([VESNA]);
    expect(db.queries).toStrictEqual([[ASSIGNMENT]]);
  });

  // ED-OGL-POPISI-SRV-2: v5 is read as v4 (document-schema-v5.md §8), no longer
  // refused as text_malformed.
  it("opens a canonical submitted V5 work and projects its text blocks as V4", async () => {
    const v4 = Buffer.from(documentV4Vectors.documentsV4[0]!.utf8Hex, "hex").toString("utf8");
    const body = v4.replace('"schemaVersion":4', '"schemaVersion":5');
    expect(body).toContain('"schemaVersion":5');
    const { store, hashes } = await record("doc-1", undefined, EDIT_STEP_FORMAT_V5);
    const db = database([work(1, hashes, { submitted: true, body })]);
    const { lines, log } = logger();
    const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
      payloads: store,
      thresholds: THRESHOLDS,
      log,
    });
    expect(lines).toStrictEqual([]);
    expect(read).toMatchObject({
      kind: "ok",
      students: [
        {
          documentId: "doc-1",
          work: "submitted",
          record: {
            blocks: [
              { kind: "heading", text: "Kompostiranje u gradu" },
              expect.objectContaining({ kind: "paragraph" }),
              { kind: "paragraph", text: "Druga inačica." },
              { kind: "paragraph", text: "def prosjek(xs):\n    return sum(xs) / len(xs)" },
              { kind: "paragraph", text: "Svaki konačan skup je ograničen." },
            ],
          },
        },
      ],
    });
  });

  it("gives each student, the text as blocks and the four-line record, in Croatian surname order", async () => {
    const { store, hashes } = await record("doc-1");
    const db = database([
      work(1, hashes, {
        document_id: "doc-1",
        given_name: "Ana",
        family_name: "Testić",
        submitted: true,
      }),
      pending(2, { given_name: null, family_name: null }),
      pending(3, { given_name: "Čedo", family_name: "Izmišljeni" }),
      pending(4, { given_name: "Cvita", family_name: "Izmišljeni" }),
      pending(5),
    ]);
    const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
      payloads: store,
      thresholds: THRESHOLDS,
    });
    expect(read.kind).toBe("ok");
    if (read.kind !== "ok") return;
    expect(read.students.map((s) => [s.surname, s.givenName])).toStrictEqual([
      ["Izmišljeni", "Cvita"],
      ["Izmišljeni", "Čedo"],
      ["Primjer", "Branka"],
      ["Testić", "Ana"],
      [null, null],
    ]);
    const ana = read.students[3]!;
    expect(ana).toMatchObject({
      id: STUDENT(1),
      documentId: "doc-1",
      work: "submitted",
      lastChangeAt: "2026-10-20T10:20:00.000Z",
    });
    expect(ana.record).toMatchObject({
      pastesWithoutSource: 1,
      blocks: [
        { kind: "heading", text: "Uvod" },
        { kind: "paragraph", text: "Lorem ipsum dolor" },
      ],
    });
    expect(read.students[2]).toStrictEqual({
      id: STUDENT(5),
      givenName: "Branka",
      surname: "Primjer",
      documentId: null,
      work: "notice_pending",
      lastChangeAt: null,
      record: null,
    });
    // The reader reaches the database only as the session, the assignment as a parameter.
    expect(db.tokens).toStrictEqual([VESNA]);
    expect(db.queries).toStrictEqual([[ASSIGNMENT]]);
  });

  it("gives the summary the student is shown, at function and route level (D-80 point 6)", async () => {
    const { store, hashes } = await record("doc-1");
    const fast = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([work(1, hashes, { document_id: "doc-1" })]).withActor,
      {
        payloads: store,
        thresholds: THRESHOLDS,
      },
    );
    const source = {
      status: "found" as const,
      institutionId: FAK_A,
      evidencePackageId: PACKAGE,
      head: { segmentHash: hashes[1]!, segmentCount: 2 },
      segmentHashes: hashes,
    };
    const student = await readProcessSummary(
      { source: { readSource: async () => source }, payloads: store, thresholds: THRESHOLDS },
      "doc-1",
    );
    const route = await handleProcessSummaryRequest(post({ documentId: "doc-1" }), {
      withActor: database([
        {
          outcome: "found",
          institution_id: FAK_A,
          evidence_package_id: PACKAGE,
          segment_hashes: hashes,
        },
      ]).withActor,
      payloads: store,
      thresholds: THRESHOLDS,
      expectedOrigin: ORIGIN,
      sessionToken: "A".repeat(43),
    });
    expect(fast.kind === "ok" && student.status === "ok").toBe(true);
    if (fast.kind !== "ok" || student.status !== "ok") return;
    const summary = fast.students[0]!.record!.summary;
    expect(canonicalizeJcs(summary)).toBe(student.body);
    expect(canonicalizeJcs(summary)).toBe(await route.text());
  });

  it("reads once more when the listing does not end at the head, then gives the second answer", async () => {
    const { store, hashes } = await record("doc-1");
    const stale = work(1, hashes.slice(0, 1), {
      document_id: "doc-1",
      head_segment_hash: hashes[1],
    });
    const db = database([stale], [work(1, hashes, { document_id: "doc-1" })]);
    const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
      payloads: store,
      thresholds: THRESHOLDS,
    });
    expect(read.kind).toBe("ok");
    expect(db.queries).toHaveLength(2);
  });

  it("gives unavailable after two reads that do not match, never a partial list", async () => {
    const { store, hashes } = await record("doc-1");
    const stale = work(1, hashes.slice(0, 1), {
      document_id: "doc-1",
      head_segment_hash: hashes[1],
    });
    const { lines, log } = logger();
    const db = database([pending(2), stale]);
    const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
      payloads: store,
      thresholds: THRESHOLDS,
      log,
    });
    expect(read).toStrictEqual({ kind: "unavailable" });
    expect(db.queries).toHaveLength(2);
    expect(lines).toStrictEqual([["fast path read failed", "head_mismatch"]]);
  });

  it.each<[string, Row]>([
    ["one name of the pair", pending(2, { given_name: null })],
    ["an empty name", pending(2, { family_name: "" })],
    ["a name over 255 characters", pending(2, { family_name: "x".repeat(256) })],
    ["a student id that is no UUID", pending(2, { student_id: "ana" })],
    ["a pending row with a body", pending(2, { body: BODY })],
    ["a revision that is no number", work(1, [], { revision: "-1" })],
    ["an institution that is no UUID", work(1, [], { institution_id: "fak-a" })],
    ["a package id outside the format", work(1, [], { evidence_package_id: "../pkg" })],
    ["a hash outside the format", work(1, ["AB"], { head_segment_hash: "AB" })],
    ["no submission flag", work(1, [], { submitted: null })],
    ["no body", work(1, [], { body: null })],
    ["a work id that is not a string", work(1, [], { document_id: 7 })],
    ["an empty work id", work(1, [], { document_id: "" })],
    ["a work id with a control character", work(1, [], { document_id: "doc\u0007" })],
    ["a work id over 256 characters", work(1, [], { document_id: "d".repeat(257) })],
    ["a work id with an edge space", work(1, [], { document_id: " doc-1" })],
    ["a work id over 256 code points", work(1, [], { document_id: "\u{1D49C}".repeat(257) })],
  ])("gives unavailable for a row with %s", async (_, row) => {
    const { lines, log } = logger();
    const read = await readFastPath(VESNA, ASSIGNMENT, database([pending(5), row]).withActor, {
      payloads: STORAGE_NOT_CONFIGURED,
      thresholds: THRESHOLDS,
      log,
    });
    expect(read).toStrictEqual({ kind: "unavailable" });
    expect(lines).toStrictEqual([["fast path read failed", "row_malformed"]]);
  });

  it("counts a name in code points, as login and the database do (F-149)", async () => {
    // 255 characters outside the BMP are 510 UTF-16 units; login and length() accept them.
    const long = "\u{1D400}".repeat(255);
    const read = (givenName: string) =>
      readFastPath(
        VESNA,
        ASSIGNMENT,
        database([pending(1, { given_name: givenName, family_name: "Testić" })]).withActor,
        {
          payloads: STORAGE_NOT_CONFIGURED,
          thresholds: THRESHOLDS,
          log: () => {},
        },
      );
    expect(await read(long)).toMatchObject({
      kind: "ok",
      students: [{ givenName: long, surname: "Testić" }],
    });
    expect(await read(`${long}\u{1D400}`)).toStrictEqual({ kind: "unavailable" });
  });

  it("gives unavailable for a text that is not the exact JCS of a document", async () => {
    const { lines, log } = logger();
    const body = JSON.stringify(JSON.parse(BODY), null, 1);
    const read = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([work(1, [], { body })]).withActor,
      {
        payloads: STORAGE_NOT_CONFIGURED,
        thresholds: THRESHOLDS,
        log,
      },
    );
    expect(read).toStrictEqual({ kind: "unavailable" });
    expect(lines).toStrictEqual([["fast path read failed", "text_malformed"]]);
  });

  it("gives unavailable when the record cannot be read, with the reader's closed code", async () => {
    const { hashes } = await record("doc-1");
    const { lines, log } = logger();
    const read = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([work(1, hashes, { document_id: "doc-1" })]).withActor,
      {
        payloads: new InMemoryEvidencePayloadStore(),
        thresholds: THRESHOLDS,
        log,
      },
    );
    expect(read).toStrictEqual({ kind: "unavailable" });
    expect(lines).toHaveLength(1);
    expect(lines[0]![1]).toMatch(/^[a-z_]+$/);
  });

  it("gives unauthorized for no open session and logs nothing", async () => {
    const { lines, log } = logger();
    const read = await readFastPath(VESNA, ASSIGNMENT, database(failure("ZD401")).withActor, {
      payloads: STORAGE_NOT_CONFIGURED,
      thresholds: THRESHOLDS,
      log,
    });
    expect(read).toStrictEqual({ kind: "unauthorized" });
    expect(lines).toStrictEqual([]);
  });

  it.each([
    ["ZD503", "ZD503"],
    ["an error with no code", undefined],
    ["a code outside SQLSTATE", "Ana Testić"],
  ])("logs only a closed code for %s, never a name, a text or an id", async (_, code) => {
    const { lines, log } = logger();
    const error = code === undefined ? new Error("Ana Testić doc-1") : failure(code);
    const read = await readFastPath(VESNA, ASSIGNMENT, database(error).withActor, {
      payloads: STORAGE_NOT_CONFIGURED,
      thresholds: THRESHOLDS,
      log,
    });
    expect(read).toStrictEqual({ kind: "unavailable" });
    expect(lines).toStrictEqual([
      ["fast path read failed", code === "ZD503" ? "ZD503" : "unknown"],
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/Ana|Testić|doc-1|VVVV|3333/);
  });

  it("reads the records from storage only after the transaction has closed (#780, Codex P2)", async () => {
    const { store, hashes } = await record("doc-1");
    const db = database([work(1, hashes, { document_id: "doc-1" })]);
    let open = false;
    const withActor = (async (token, fn) => {
      open = true;
      try {
        return await db.withActor(token, fn);
      } finally {
        open = false;
      }
    }) as WithActor;
    // Storage can outlast the pool's idle-in-transaction limit, so no read may
    // run while the transaction holds its connection.
    const payloads = new Proxy(store, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (open) throw new Error("storage read inside the transaction");
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const read = await readFastPath(VESNA, ASSIGNMENT, withActor, {
      payloads,
      thresholds: THRESHOLDS,
    });
    expect(read).toMatchObject({ kind: "ok", students: [{ id: STUDENT(1), work: "writing" }] });
  });

  it("refuses a malformed session token without reaching the database", async () => {
    const db = database([]);
    expect(
      await readFastPath("short", ASSIGNMENT, db.withActor, {
        payloads: STORAGE_NOT_CONFIGURED,
        thresholds: THRESHOLDS,
      }),
    ).toStrictEqual({ kind: "unauthorized" });
    expect(db.queries).toStrictEqual([]);
  });
});

const DECK = slidesSnapshotText({
  documentKind: "slides",
  schemaVersion: 1,
  slides: [
    {
      id: NODE(11),
      layout: "title",
      blocks: [{ type: "heading", id: NODE(12), slot: "title", text: "Lorem ipsum" }],
    },
  ],
});
const SHEET = canonicalizeJcs({
  schemaVersion: 1,
  kind: "spreadsheet",
  sheets: [{ id: NODE(13), name: "Lorem", rows: 10, columns: 3, cells: { A1: { value: 2 } } }],
});

/** A storage that fails the test when any payload is asked for. */
const UNTOUCHED_STORAGE = new Proxy(STORAGE_NOT_CONFIGURED, {
  get() {
    throw new Error("storage read for a work that has no text");
  },
});

describe("works without a text and damaged works, in both majors of the route", () => {
  const OTHER_KINDS = [
    ["slides", DECK],
    ["spreadsheet", SHEET],
  ] as const;

  it.each(OTHER_KINDS)(
    "the first major keeps the %s row and says its numbers were not calculated",
    async (kind, body) => {
      const { hashes } = await record("doc-1");
      const { lines, log } = logger();
      const db = database([work(1, hashes, { submitted: true, body }), pending(2)]);
      const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
        payloads: UNTOUCHED_STORAGE,
        thresholds: THRESHOLDS,
        log,
      });
      expect(read).toMatchObject({
        kind: "ok",
        students: [
          { id: STUDENT(2), work: "notice_pending", record: null },
          {
            id: STUDENT(1),
            documentId: "doc-1",
            work: "submitted",
            lastChangeAt: null,
            record: {
              pastesWithoutSource: 0,
              blocks: [{ kind: "paragraph", text: workExportHr.fastPathNotice[kind] }],
              summary: {
                sessions: { count: 0, items: [] },
                pastes: { listed: [], smallerCount: 0 },
                gaps: { items: [] },
              },
            },
          },
        ],
      });
      expect(workExportHr.fastPathNotice[kind]).toMatch(/^Poruka sustava: /);
      expect(lines).toStrictEqual([]);
    },
  );

  it.each(OTHER_KINDS)(
    "the second major names the %s kind and gives null, never zero",
    async (kind, body) => {
      const { hashes } = await record("doc-1");
      const { lines, log } = logger();
      const db = database([work(1, hashes, { body })]);
      const read = await readFastPathSecond(VESNA, ASSIGNMENT, db.withActor, {
        payloads: UNTOUCHED_STORAGE,
        thresholds: THRESHOLDS,
        log,
      });
      expect(read).toStrictEqual({
        kind: "ok",
        students: [
          {
            id: STUDENT(1),
            givenName: "Ana",
            surname: "Testić",
            documentId: "doc-1",
            work: "writing",
            workKind: kind,
            lastChangeAt: null,
            record: { pastesWithoutSource: null, blocks: null, summary: null },
            recordState: "not_calculated",
          },
        ],
      });
      expect(lines).toStrictEqual([]);
    },
  );

  it("the second major gives a text the record of the first, and names a missing work", async () => {
    const { store, hashes } = await record("doc-1");
    const rows = [work(1, hashes), pending(2)];
    const over = { payloads: store, thresholds: THRESHOLDS };
    const first = await readFastPath(VESNA, ASSIGNMENT, database(rows).withActor, over);
    const second = await readFastPathSecond(VESNA, ASSIGNMENT, database(rows).withActor, over);
    if (first.kind !== "ok") throw new Error("the first major did not read");
    expect(second).toStrictEqual({
      kind: "ok",
      students: [
        { ...first.students[0], workKind: null, recordState: "none" },
        { ...first.students[1], workKind: "text", recordState: "ready" },
      ],
    });
  });

  it.each([
    ["a text no reader knows", { body: '{"schemaVersion":99}' }, null, "text_malformed"],
    ["a broken package id", { evidence_package_id: "Ana Testić" }, null, "row_malformed"],
    ["a record that is gone", { evidence_package_id: "pkg-drugi" }, "text", /^[a-z_]+$/],
  ] as const)(
    "%s fails the first major and is one row of the second",
    async (_name, over, workKind, code) => {
      const { store, hashes } = await record("doc-1");
      const good = await record("doc-2", store);
      const rows = [work(1, hashes, over), work(2, good.hashes), pending(3)];
      const read = { payloads: store, thresholds: THRESHOLDS };
      const old = logger();
      expect(
        await readFastPath(VESNA, ASSIGNMENT, database(rows).withActor, { ...read, log: old.log }),
      ).toStrictEqual({ kind: "unavailable" });
      expect(old.lines).toStrictEqual([["fast path read failed", expect.stringMatching(code)]]);

      const { lines, log } = logger();
      const second = await readFastPathSecond(VESNA, ASSIGNMENT, database(rows).withActor, {
        ...read,
        log,
      });
      if (second.kind !== "ok") throw new Error("the second major did not read");
      expect(second.students.map((s) => [s.id, s.recordState])).toStrictEqual([
        [STUDENT(3), "none"],
        [STUDENT(1), "unreadable"],
        [STUDENT(2), "ready"],
      ]);
      expect(second.students[1]).toStrictEqual({
        id: STUDENT(1),
        givenName: "Ana",
        surname: "Testić",
        documentId: "doc-1",
        work: "writing",
        workKind,
        lastChangeAt: null,
        record: null,
        recordState: "unreadable",
      });
      // One line for the one damaged work, with a closed code and nothing of the work.
      expect(lines).toStrictEqual([["fast path work unreadable", expect.stringMatching(code)]]);
    },
  );

  it("the second major reads a moved head once more, then calls that work unreadable", async () => {
    const { store, hashes } = await record("doc-1");
    const moved = [work(1, hashes, { head_segment_hash: "f".repeat(64) })];
    const over = { payloads: store, thresholds: THRESHOLDS };
    const healed = database(moved, [work(1, hashes)]);
    expect(await readFastPathSecond(VESNA, ASSIGNMENT, healed.withActor, over)).toMatchObject({
      students: [{ recordState: "ready" }],
    });
    expect(healed.queries).toHaveLength(2);

    const { lines, log } = logger();
    const stuck = database(moved);
    expect(
      await readFastPathSecond(VESNA, ASSIGNMENT, stuck.withActor, { ...over, log }),
    ).toMatchObject({ students: [{ workKind: "text", record: null, recordState: "unreadable" }] });
    expect(stuck.queries).toHaveLength(2);
    expect(lines).toStrictEqual([["fast path work unreadable", "head_mismatch"]]);
  });

  it("a passing fault of the storage or the database is still the whole second list", async () => {
    const { hashes } = await record("doc-1");
    const { lines, log } = logger();
    const over = { payloads: STORAGE_NOT_CONFIGURED, thresholds: THRESHOLDS, log };
    const rows = database([work(1, hashes), pending(2)]);
    expect(await readFastPathSecond(VESNA, ASSIGNMENT, rows.withActor, over)).toStrictEqual({
      kind: "unavailable",
    });
    const down = database(failure("57P01"));
    expect(await readFastPathSecond(VESNA, ASSIGNMENT, down.withActor, over)).toStrictEqual({
      kind: "unavailable",
    });
    expect(lines).toStrictEqual([
      ["fast path read failed", "payload_unavailable"],
      ["fast path read failed", "57P01"],
    ]);
  });

  it("one corrupt object is one unreadable row, and a storage that is down is the whole list", async () => {
    const ana = await record("doc-1");
    const { hashes } = await record("doc-2", ana.store);
    const answering = (reason: string, segmentHash: string) => ({
      readImmutable: async (input: Parameters<typeof ana.store.readImmutable>[0]) =>
        input.segmentHash === segmentHash
          ? ({ status: "unavailable", reason } as const)
          : ana.store.readImmutable(input),
    });
    const rows = database([work(1, ana.hashes), work(2, hashes), pending(3)]);
    const { lines, log } = logger();
    const over = { thresholds: THRESHOLDS, log };

    const corrupt = { ...over, payloads: answering("storage_object_corrupt", ana.hashes[1]!) };
    const second = await readFastPathSecond(VESNA, ASSIGNMENT, rows.withActor, corrupt);
    if (second.kind !== "ok") throw new Error(second.kind);
    expect(new Map(second.students.map((s) => [s.id, s.recordState]))).toStrictEqual(
      new Map([
        [STUDENT(1), "unreadable"],
        [STUDENT(2), "ready"],
        [STUDENT(3), "none"],
      ]),
    );
    expect(lines).toStrictEqual([["fast path work unreadable", "storage_object_corrupt"]]);
    expect(await readFastPath(VESNA, ASSIGNMENT, rows.withActor, corrupt)).toStrictEqual({
      kind: "unavailable",
    });

    lines.length = 0;
    const down = { ...over, payloads: answering("storage_unavailable", ana.hashes[1]!) };
    expect(await readFastPathSecond(VESNA, ASSIGNMENT, rows.withActor, down)).toStrictEqual({
      kind: "unavailable",
    });
    expect(lines).toStrictEqual([["fast path read failed", "payload_unavailable"]]);
  });

  it("the second major keeps the session check and the empty list of the first", async () => {
    const over = { payloads: STORAGE_NOT_CONFIGURED, thresholds: THRESHOLDS };
    const db = database([]);
    const read = (token: string, id: string) => readFastPathSecond(token, id, db.withActor, over);
    expect(await read("short", ASSIGNMENT)).toStrictEqual({ kind: "unauthorized" });
    expect(await read(VESNA, "nije-uuid")).toStrictEqual({ kind: "ok", students: [] });
    expect(db.queries).toStrictEqual([]);
    expect(await read(VESNA, ASSIGNMENT)).toStrictEqual({ kind: "ok", students: [] });
    expect(
      await readFastPathSecond(VESNA, ASSIGNMENT, database(failure("ZD401")).withActor, over),
    ).toStrictEqual({ kind: "unauthorized" });
  });
});

describe("fast path route (B-11c, #757 D4)", () => {
  async function refused(response: Response, status: number, error: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toStrictEqual({ error });
  }

  it("answers 200 with the list, uncached, and passes the id lowercased", async () => {
    const db = database([pending(2)]);
    const response = await handleFastPathRequest(
      post({ assignmentId: ASSIGNMENT.toUpperCase() }),
      deps({ withActor: db.withActor }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toStrictEqual({
      kind: "ok",
      students: [
        {
          id: STUDENT(2),
          givenName: "Branka",
          surname: "Primjer",
          documentId: null,
          work: "notice_pending",
          lastChangeAt: null,
          record: null,
        },
      ],
    });
    expect(db.queries).toStrictEqual([[ASSIGNMENT]]);
  });

  it("names the work of each row with a record and none for a row without (#1284)", async () => {
    const { store, hashes } = await record("doc-1");
    const db = database([work(1, hashes, { document_id: "doc-1" }), pending(2)]);
    const response = await handleFastPathRequest(
      post({ assignmentId: ASSIGNMENT }),
      deps({ withActor: db.withActor, payloads: store }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { students: Record<string, unknown>[] };
    expect(body.students.map((s) => [s.id, s.documentId, s.work])).toStrictEqual([
      [STUDENT(2), null, "notice_pending"],
      [STUDENT(1), "doc-1", "writing"],
    ]);
  });

  it("keeps each work id with its own student when two works come in either order (#1284)", async () => {
    const one = await record("doc-1");
    const two = await record("doc-2", one.store);
    const rows = [
      work(1, one.hashes, { document_id: "doc-1", given_name: "Ana", family_name: "Testić" }),
      work(2, two.hashes, {
        document_id: "doc-2",
        given_name: "Dora",
        family_name: "Izmišljena",
        submitted: true,
      }),
    ];
    for (const order of [rows, [...rows].reverse()]) {
      const read = await readFastPath(VESNA, ASSIGNMENT, database(order).withActor, {
        payloads: one.store,
        thresholds: THRESHOLDS,
      });
      expect(read.kind).toBe("ok");
      if (read.kind !== "ok") return;
      expect(read.students.map((s) => [s.id, s.documentId, s.work])).toStrictEqual([
        [STUDENT(2), "doc-2", "submitted"],
        [STUDENT(1), "doc-1", "writing"],
      ]);
    }
  });

  it("accepts a work id of 256 characters, the longest the evidence segment holds (#1284)", async () => {
    const id = "d".repeat(256);
    const { store, hashes } = await record(id);
    const read = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([work(1, hashes, { document_id: id })]).withActor,
      {
        payloads: store,
        thresholds: THRESHOLDS,
      },
    );
    expect(read.kind === "ok" && read.students[0]!.documentId).toBe(id);
  });

  it("answers the same empty 200 for an assignment the reader does not teach or that does not exist", async () => {
    const response = await handleFastPathRequest(
      post({ assignmentId: ASSIGNMENT }),
      deps({ withActor: database([]).withActor }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ kind: "ok", students: [] });
  });

  it("refuses another method, origin or site", async () => {
    await refused(
      await handleFastPathRequest(post(null, {}, "GET"), deps({})),
      405,
      "method_not_allowed",
    );
    await refused(
      await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT }, { origin: "https://evil.example" }),
        deps({}),
      ),
      403,
      "origin_mismatch",
    );
    await refused(
      await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT }, { "sec-fetch-site": "cross-site" }),
        deps({}),
      ),
      403,
      "cross_site",
    );
  });

  it("refuses a reader with no session, before the body is read", async () => {
    const db = database([]);
    await refused(
      await handleFastPathRequest(
        post("{"),
        deps({ withActor: db.withActor, sessionToken: undefined }),
      ),
      401,
      "unauthorized",
    );
    await refused(
      await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT }),
        deps({ withActor: database(failure("ZD401")).withActor }),
      ),
      401,
      "unauthorized",
    );
    expect(db.queries).toStrictEqual([]);
  });

  it("refuses another media type, a body over the limit and a body that is not JSON", async () => {
    await refused(
      await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT }, { "content-type": "text/plain" }),
        deps({}),
      ),
      415,
      "unsupported_media_type",
    );
    await refused(
      await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT, pad: "x".repeat(2000) }),
        deps({}),
      ),
      413,
      "body_too_large",
    );
    await refused(await handleFastPathRequest(post("{"), deps({})), 400, "invalid_json");
  });

  it.each<[string, unknown]>([
    ["no assignment", {}],
    ["an id that is no UUID", { assignmentId: "z1" }],
    ["an id that is no string", { assignmentId: 7 }],
    ["a second key", { assignmentId: ASSIGNMENT, teacherId: STUDENT(9) }],
    ["an array", [ASSIGNMENT]],
    ["null", null],
  ])("refuses a body with %s as 422, without reaching the database", async (_, body) => {
    const db = database([]);
    await refused(
      await handleFastPathRequest(post(body), deps({ withActor: db.withActor })),
      422,
      "invalid_input",
    );
    expect(db.queries).toStrictEqual([]);
  });

  it("answers 503 for invalid thresholds or an unreadable read, never a partial list", async () => {
    await refused(
      await handleFastPathRequest(post({ assignmentId: ASSIGNMENT }), deps({ thresholds: null })),
      503,
      "unavailable",
    );
    await refused(
      await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT }),
        deps({ withActor: database([pending(2), pending(3, { body: BODY })]).withActor }),
      ),
      503,
      "unavailable",
    );
  });

  it("shows what the window holds: one revision within P-03, the newer one after it (D3)", async () => {
    // RPC stand-in for app.fast_path_works: it keeps the revision of the
    // window's opening for five minutes of the fake clock, as the database does.
    vi.useFakeTimers({ now: new Date("2026-10-26T09:00:00Z") });
    let revision = 1;
    let openedAt: number | null = null;
    let held = 0;
    const withActor = vi.fn(async (_token, fn) =>
      fn({
        async query() {
          if (openedAt === null || Date.now() - openedAt >= 5 * 60_000) {
            openedAt = Date.now();
            held = revision;
          }
          return {
            rows: [pending(2, { given_name: "Ana", family_name: `Testić${held}` })],
            rowCount: 1,
          } as never;
        },
      }),
    ) as unknown as WithActor;
    const surname = async () => {
      const response = await handleFastPathRequest(
        post({ assignmentId: ASSIGNMENT }),
        deps({ withActor }),
      );
      return ((await response.json()) as { students: { surname: string }[] }).students[0]!.surname;
    };
    expect(await surname()).toBe("Testić1");
    revision = 2;
    vi.advanceTimersByTime(4 * 60_000 + 59_000);
    expect(await surname()).toBe("Testić1");
    vi.advanceTimersByTime(1_000);
    expect(await surname()).toBe("Testić2");
  });
});
