// NF-S-EVID-IZVOZ-SRV acceptance: the export before a submission passes the
// same signature check as the record after it (receipt v2 under the domain's
// receipt keys) and the same offline chain check, which replays it to the
// last segment's document (scripts/evidence-verify --chain); it says it is
// not a submission; it carries no time finer than a minute and no time per
// change (PRODUCT §5 rule 4, §9); and one changed byte, a foreign key or a
// manifest that claims a submission fails. Invented data only
// (test-support/evidence-export).
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { runChainVerify } from "../../../scripts/evidence-verify/index.ts";
import {
  KEY_ID,
  makeSigner,
  NOTICE,
  signedRecord,
  type SignedRecord,
} from "../../../test-support/evidence-export/index.ts";
import { reversedReads } from "../../../test-support/reversed-reads/index.ts";
import { messagesEn, messagesHr } from "../../../locales/index.ts";
import {
  canonicalizeJcs,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_SHA256,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_SHA256,
  SHEET_REVISION_ZERO_SHA256,
  SLIDES_REVISION_ZERO_SHA256,
  verifyCanonicalEvidencePayloadV2,
} from "../../domain/index.ts";

import { buildEvidenceExport, noticeText, type EvidenceExportInput } from "./build.ts";
import {
  EVIDENCE_EXPORT_FILES as FILES,
  EVIDENCE_EXPORT_CHAIN_FORMAT,
  MAX_EVIDENCE_EXPORT_FILE_BYTES as MAX,
  segmentFileName,
} from "./format.ts";
import { readGradeMarks, type EvidenceGradeMark } from "./grade-marks.ts";
import { readEvidenceExport, type EvidenceExportDeps } from "./service.ts";
import { verifyEvidenceExport } from "./verify.ts";

const utf8 = new TextEncoder();
const NOTE = {
  id: "00000000-0000-4000-8000-0000000e0001",
  eventId: "pastes/0",
  context: "own_notes",
  text: "Izmisljeno objasnjenje.",
  supersedes: null,
  // Seconds and milliseconds as the database keeps them; the export keeps the minute.
  createdAt: "2026-12-09T09:15:42.517Z",
};

const DISPUTE = {
  id: "00000000-0000-4000-8000-0000000f0001",
  eventId: NOTE.eventId,
  kind: "dispute" as const,
  text: "Ogledni prigovor na prikaz lijepljenja.",
  createdAt: NOTE.createdAt,
};

async function input(over: Partial<EvidenceExportInput> = {}): Promise<EvidenceExportInput> {
  const record = await signedRecord();
  return {
    documentId: record.documentId,
    evidencePackageId: record.evidencePackageId,
    segments: record.segments,
    receipts: record.receipts,
    keys: record.keys,
    notes: [NOTE],
    disputes: [],
    gradeMarks: [],
    initialDocument: null,
    submissions: [],
    notice: NOTICE,
    ...over,
  };
}

async function built(over: Partial<EvidenceExportInput> = {}) {
  const result = await buildEvidenceExport(await input(over));
  if (result.status !== "built") throw new Error(`refused: ${result.reason}`);
  return new Map(result.files.map((file) => [file.name, file.data]));
}

const json = (bytes: Uint8Array | undefined) =>
  JSON.parse(new TextDecoder().decode(bytes)) as unknown;

/** The chain package of an export as the offline CLI reads it, from memory. */
function chainCheck(files: ReadonlyMap<string, Uint8Array>) {
  return runChainVerify(["--chain", "izvoz", "--public-keys", `izvoz/${FILES.keys}`], {
    readFile: async (path: string, max: number) => {
      const bytes = files.get(path.replace(/^izvoz\//u, ""));
      if (bytes === undefined) return null;
      return bytes.byteLength > max ? ("too_large" as const) : bytes;
    },
    join: (directory: string, name: string) => `${directory}/${name}`,
  });
}

describe("buildEvidenceExport", () => {
  it("passes its own offline check and says it is not a submission", async () => {
    const files = await built();
    const record = await signedRecord();
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      documentId: record.documentId,
      segments: record.segments.length,
      receiptKeyIds: [KEY_ID],
    });
    expect(json(files.get(FILES.manifest))).toMatchObject({
      format: "ductura.evidence-export.v1",
      submission: false,
    });
    const notice = new TextDecoder().decode(files.get(FILES.notice));
    expect(notice).toContain(NOTICE.notSubmission);
    expect(notice).toContain(NOTICE.integrity);
  });

  it("lists each observed combination once and never copies a line break from a profile", async () => {
    const record = await signedRecord(undefined, 2, ["profile-a", "profile-a", "profile-b"]);
    const files = await built(record);
    const notice = new TextDecoder().decode(files.get(FILES.notice));
    expect(notice).toContain(`${NOTICE.versions.chain} ${EVIDENCE_EXPORT_CHAIN_FORMAT}`);
    expect(notice.split("\n").filter((line) => line.includes(" / "))).toEqual([
      "ductus-evidence-segment-v2 / ductus-edit-steps-v1 / profile-a",
      "ductus-evidence-segment-v2 / ductus-edit-steps-v1 / profile-b",
    ]);
    const unsafe = await built(await signedRecord(undefined, 2, ["profile\nforged"]));
    const safeText = new TextDecoder().decode(unsafe.get(FILES.notice));
    expect(safeText).not.toContain("forged");
    expect(safeText).toContain(NOTICE.versions.shortened);
    expect(safeText).toContain("standard-v1");
  });

  const SUBMITTED = {
    submissionId: "5b1c7a90-3f42-4e6d-9a18-0c2d4e6f8a10",
    apiVersion: "1.480.0",
    componentsSha256: "c".repeat(64),
    citationStyle: "apa",
    printVersion: 3,
    rules: { release: "0123456789ab", profileId: "fpzg" },
  };
  const noticeOf = async (over: Partial<EvidenceExportInput>) =>
    new TextDecoder().decode((await built(over)).get(FILES.notice));

  it("says under which version and rules every submission was taken, the latest first", async () => {
    const earlier = {
      ...SUBMITTED,
      submissionId: "11111111-3f42-4e6d-9a18-0c2d4e6f8a10",
      apiVersion: null,
      componentsSha256: null,
      printVersion: null,
      rules: null,
    };
    const text = await noticeOf({ submissions: [earlier, SUBMITTED] });
    expect(text).toContain(
      [
        "submissions",
        `submission ${SUBMITTED.submissionId}; api 1.480.0; components ${"c".repeat(64)}; style apa; print 3; release 0123456789ab; profile fpzg`,
        `submission ${earlier.submissionId}; api not-recorded; components not-recorded; style apa; print not-recorded`,
        "rules",
      ].join("\n"),
    );
    const other = { ...SUBMITTED, rules: { release: null, profileId: "fpzg\nforged" } };
    const guarded = await noticeOf({ submissions: [other] });
    expect(guarded).toContain("release not-recorded; profile not-recorded");
    expect(guarded).not.toContain("forged");
  });

  it("tells no submission from a list it may not give, and shortens a long one", async () => {
    expect(await noticeOf({ submissions: [] })).toContain("never-submitted");
    const hidden = await noticeOf({ submissions: null });
    expect(hidden).toContain("submissions-not-listed");
    expect(hidden).not.toContain("never-submitted");
    const many = Array.from({ length: 100 }, (_, at) => ({
      ...SUBMITTED,
      apiVersion: `1.${at}.0`,
    }));
    const long = await noticeOf({ submissions: many });
    expect(long).toContain("api 1.99.0;");
    expect(long).not.toContain("api 1.0.0;");
    expect(long).toContain("submissions-shortened\nrules");
    expect(long).toContain("standard-v1");
  });

  // The hash of an invented document that is no revision 0.
  const TEXT_START = "7".repeat(64);
  const QUESTIONS = [
    "attributable",
    "legible",
    "contemporaneous",
    "original",
    "accurate",
    "complete",
    "consistent",
    "enduring",
    "available",
  ] as const;

  it("answers the nine questions of the quality of the record in order, each on one line", async () => {
    const lines = (await noticeOf({})).split("\n");
    const from = lines.indexOf(NOTICE.quality.title);
    expect(from).toBeGreaterThan(0);
    expect(lines.slice(from + 1, from + 11)).toEqual([
      ...QUESTIONS.map((q) => (q === "complete" ? "q-complete q-gaps 0." : `q-${q}`)),
      "",
    ]);
  });

  it("counts every gap of the record and says when it starts from a text", async () => {
    const middle = await noticeOf(await signedRecord(undefined, 2, [], { gapBefore: 1 }));
    expect(middle).toContain("q-complete q-gaps 1.\n");
    // Events that never came in before the first segment are a gap too.
    const start = await noticeOf({
      ...(await signedRecord(undefined, 2, [], { gapBefore: 0, start: TEXT_START })),
      initialDocument: "{}",
    });
    expect(start).toContain("q-complete q-gaps 1. q-start\n");
    const lost = await noticeOf(await signedRecord(undefined, 2, [], { start: TEXT_START }));
    expect(lost).toContain("q-complete q-gaps 0. q-start-not-kept\n");
  });

  it.each([
    ["text v1", REVISION_ZERO_SHA256],
    ["text v2", REVISION_ZERO_V2_SHA256],
    ["text v3", REVISION_ZERO_V3_SHA256],
    ["text v4", REVISION_ZERO_V4_SHA256],
    ["text v5", REVISION_ZERO_V5_SHA256],
    ["spreadsheet", SHEET_REVISION_ZERO_SHA256],
    ["slides", SLIDES_REVISION_ZERO_SHA256],
  ])("never says that an empty work starts from a text, kept or not: %s", async (_kind, start) => {
    const record = await signedRecord(undefined, 2, [], { start });
    for (const initialDocument of ["{}", null]) {
      const text = await noticeOf({ ...record, initialDocument });
      expect(text).toContain("q-complete q-gaps 0.\n");
    }
  });

  // The receipts of a team's shared document name its holder whoever sent the
  // segment (db/main/tests/348-team-document-evidence.sql), so the answer may
  // not call the account the sender's.
  it("says whose account the receipts of a team's document carry", () => {
    const hr = messagesHr.evidenceExport.quality.attributable;
    expect(hr).toContain(
      "U zajedničkom dokumentu tima to je račun nositelja dokumenta, a ne člana",
    );
    expect(hr).not.toContain("prijavljen");
    const en = messagesEn.evidenceExport.quality.attributable;
    expect(en).toContain("the holder of the document, not of the member who sent the change");
    expect(en).not.toContain("signed in");
  });

  it("answers none of them for a record with no segment", async () => {
    const text = await noticeOf({ segments: [], receipts: [], notes: [] });
    expect(text).toContain("q-empty\n");
    for (const question of QUESTIONS) expect(text).not.toContain(`q-${question}`);
  });

  it.each([messagesHr, messagesEn])(
    "keeps a long record with the words of the catalogue whole ($evidenceExport.versions.server)",
    async ({ evidenceExport }) => {
      const notice = { ...NOTICE, ...evidenceExport };
      const submissions = Array.from({ length: 60 }, () => SUBMITTED);
      const text = await noticeOf({ submissions, notice });
      for (const question of QUESTIONS) expect(text).toContain(evidenceExport.quality[question]);
      expect(text).toContain(evidenceExport.versions.submissions.shortened);
      expect(text).toContain("/ ductus-edit-steps-v1 / standard-v1");
      // The rules of the segments keep at least 2 KiB of the file.
      expect(utf8.encode(text).byteLength).toBeLessThan(MAX.notice - 2048);
    },
  );

  it("shortens the list at a whole row within the UTF-8 notice limit", async () => {
    const profiles = ["a".repeat(120), "b".repeat(120), "c".repeat(120)];
    const record = await signedRecord(undefined, 2, profiles);
    const notice = { ...NOTICE, check: "č".repeat((MAX.notice - 500) / 2) };
    const files = await built({ ...record, notice });
    const data = files.get(FILES.notice)!;
    expect(data.byteLength).toBeLessThanOrEqual(MAX.notice);
    const content = new TextDecoder().decode(data);
    expect(content).toContain(profiles[0]);
    expect(content).not.toContain("cccc");
    expect(content.endsWith(NOTICE.versions.shortened + "\n")).toBe(true);
    expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true });
    const oversized = { ...NOTICE, check: "č".repeat(MAX.notice / 2) };
    expect(await buildEvidenceExport(await input({ notice: oversized }))).toEqual({
      status: "refused",
      reason: "file_too_large",
    });
  });

  it("is replayed and its receipts verified by scripts/evidence-verify --chain", async () => {
    const files = await built();
    const record = await signedRecord();
    const outcome = await chainCheck(files);
    expect(outcome).toMatchObject({
      exitCode: 0,
      summary: {
        segments: record.segments.length,
        receipts: record.receipts.length,
        finalDocumentSha256: record.finalDocumentHash,
      },
    });
  });

  // A text work opened since 20261221230000_open_work_v4.sql starts at the v4
  // revision 0 and records ductus-edit-steps-v4: its export must replay too.
  it("of a v4 work is replayed by scripts/evidence-verify --chain to its last document", async () => {
    const record = await signedRecord(undefined, 4);
    const result = await buildEvidenceExport({
      ...(await input()),
      documentId: record.documentId,
      segments: record.segments,
      receipts: record.receipts,
      keys: record.keys,
    });
    if (result.status !== "built") throw new Error(`refused: ${result.reason}`);
    const files = new Map(result.files.map((file) => [file.name, file.data]));
    const notice = new TextDecoder().decode(files.get(FILES.notice));
    expect(notice).toContain("ductus-evidence-segment-v2 / ductus-edit-steps-v4 / standard-v1");
    expect(notice).not.toContain("ductus-edit-steps-v1");
    const outcome = await chainCheck(files);
    expect(outcome).toMatchObject({
      exitCode: 0,
      problem: null,
      summary: {
        segments: record.segments.length,
        receipts: record.receipts.length,
        finalDocumentSha256: record.finalDocumentHash,
      },
    });
  });

  it("gives the same bytes for the same record", async () => {
    const first = await buildEvidenceExport(await input());
    const second = await buildEvidenceExport(await input());
    if (first.status !== "built" || second.status !== "built") throw new Error("refused");
    expect(first.files.map((f) => f.name)).toEqual(second.files.map((f) => f.name));
    // Receipts are signed afresh per fixture (Ed25519 is deterministic), segments are fixed.
    first.files.forEach((file, i) => {
      if (file.name.startsWith("potvrda-") || file.name === FILES.keys) return;
      if (file.name === FILES.manifest || file.name === FILES.chain) return;
      // The crate lists the hash of each receipt file, so it follows the fixture's fresh keys.
      if (file.name === FILES.crate) return;
      expect(Buffer.from(file.data).equals(Buffer.from(second.files[i]!.data))).toBe(true);
    });
    const one = await input();
    expect(await buildEvidenceExport(one)).toEqual(await buildEvidenceExport(one));
  });

  it("holds no time finer than a minute outside the key validity, and no time per change", async () => {
    const files = await built();
    const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/u;
    const found: string[] = [];
    const walk = (value: unknown, path: string) => {
      if (typeof value === "string" && instant.test(value)) found.push(`${path}=${value}`);
      else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`));
      else if (typeof value === "object" && value !== null) {
        for (const [key, v] of Object.entries(value)) walk(v, `${path}.${key}`);
      }
    };
    for (const [name, bytes] of files) {
      if (name === FILES.notice || name === FILES.keys) continue;
      walk(json(bytes), name);
    }
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((entry) => !/T\d{2}:\d{2}:00\.000Z$/u.test(entry))).toEqual([]);
    // An event of a segment carries no time at all: only its order (`sequence`).
    for (const [name, bytes] of files) {
      if (!name.startsWith("odsjecak-")) continue;
      const events = (json(bytes) as { events: Record<string, unknown>[] }).events;
      for (const event of events) {
        const times = Object.entries(event).filter(
          ([key, v]) =>
            /at$|time|offset|ms$/iu.test(key) || (typeof v === "string" && instant.test(v)),
        );
        expect(times).toEqual([]);
      }
    }
    expect(json(files.get(FILES.notes))).toEqual([
      { ...NOTE, createdAt: "2026-12-09T09:15:00.000Z" },
    ]);
  });

  // ZNAK-BILJESKA-IZVOZ-SRV: the note beside a sign, with its place and every replaced version.
  it("carries the notes beside a sign, whole, also for a record with no segment yet", async () => {
    const eventId = "paste-sign/0a000000-0000-4000-8000-000000000001";
    const text = "Izmišljena bilješka: „iz predavanja”.\nDrugi redak.";
    const replaced = { ...NOTE, id: "00000000-0000-4000-8000-0000000e0002", eventId };
    const note = { ...NOTE, eventId, text, supersedes: replaced.id };
    for (const empty of [false, true]) {
      const files = await built({
        ...(empty ? { segments: [], receipts: [] } : {}),
        notes: [replaced, note],
      });
      expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true });
      expect(json(files.get(FILES.notes))).toMatchObject([
        { id: replaced.id, eventId, text: NOTE.text, supersedes: null },
        { id: note.id, eventId, text, supersedes: replaced.id },
      ]);
    }
  });

  it("retains the old export without disputes and links both kinds of response by event", async () => {
    const original = await built();
    expect(original.has("prigovori.json")).toBe(false);
    expect(await verifyEvidenceExport(original)).toMatchObject({ ok: true });
    const extra = { ...DISPUTE, actor: "not for export" };
    const amendment = {
      ...DISPUTE,
      id: "00000000-0000-4000-8000-0000000f0002",
      kind: "amendment" as const,
      text: "Ogledna dopuna.",
    };
    const files = await built({ disputes: [extra, amendment] });
    expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true });
    expect(await chainCheck(files)).toMatchObject({ exitCode: 0 });
    expect(files.get(FILES.notes)).toEqual(original.get(FILES.notes));
    const createdAt = "2026-12-09T09:15:00.000Z";
    expect(json(files.get("prigovori.json"))).toEqual({
      format: "ductura.event-disputes.v1",
      records: [
        { ...DISPUTE, createdAt },
        { ...amendment, createdAt },
      ],
    });
  });

  it("checks the listed response file and its closed schema even with an updated manifest", async () => {
    const name = "prigovori.json";
    const files = await built({ disputes: [DISPUTE] });
    const manifest = json(files.get(FILES.manifest)) as {
      files: { name: string; sha256: string; bytes: number }[];
    };
    const line = manifest.files.find((file) => file.name === name)!;
    files.delete(name);
    expect(await verifyEvidenceExport(files)).toEqual({
      ok: false,
      segment: null,
      problem: "file_missing",
    });
    for (const change of [
      { createdAt: DISPUTE.createdAt },
      { actor: "unexpected" },
      { kind: "other" },
      { text: " " },
      { text: "x".repeat(1001) },
      { eventId: "" },
    ]) {
      const row = { ...DISPUTE, createdAt: "2026-12-09T09:15:00.000Z", ...change };
      const bytes = utf8.encode(
        canonicalizeJcs({ format: "ductura.event-disputes.v1", records: [row] }),
      );
      files.set(name, bytes);
      expect(await verifyEvidenceExport(files)).toEqual({
        ok: false,
        segment: null,
        problem: "file_mismatch",
      });
      line.sha256 = createHash("sha256").update(bytes).digest("hex");
      line.bytes = bytes.byteLength;
      files.set(FILES.manifest, utf8.encode(canonicalizeJcs(manifest as never)));
      expect(await verifyEvidenceExport(files)).toEqual({
        ok: false,
        segment: null,
        problem: "disputes_malformed",
      });
    }
  });

  it("exports an empty record: no segments, a null head, still checked", async () => {
    const files = await built({ segments: [], receipts: [], initialDocument: null, notes: [] });
    expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true, head: null, segments: 0 });
    expect(json(files.get(FILES.chain))).toMatchObject({ segments: [], receipts: [], head: null });
    const notice = new TextDecoder().decode(files.get(FILES.notice));
    expect(notice).toContain(NOTICE.versions.empty);
    expect(notice).not.toContain("ductus-evidence-segment-");
    expect(files.has(FILES.initialDocument)).toBe(false);
  });

  it("refuses receipts signed by a key the export does not carry", async () => {
    const other = makeSigner("izmisljeni-drugi-kljuc");
    expect(await buildEvidenceExport(await input({ keys: [other.key] }))).toEqual({
      status: "refused",
      reason: "receipt_invalid",
    });
  });
});

// OC-241: what a published grade marked of its evidence package.
describe("the marks beside the published grades", () => {
  const mark = (record: SignedRecord, count: number, over: Partial<EvidenceGradeMark> = {}) => ({
    gradeId: "00000000-0000-4000-8000-00000000a241",
    publishedAt: "2026-12-09T10:15:42.517Z",
    evidencePackageId: record.evidencePackageId,
    segmentHash: record.segmentHashes[count - 1]!,
    segmentCount: count,
    ...over,
  });
  const text = (files: ReadonlyMap<string, Uint8Array>) =>
    new TextDecoder().decode(files.get(FILES.notice));

  it("match while the marked part of the record is the same, also with segments added later", async () => {
    const record = await signedRecord();
    expect(record.segments.length).toBeGreaterThan(1);
    const files = await built({
      gradeMarks: [
        mark(record, 1),
        mark(record, record.segments.length, { gradeId: "00000000-0000-4000-8000-00000000b241" }),
      ],
    });
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      gradeMarks: { matching: 2, differing: 0 },
    });
    expect(json(files.get(FILES.gradeMarks))).toMatchObject({
      format: "ductura.grade-evidence-marks.v1",
      grades: [{ publishedAt: "2026-12-09T10:15:00.000Z", segmentCount: 1 }, {}],
    });
    expect(text(files)).toContain(NOTICE.gradeMarks.matching);
    expect(text(files)).not.toContain(NOTICE.gradeMarks.differing);
  });

  it("do not match a package changed after the publication, and the export is still given", async () => {
    const before = await signedRecord();
    // The same work with another profile in its segments: a valid chain of its own, other hashes.
    const after = await signedRecord(undefined, 2, ["profile-changed"]);
    expect(after.segmentHashes[0]).not.toBe(before.segmentHashes[0]);
    const files = await built({ ...after, gradeMarks: [mark(before, 1)] });
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      gradeMarks: { matching: 0, differing: 1 },
    });
    expect(text(files)).toContain(NOTICE.gradeMarks.differing);
    expect(text(files)).not.toContain(NOTICE.gradeMarks.matching);
  });

  it.each([
    ["another package", { evidencePackageId: "paket-drugi" }],
    ["more segments than the record has", { segmentCount: 999 }],
  ])("do not match with %s", async (_name, over) => {
    const record = await signedRecord();
    const files = await built({ gradeMarks: [mark(record, 1, over)] });
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      gradeMarks: { matching: 0, differing: 1 },
    });
  });

  it("are absent, file and line, when no published grade carries one", async () => {
    const files = await built();
    expect(files.has(FILES.gradeMarks)).toBe(false);
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      gradeMarks: { matching: 0, differing: 0 },
    });
    expect(text(files)).not.toMatch(/grade-marks-/u);
  });

  it("are a closed form: another key, a repeated grade or an empty list is refused", () => {
    const one = {
      gradeId: "00000000-0000-4000-8000-00000000a241",
      publishedAt: "2026-12-09T10:15:00.000Z",
      evidencePackageId: "paket",
      segmentHash: "a".repeat(64),
      segmentCount: 1,
    };
    const file = (grades: unknown) => ({ format: "ductura.grade-evidence-marks.v1", grades });
    expect(readGradeMarks(file([one]))).toEqual([one]);
    for (const grades of [
      [],
      [one, one],
      [{ ...one, grade: 5 }],
      [{ ...one, segmentCount: 0 }],
      [{ ...one, publishedAt: "2026-12-09T10:15:42.517Z" }],
      [{ ...one, segmentHash: "A".repeat(64) }],
    ]) {
      expect(readGradeMarks(file(grades))).toBeNull();
    }
  });

  it("never claim legal validity, in both languages", () => {
    const words = [messagesHr, messagesEn].flatMap((messages) =>
      Object.values(messages.evidenceExport.gradeMarks),
    );
    expect(words).toHaveLength(4);
    for (const word of words) {
      expect(word).not.toMatch(/prav[noa]|vjerodostoj|dokaz|zakon|legal|law|proof|prove|valid/iu);
    }
  });
});

describe("verifyEvidenceExport", () => {
  it("detects notice edits and accepts an original v1 notice with its own manifest", async () => {
    const files = await built();
    const legacy = utf8.encode(noticeText(NOTICE));
    files.set(FILES.notice, legacy);
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: false,
      problem: "file_mismatch",
    });
    const manifest = json(files.get(FILES.manifest)) as {
      files: { name: string; sha256: string; bytes: number }[];
    };
    // An original export has no crate either.
    files.delete(FILES.crate);
    manifest.files = manifest.files.filter((file) => file.name !== FILES.crate);
    const line = manifest.files.find((file) => file.name === FILES.notice)!;
    line.sha256 = createHash("sha256").update(legacy).digest("hex");
    line.bytes = legacy.byteLength;
    files.set(FILES.manifest, utf8.encode(canonicalizeJcs(manifest as never)));
    expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true });
    expect(await chainCheck(files)).toMatchObject({ exitCode: 0 });
  });

  it("fails on one changed byte of a segment, also when the manifest line is rewritten", async () => {
    const files = new Map(await built());
    const name = segmentFileName(0);
    const text = new TextDecoder()
      .decode(files.get(name))
      .replace(/"sequenceFrom":(\d)/u, (_, d: string) => `"sequenceFrom":${(Number(d) + 1) % 10}`);
    files.set(name, utf8.encode(text));
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: false,
      problem: "file_mismatch",
    });
    // The manifest made to match the changed file: the chain and receipts still fail.
    const manifest = json(files.get(FILES.manifest)) as {
      files: { name: string; sha256: string; bytes: number }[];
    };
    const line = manifest.files.find((file) => file.name === name)!;
    line.sha256 = createHash("sha256").update(files.get(name)!).digest("hex");
    line.bytes = files.get(name)!.byteLength;
    files.set(FILES.manifest, utf8.encode(canonicalizeJcs(manifest as never)));
    const outcome = await verifyEvidenceExport(files);
    expect(outcome.ok).toBe(false);
    expect(["chain_invalid", "receipt_segment_mismatch"]).toContain(
      outcome.ok ? null : outcome.problem,
    );
  });

  it("fails when the manifest claims a submission", async () => {
    const files = new Map(await built());
    const manifest = json(files.get(FILES.manifest)) as Record<string, unknown>;
    files.set(FILES.manifest, utf8.encode(JSON.stringify({ ...manifest, submission: true })));
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: false,
      problem: "not_marked_as_not_submission",
    });
  });

  it("fails on a file the manifest does not name", async () => {
    const files = new Map(await built());
    files.set("tipke.json", utf8.encode("[]"));
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: false,
      problem: "file_unexpected",
    });
  });
});

describe("readEvidenceExport", () => {
  async function deps(
    over: Partial<EvidenceExportDeps> = {},
    signedUpTo?: number,
    given?: SignedRecord,
  ) {
    const record = given ?? (await signedRecord());
    const hashes = await Promise.all(
      record.segments.map(async (bytes) => {
        const v = await verifyCanonicalEvidencePayloadV2(bytes);
        if (!v.ok) throw new Error("fixture");
        return v.sha256;
      }),
    );
    const store = new Map(hashes.map((hash, i) => [hash, record.segments[i]!]));
    const asked: string[] = [];
    const value: EvidenceExportDeps = {
      read: async () => ({
        status: "found",
        source: {
          institutionId: "9d4f1a2b-6c3e-4b57-8a90-1e2f3c4d5b6a",
          evidencePackageId: record.evidencePackageId,
          keys: record.keys,
          gradeMarks: [],
          segments: hashes.map((segmentHash, i) => ({
            segmentHash,
            receipt:
              signedUpTo !== undefined && i >= signedUpTo
                ? null
                : {
                    payload: record.receipts[i]!.payload,
                    signature: record.receipts[i]!.signature,
                  },
          })),
        },
      }),
      documentAt: async (_token, _id, hash) => {
        asked.push(hash);
        return null;
      },
      notes: async () => ({ status: "read", records: [] }),
      disputes: async () => ({ status: "read", records: [] }),
      submittedUnder: async () => ({ status: "read", submissions: [] }),
      payloads: {
        readImmutable: async ({ segmentHash }) => {
          const bytes = store.get(segmentHash);
          return bytes === undefined ? { status: "not_found" } : { status: "found", bytes };
        },
      },
      notice: NOTICE,
      ...over,
    };
    return { value, asked, record };
  }

  it("builds the same export when reads end in reverse order", async () => {
    const { value, record } = await deps();
    const reads = reversedReads(value.payloads.readImmutable, ({ segmentHash }) => segmentHash);
    const direct = await readEvidenceExport(value, "t".repeat(43), record.documentId);
    const reversed = await readEvidenceExport(
      { ...value, payloads: { readImmutable: reads.read } },
      "t".repeat(43),
      record.documentId,
    );
    expect(reversed.status).toBe("built");
    expect(reversed).toEqual(direct);
    expect(reads.seen.peak).toBeGreaterThan(1);
  });

  it("stops at the earliest segment that cannot be read, with its reason", async () => {
    const { value, record } = await deps();
    let asked = 0;
    const reads = reversedReads(
      async (answer: number) =>
        answer === 0
          ? ({ status: "found", bytes: record.segments[0]! } as const)
          : answer === 1
            ? ({ status: "not_found" } as const)
            : ({ status: "unavailable", reason: "timeout" } as const),
      String,
    );
    const result = await readEvidenceExport(
      { ...value, payloads: { readImmutable: () => reads.read(asked++) } },
      "t".repeat(43),
      record.documentId,
    );
    expect(record.segments.length).toBeGreaterThan(2);
    expect(result).toEqual({ status: "unavailable", reason: "storage_not_found" });
  });

  it("ends at the last segment whose receipt is signed (the last confirmed revision)", async () => {
    const length = (await signedRecord()).segments.length;
    expect(length).toBeGreaterThan(1);
    const { value, record } = await deps({}, length - 1);
    const result = await readEvidenceExport(value, "t".repeat(43), record.documentId);
    if (result.status !== "built") throw new Error(result.status);
    expect(result.head?.segmentCount).toBe(record.segments.length - 1);
    expect(result.files.some((f) => f.name === segmentFileName(record.segments.length - 1))).toBe(
      false,
    );
  });

  it("asks for no starting document when the record starts at a revision 0", async () => {
    const { value, asked, record } = await deps();
    const result = await readEvidenceExport(value, "t".repeat(43), record.documentId);
    if (result.status !== "built") throw new Error(result.status);
    expect(asked).toEqual([]);
    expect(result.files.some((f) => f.name === FILES.initialDocument)).toBe(false);
  });

  it("says nothing of an earlier text for a new v4 work, whose empty document is stored", async () => {
    const record = await signedRecord(undefined, 4);
    const asked: string[] = [];
    const { value } = await deps(
      {
        documentAt: async (_token, _id, hash) => {
          asked.push(hash);
          return hash === REVISION_ZERO_V4_SHA256 ? REVISION_ZERO_V4_JCS : null;
        },
      },
      undefined,
      record,
    );
    const result = await readEvidenceExport(value, "t".repeat(43), record.documentId);
    if (result.status !== "built") throw new Error(result.status);
    expect(asked).toEqual([REVISION_ZERO_V4_SHA256]);
    const files = new Map(result.files.map((file) => [file.name, file.data]));
    expect(new TextDecoder().decode(files.get(FILES.initialDocument))).toBe(REVISION_ZERO_V4_JCS);
    const text = new TextDecoder().decode(files.get(FILES.notice));
    expect(text).toContain("q-complete q-gaps 0.\n");
    expect(text).not.toContain("q-start");
  });

  it("never exports a partial record if the second access check refuses the reader", async () => {
    for (const status of ["unauthorized", "not_found"] as const) {
      const { value, record } = await deps({ disputes: async () => ({ status }) });
      expect(await readEvidenceExport(value, "token", record.documentId)).toEqual({
        status: status === "unauthorized" ? "unauthenticated" : "not_found",
      });
    }
    const denied = await deps({
      read: async () => ({ status: "not_found" }),
      disputes: async () => {
        throw new Error("must not read disputes");
      },
    });
    expect(await readEvidenceExport(denied.value, "token", denied.record.documentId)).toEqual({
      status: "not_found",
    });
  });

  it("passes not_found and unauthenticated through, and a missing object is unavailable", async () => {
    const notFound = await deps({ read: async () => ({ status: "not_found" }) });
    expect(await readEvidenceExport(notFound.value, "t".repeat(43), "x")).toEqual({
      status: "not_found",
    });
    const anonymous = await deps({ read: async () => ({ status: "unauthenticated" }) });
    expect(await readEvidenceExport(anonymous.value, "t".repeat(43), "x")).toEqual({
      status: "unauthenticated",
    });
    const lost = await deps({ payloads: { readImmutable: async () => ({ status: "not_found" }) } });
    expect(await readEvidenceExport(lost.value, "t".repeat(43), lost.record.documentId)).toEqual({
      status: "unavailable",
      reason: "storage_not_found",
    });
  });
});
