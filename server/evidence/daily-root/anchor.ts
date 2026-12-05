// EVID-JAVNO-SIDRO: the daily checkpoint leaves our infrastructure. After the
// job has stored (and stamped) the day's signed note, this step
//
//  1. asks every configured witness to cosign the note (C2SP tlog-witness,
//     `add-checkpoint`): first with the old size 0 and no proof; a witness
//     that already knows the log answers `conflict` with the size it last
//     cosigned, and is asked once more with the RFC 9162 consistency proof
//     from that size. Every answer is checked here (cosignature.ts) under the
//     witness key the operator configured; nothing else from a witness is kept;
//  2. publishes the note with the valid cosignature lines through the
//     publisher port, outside our infrastructure, create-only: a day is
//     published once and never replaced. When the destination already holds
//     the day (an earlier run published, but did not store its record), the
//     held note counts only if its text is ours and it carries our own
//     signature line unchanged;
//  3. stores what was published as a day-addressed record
//     `{ day, format, note }`. A later run of the slot reads it and does
//     nothing more.
//
// Neither a missing witness nor a failed publication fails the job: the first
// is an alarm only (the next day's cumulative checkpoint is cosigned with a
// consistency proof that covers this day too), the second an alarm and the
// next run tries again. Only storage that refuses or does not answer fails
// it, as the time stamps do. The ports' shapes are written out here: evidence
// does not import external/anchor (docs/server-map.md §2).
import { canonicalizeJcs, decodeStrictUtf8, evidenceLogLeafHash } from "../../domain/index.ts";
import type { DayAddressedGroup, DayAddressedObjectStore } from "../../external/storage/index.ts";
import { evidenceLogConsistencyProof } from "../log-proofs/index.ts";

import {
  CHECKPOINT_NOTE_MAX_SIGNATURES,
  parseSignedCheckpointNote,
  type ParsedCheckpointNote,
} from "./checkpoint-note.ts";
import { isCosignatureOf, verifyCosignature, type WitnessKey } from "./cosignature.ts";
import { dayStart, sha256Hex, type DailyRootEntry } from "./daily-root.ts";
import type { DailyTimeStampStoreProblem } from "./timestamp.ts";

export const DAILY_ANCHOR_FORMAT = "ductura.evidence-daily-anchor.v1";
/** Witnesses one checkpoint asks; the note keeps one line for our own key. */
export const MAX_DAILY_WITNESSES = 8;
/** The longest witness answer read: a few signature lines. */
export const MAX_WITNESS_ANSWER_BYTES = 4096;
/** The longest stored anchor record. */
export const MAX_DAILY_ANCHOR_RECORD_BYTES = 64 * 1024;

const CODE = /^[a-z][a-z0-9_]{0,39}$/u;

/** What a witness answered to one add-checkpoint request. */
export type DailyWitnessAnswer =
  /** 200: the body's bytes, one or more signature lines; decoded here (strict UTF-8). */
  | { status: "cosigned"; body: Uint8Array }
  /** 409: the size the witness last cosigned for this log. */
  | { status: "conflict"; size: number }
  /** Anything else, as a closed code; never a body or message. */
  | { status: "failed"; code: string };

export type DailyWitnessPort = (
  input: {
    /** The witness's name, as in its verifier key. */
    witness: string;
    oldSize: number;
    proof: readonly Uint8Array[];
    /** The whole signed note. */
    note: string;
  },
  signal: AbortSignal,
) => Promise<DailyWitnessAnswer>;

export type DailyPublishAnswer =
  | { status: "published" }
  /** The destination already holds the day; `note` is the bytes it holds, decoded here. */
  | { status: "existing"; note: Uint8Array }
  | { status: "failed"; code: string };

export type DailyPublisherPort = (
  input: { day: string; note: string },
  signal: AbortSignal,
) => Promise<DailyPublishAnswer>;

export type DailyAnchorAlarm = {
  day: string;
  /** witness_missing: a witness gave no valid cosignature; publication_failed: nothing published. */
  kind: "witness_missing" | "publication_failed";
  witnesses: readonly string[];
  codes: readonly string[];
};

export type DailyAnchorDeps = {
  /** The witnesses the operator trusts; may be empty (publication only). */
  witnesses: readonly WitnessKey[];
  addCheckpoint: DailyWitnessPort;
  publish: DailyPublisherPort;
  alarm: (event: DailyAnchorAlarm) => void;
};

export type DailyAnchorRecord = { day: string; format: typeof DAILY_ANCHOR_FORMAT; note: string };

export type DailyAnchorResult =
  { status: "published" | "existing"; witnesses: readonly string[] } | { status: "not_published" };

export type AnchorDailyCheckpointInput = {
  readonly institutionId: string;
  readonly group: DayAddressedGroup;
  readonly day: string;
  /** The whole signed note of the stored checkpoint. */
  readonly note: string;
  /** The log entries through the day, read again only when a witness needs a proof. */
  readonly entriesThrough: () => Promise<readonly DailyRootEntry[]>;
  readonly store: Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed">;
  readonly anchor: DailyAnchorDeps;
  readonly fail: (code: DailyTimeStampStoreProblem) => Error;
  readonly signal: AbortSignal;
};

/** The day key of the anchor record: SHA-256(format ‖ LF ‖ day). */
export function dailyAnchorObjectHash(day: string): string {
  return sha256Hex(`${DAILY_ANCHOR_FORMAT}\n${day}`);
}

export function encodeDailyAnchor(record: DailyAnchorRecord): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(canonicalizeJcs(record));
}

/** A stored anchor record in its one spelling, or null. */
export function decodeDailyAnchor(value: unknown): DailyAnchorRecord | null {
  if (!(value instanceof Uint8Array) || value.byteLength > MAX_DAILY_ANCHOR_RECORD_BYTES)
    return null;
  const text = decodeStrictUtf8(value);
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length !== 3) return null;
  const { day, format, note } = record;
  if (typeof day !== "string" || dayStart(day) === null) return null;
  if (format !== DAILY_ANCHOR_FORMAT || typeof note !== "string") return null;
  if (parseSignedCheckpointNote(note) === null) return null;
  const decoded: DailyAnchorRecord = { day, format, note };
  return canonicalizeJcs(decoded) === text ? decoded : null;
}

const safeCode = (code: unknown, fallback: string): string =>
  typeof code === "string" && CODE.test(code) ? code : fallback;

/** The signature lines of `note` after its text, each with its LF. */
function signatureLines(note: string, text: string): string[] {
  const block = note.slice(text.length + 1);
  return block
    .slice(0, -1)
    .split("\n")
    .map((line) => `${line}\n`);
}

/**
 * Whether `held` is our checkpoint: the same text and our own signature line
 * (the first line of `ours`) unchanged. Other lines are not trusted from it;
 * the caller counts only cosignatures that verify.
 */
function isOurs(
  held: ParsedCheckpointNote,
  heldNote: string,
  ours: ParsedCheckpointNote,
  note: string,
): boolean {
  if (held.text !== ours.text) return false;
  const own = signatureLines(note, ours.text)[0];
  return own !== undefined && signatureLines(heldNote, held.text).includes(own);
}

/** The configured witnesses whose valid cosignature `parsed` carries. */
function cosignedBy(parsed: ParsedCheckpointNote, witnesses: readonly WitnessKey[]): string[] {
  return witnesses
    .filter((witness) =>
      parsed.signatures.some(
        (line) =>
          isCosignatureOf(line, witness) && verifyCosignature(parsed.text, line, witness).ok,
      ),
    )
    .map((witness) => witness.name);
}

/**
 * Asks the witnesses, publishes and stores the day's anchor record. Throws
 * only through `fail`, for storage that refuses or does not answer.
 */
export async function anchorDailyCheckpoint(
  input: AnchorDailyCheckpointInput,
): Promise<DailyAnchorResult> {
  const { anchor, store, day, signal } = input;
  const key = {
    institutionId: input.institutionId,
    group: input.group,
    dayKey: dailyAnchorObjectHash(day),
  };
  const parsedNote = parseSignedCheckpointNote(input.note);
  if (parsedNote === null) throw input.fail("storage_invalid");
  const ours: ParsedCheckpointNote = parsedNote;

  /** The stored record of the day when it is ours, null when none is stored. */
  async function readStored(): Promise<DailyAnchorRecord | null> {
    let read: Awaited<ReturnType<typeof store.readDayAddressed>>;
    try {
      read = await store.readDayAddressed(key);
    } catch {
      throw input.fail("storage_unavailable");
    }
    if (read.status === "not_found") return null;
    if (read.status !== "found") throw input.fail("storage_unavailable");
    const record = decodeDailyAnchor(read.bytes);
    const parsed = record === null ? null : parseSignedCheckpointNote(record.note);
    if (
      record === null ||
      parsed === null ||
      record.day !== day ||
      !isOurs(parsed, record.note, ours, input.note)
    )
      throw input.fail("storage_invalid");
    return record;
  }

  const stored = await readStored();
  if (stored !== null)
    return {
      status: "existing",
      witnesses: cosignedBy(parseSignedCheckpointNote(stored.note)!, anchor.witnesses),
    };

  // 1. The witnesses, one after another (at most MAX_DAILY_WITNESSES).
  const witnesses = anchor.witnesses.slice(0, MAX_DAILY_WITNESSES);
  const missing: { name: string; code: string }[] = [];
  let leaves: Uint8Array[] | null = null;
  async function leafHashes(): Promise<Uint8Array[]> {
    if (leaves !== null) return leaves;
    const entries = await input.entriesThrough();
    const read: Uint8Array[] = [];
    for (const entry of entries)
      read.push(await evidenceLogLeafHash(new Uint8Array(Buffer.from(entry.digest, "hex"))));
    leaves = read;
    return read;
  }

  /** The witness's valid cosignature line (LF included), or a closed code. */
  async function ask(witness: WitnessKey): Promise<{ line: string } | { code: string }> {
    let oldSize = 0;
    let proof: readonly Uint8Array[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let answer: DailyWitnessAnswer;
      try {
        answer = await anchor.addCheckpoint(
          { witness: witness.name, oldSize, proof, note: input.note },
          signal,
        );
      } catch {
        return { code: "witness_failed" };
      }
      if (typeof answer !== "object" || answer === null) return { code: "witness_outcome_invalid" };
      if (answer.status === "failed") return { code: safeCode(answer.code, "witness_failed") };
      if (answer.status === "conflict") {
        const size = answer.size;
        if (attempt > 0) return { code: "witness_conflict" };
        if (!Number.isSafeInteger(size) || size < 0) return { code: "witness_outcome_invalid" };
        // A witness that cosigned a larger tree of this log than ours: a fork or a rollback.
        if (size > ours.treeSize) return { code: "witness_ahead" };
        let hashes: Uint8Array[];
        try {
          hashes = await leafHashes();
        } catch {
          return { code: "log_unavailable" };
        }
        if (hashes.length !== ours.treeSize) return { code: "log_changed" };
        oldSize = size;
        proof = await evidenceLogConsistencyProof(hashes, size);
        continue;
      }
      if (answer.status !== "cosigned" || !(answer.body instanceof Uint8Array))
        return { code: "witness_outcome_invalid" };
      if (answer.body.byteLength > MAX_WITNESS_ANSWER_BYTES) return { code: "cosignature_invalid" };
      const body = decodeStrictUtf8(answer.body);
      if (body === null) return { code: "cosignature_invalid" };
      // The answer's lines, read with our text in front, so only signature lines parse.
      const parsed = parseSignedCheckpointNote(`${ours.text}\n${body}`);
      if (parsed === null) return { code: "cosignature_invalid" };
      const line = parsed.signatures.find((candidate) => isCosignatureOf(candidate, witness));
      if (line === undefined) return { code: "cosignature_missing" };
      const check = verifyCosignature(ours.text, line, witness);
      if (!check.ok) return { code: "cosignature_invalid" };
      const lines = signatureLines(`${ours.text}\n${body}`, ours.text);
      return { line: lines[parsed.signatures.indexOf(line)]! };
    }
    return { code: "witness_conflict" };
  }

  const cosignatures: string[] = [];
  for (const witness of witnesses) {
    if (signal.aborted) return { status: "not_published" };
    const result = await ask(witness);
    if ("line" in result) cosignatures.push(result.line);
    else missing.push({ name: witness.name, code: result.code });
  }
  if (signal.aborted) return { status: "not_published" };

  const room = CHECKPOINT_NOTE_MAX_SIGNATURES - ours.signatures.length;
  let note = input.note + cosignatures.slice(0, Math.max(0, room)).join("");
  if (parseSignedCheckpointNote(note) === null) note = input.note;

  // 2. Publish, create-only.
  let published: DailyPublishAnswer;
  try {
    published = await anchor.publish({ day, note }, signal);
  } catch {
    published = { status: "failed", code: "publisher_failed" };
  }
  if (signal.aborted) return { status: "not_published" };
  let final: string | null = null;
  let failedCode = "publisher_outcome_invalid";
  if (typeof published === "object" && published !== null) {
    if (published.status === "published") final = note;
    else if (published.status === "existing" && published.note instanceof Uint8Array) {
      const heldNote = decodeStrictUtf8(published.note);
      const held = heldNote === null ? null : parseSignedCheckpointNote(heldNote);
      if (heldNote !== null && held !== null && isOurs(held, heldNote, ours, input.note))
        final = heldNote;
      else failedCode = "publication_conflict";
    } else if (published.status === "failed")
      failedCode = safeCode(published.code, "publisher_failed");
  }
  if (final === null) {
    anchor.alarm({ day, kind: "publication_failed", witnesses: [], codes: [failedCode] });
    return { status: "not_published" };
  }

  // 3. Store what was published.
  const record: DailyAnchorRecord = { day, format: DAILY_ANCHOR_FORMAT, note: final };
  let put: Awaited<ReturnType<typeof store.putDayAddressed>>;
  try {
    put = await store.putDayAddressed({ ...key, canonicalPayload: canonicalizeJcs(record) });
  } catch {
    throw input.fail("storage_unavailable");
  }
  if (put.status === "conflict") {
    // Another run of the slot stored first; its record must be ours.
    if ((await readStored()) === null) throw input.fail("storage_invalid");
  } else if (put.status === "invalid") throw input.fail("storage_invalid");
  else if (put.status === "unavailable") throw input.fail("storage_unavailable");

  const present = cosignedBy(parseSignedCheckpointNote(final)!, witnesses);
  const absent = missing.filter((entry) => !present.includes(entry.name));
  for (const witness of witnesses)
    if (!present.includes(witness.name) && !absent.some((entry) => entry.name === witness.name))
      absent.push({ name: witness.name, code: "cosignature_not_published" });
  if (absent.length > 0)
    anchor.alarm({
      day,
      kind: "witness_missing",
      witnesses: absent.map((entry) => entry.name),
      codes: absent.map((entry) => entry.code),
    });
  return { status: put.status === "stored" ? "published" : "existing", witnesses: present };
}
