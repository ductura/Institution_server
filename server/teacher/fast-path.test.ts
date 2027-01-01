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

import { withRefs } from "../../test-support/work-ref/index.ts";
import { handleFastPathRequest, readFastPath, type FastPathRouteDeps } from "./fast-path.ts";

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
    shown_student_id: STUDENT(n),
    given_name: "Ana",
    family_name: "Testić",
    document_id: `doc-${n}`,
    shown_document_id: over.document_id ?? `doc-${n}`,
    submitted: false,
    revision: "7",
    evidence_package_id: PACKAGE,
    head_segment_hash: hashes.at(-1) ?? null,
    segment_hashes: hashes,
    body: BODY,
    institution_id: FAK_A,
    steps_not_received: [],
    ...over,
  };
}

function pending(n: number, over: Row = {}): Row {
  return {
    shown_student_id: STUDENT(n),
    given_name: "Branka",
    family_name: "Primjer",
    document_id: null,
    shown_document_id: null,
    submitted: null,
    revision: null,
    evidence_package_id: null,
    head_segment_hash: null,
    segment_hashes: null,
    body: null,
    institution_id: FAK_A,
    steps_not_received: [],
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
  // OS-2: the statement comes with the row, so one query still answers the class.
  it("shows the client's statement that earlier steps were not received, only on its own work", async () => {
    const { store, hashes } = await record("doc-1");
    const statement = { segment_hash: hashes[1], stated_by: "client", interruption_cause: null };
    const past = { segment_hash: "e".repeat(64), stated_by: "client", interruption_cause: null };
    const ask = async (steps: unknown) => {
      const db = database([work(1, hashes, { steps_not_received: steps })]);
      const { lines, log } = logger();
      const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
        payloads: store,
        thresholds: THRESHOLDS,
        log,
      });
      expect(db.queries).toStrictEqual([[ASSIGNMENT]]);
      return { lines, summary: read.kind === "ok" ? read.students[0]!.record!.summary : read.kind };
    };
    const plain = await ask([]);
    expect(plain.summary).not.toHaveProperty("stepsNotReceived");
    expect((await ask([statement, past])).summary).toStrictEqual({
      ...(plain.summary as object),
      stepsNotReceived: {
        evidenceKind: "declared",
        items: [
          {
            previousEndedAt: "2026-10-20T10:00:00.000Z",
            nextStartedAt: "2026-10-20T10:20:00.000Z",
          },
        ],
      },
      recordState: "has_gaps",
    });
    // A row that cannot be read fails the read, never a work without its statement.
    expect(await ask([{ ...statement, stated_by: "server" }])).toStrictEqual({
      lines: [["fast path read failed", "steps_not_received_unavailable"]],
      summary: "unavailable",
    });
    expect(await ask(null)).toStrictEqual({
      lines: [["fast path read failed", "row_malformed"]],
      summary: "unavailable",
    });
  });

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
                text: "Prema podacima (Izmišljeni, 1973, cit. prema Izmišljena, 2019: 12) udio je x2 in situ vidi zalijepljeno uvezeno",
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

  it("shows a citation of an incomplete V5 source with the mark, beside the work of another student (ED-POB-26)", async () => {
    const source = "cccccccc-cccc-4ccc-8ccc-000000000001";
    const citing = (record: object) =>
      canonicalizeJcs({
        schemaVersion: 5,
        sources: [{ id: source, ...record }],
        nodes: [
          {
            type: "paragraph",
            id: NODE(1),
            children: [
              { type: "text", text: "Tvrdnja ", marks: [] },
              { type: "citation", sourceId: source, locator: "7" },
            ],
          },
        ],
      });
    const complete = {
      type: "book",
      authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
      title: "Knjiga",
      year: 2020,
      place: "Zagreb",
      publisher: "Primjer",
    };
    const noPlace: Partial<typeof complete> = { ...complete };
    delete noPlace.place;
    for (const [record1, shown] of [
      [complete, "Tvrdnja (Izmišljeni, 2020: 7)"],
      [noPlace, "Tvrdnja (Izmišljeni, 2020: 7)"],
      [{ type: "book", title: "Samo naslov" }, "Tvrdnja (Samo naslov, [nepotpuno]: 7)"],
    ] as const) {
      const first = await record("doc-1", undefined, EDIT_STEP_FORMAT_V5);
      const second = await record("doc-2", first.store);
      const db = database([
        work(1, first.hashes, { body: citing(record1) }),
        work(2, second.hashes, { given_name: "Branka" }),
      ]);
      const { lines, log } = logger();
      const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
        payloads: first.store,
        thresholds: THRESHOLDS,
        log,
      });
      expect(lines).toStrictEqual([]);
      expect(read).toMatchObject({
        kind: "ok",
        students: [
          { documentId: "doc-1", record: { blocks: [{ kind: "paragraph", text: shown }] } },
          { documentId: "doc-2", record: { blocks: [{ text: "Uvod" }, {}] } },
        ],
      });
    }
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
    // The statement of steps not received reads the same in all three (OS-2).
    const marks = [{ segmentHash: hashes[1]!, statedBy: "client" as const }];
    const rows = [{ segment_hash: hashes[1], stated_by: "client", interruption_cause: null }];
    const fast = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([work(1, hashes, { document_id: "doc-1", steps_not_received: rows })]).withActor,
      {
        payloads: store,
        thresholds: THRESHOLDS,
      },
    );
    const source = {
      status: "found" as const,
      documentId: "doc-1",
      institutionId: FAK_A,
      evidencePackageId: PACKAGE,
      head: { segmentHash: hashes[1]!, segmentCount: 2 },
      segmentHashes: hashes,
    };
    const student = await readProcessSummary(
      {
        source: { readSource: async () => source },
        payloads: store,
        thresholds: THRESHOLDS,
        stepsNotReceived: { readStepsNotReceived: async () => ({ status: "found", marks }) },
      },
      "doc-1",
    );
    const route = await handleProcessSummaryRequest(post({ documentId: "doc-1" }), {
      withActor: withRefs(
        database(
          [
            {
              outcome: "found",
              institution_id: FAK_A,
              evidence_package_id: PACKAGE,
              segment_hashes: hashes,
            },
          ],
          rows,
        ).withActor,
      ),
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
    ["a student id that is no UUID", pending(2, { shown_student_id: "ana" })],
    ["a pending row with a body", pending(2, { body: BODY })],
    ["a revision that is no number", work(1, [], { revision: "-1" })],
    ["an institution that is no UUID", work(1, [], { institution_id: "fak-a" })],
    ["a package without its segments", work(1, [], { segment_hashes: null })],
    ["a package id outside the format", work(1, [], { evidence_package_id: "../pkg" })],
    ["a hash outside the format", work(1, ["AB"], { head_segment_hash: "AB" })],
    ["no submission flag", work(1, [], { submitted: null })],
    ["no body", work(1, [], { body: null })],
    ["a student without a shown id", pending(2, { shown_student_id: null })],
    ["a work without a shown id", work(1, [], { shown_document_id: null })],
    ["a shown work id without a work", pending(2, { shown_document_id: "doc-2" })],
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

  it("gives unavailable when storage does not answer, with the reader's closed code", async () => {
    const { hashes } = await record("doc-1");
    const { lines, log } = logger();
    const read = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([work(1, hashes, { document_id: "doc-1" })]).withActor,
      { payloads: STORAGE_NOT_CONFIGURED, thresholds: THRESHOLDS, log },
    );
    expect(read).toStrictEqual({ kind: "unavailable" });
    expect(lines).toStrictEqual([["fast path read failed", "payload_unavailable"]]);
  });

  const WITHHELD = { evidence_package_id: null, head_segment_hash: null, segment_hashes: null };
  it.each<[string, string, (hashes: string[], foreign: string[]) => Row]>([
    ["a record the database does not name", "record_withheld", () => WITHHELD],
    [
      "a segment that is not in storage",
      "payload_missing",
      (hashes) => ({
        segment_hashes: ["a".repeat(64), ...hashes.slice(1)],
      }),
    ],
    [
      "a segment left out",
      "predecessor_mismatch",
      (hashes) => ({ segment_hashes: hashes.slice(1) }),
    ],
    [
      "the record of another work",
      "document_mismatch",
      (_, foreign) => ({ head_segment_hash: foreign.at(-1), segment_hashes: foreign }),
    ],
  ])(
    "takes nothing from the other students for %s, and shows only the text (R-203)",
    async (_, code, over) => {
      const one = await record("doc-1");
      const two = await record("doc-2", one.store);
      const { lines, log } = logger();
      const db = database([
        work(2, two.hashes, { given_name: "Čedo", family_name: "Izmišljeni" }),
        work(1, one.hashes, { submitted: true, ...over(one.hashes, two.hashes) }),
        pending(3),
      ]);
      const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
        payloads: one.store,
        thresholds: THRESHOLDS,
        log,
      });
      expect(db.queries).toHaveLength(1);
      expect(read.kind === "ok" && read.students.map((s) => [s.id, s.record !== null])).toEqual([
        [STUDENT(2), true],
        [STUDENT(3), false],
      ]);
      expect(read.kind === "ok" && read.unreadable).toStrictEqual([
        {
          id: STUDENT(1),
          givenName: "Ana",
          surname: "Testić",
          documentId: "doc-1",
          work: "submitted",
          blocks: [
            { kind: "heading", text: "Uvod" },
            { kind: "paragraph", text: "Lorem ipsum dolor" },
          ],
        },
      ]);
      expect(lines).toStrictEqual([["fast path record unreadable", code]]);
    },
  );

  it("orders works without a readable record as the others, the unnamed last (R-203)", async () => {
    const read = await readFastPath(
      VESNA,
      ASSIGNMENT,
      database([
        work(1, [], { ...WITHHELD, given_name: null, family_name: null }),
        work(2, [], { ...WITHHELD, family_name: "Žic" }),
        work(3, [], { ...WITHHELD, family_name: "Čović" }),
      ]).withActor,
      { payloads: STORAGE_NOT_CONFIGURED, thresholds: THRESHOLDS, log: () => undefined },
    );
    expect(read).toMatchObject({ kind: "ok", students: [] });
    expect(read.kind === "ok" && read.unreadable?.map((s) => s.id)).toEqual([
      STUDENT(3),
      STUDENT(2),
      STUDENT(1),
    ]);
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

  it("answers the shown ids and reads the record by the work's own (ARH-S8c-3c)", async () => {
    const { store, hashes } = await record("doc-1");
    const shown = { shown_student_id: STUDENT(9), shown_document_id: STUDENT(8) };
    const db = database([work(1, hashes, { given_name: null, family_name: null, ...shown })]);
    const read = await readFastPath(VESNA, ASSIGNMENT, db.withActor, {
      payloads: store,
      thresholds: THRESHOLDS,
    });
    expect(read).toMatchObject({
      kind: "ok",
      students: [{ id: STUDENT(9), documentId: STUDENT(8), work: "writing" }],
    });
    expect(JSON.stringify(read)).not.toMatch(new RegExp(`doc-1|${STUDENT(1)}`));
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
