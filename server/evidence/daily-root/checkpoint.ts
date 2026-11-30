// M3.9-P05: the daily record of the evidence log in the form of the signed
// checkpoint note of the Ductus ADR 2026-11-02 §5 t. 4 (format v2). It
// replaces the JSON record { day, root, count, keyId, signature } of SRV-1311
// (format v1) for every new day; records already stored in v1 stay readable
// through verifyDailyRoot and are never rewritten (putImmutable).
//
// The note describes the cumulative log of D-93, not a tree of one day: its
// tree size is the number of entries accepted before the end of the day and
// its root is the Merkle root over all of them, in the order of the cutover
// (acceptedAt ascending, then the UTF-8 bytes of receiptId). So each day's
// checkpoint is a prefix extension of the day before (D-93: "Umjesto dnevnih
// stabala ... kumulativni append-only Merkle log"). The day itself is not in
// the note; the stored object carries it beside the note, outside the
// signature, so the verifier answers it only as `unsignedDay`.
//
// Stored form: the JCS text of { day, format, note }, where `note` is the
// exact signed note (text, empty line, signature line). Its UTF-8 bytes are
// the bytes a time stamp covers (ISTR-2 step 3, O-6(a)).
//
// Pure apart from node:crypto: no I/O, no clock. The check answers ok or a
// closed code; no input value is ever put into one.
import { type KeyObject } from "node:crypto";

import { canonicalizeJcs, decodeStrictUtf8, isPlainObject } from "../../domain/index.ts";
import {
  CHECKPOINT_NOTE_MAX_BYTES,
  CHECKPOINT_NOTE_MAX_SIGNATURES,
  verifyCheckpointNote,
  type CheckpointNoteBody,
} from "./checkpoint-note.ts";
import {
  DAY_MS,
  dailyRootOf,
  dayStart,
  MAX_DAILY_ROOT_ENTRIES,
  readEvidenceLogEntries,
  type DailyRootEntry,
  type DailyRootProblem,
} from "./daily-root.ts";

export const DAILY_CHECKPOINT_FORMAT = "ductura.evidence-daily-checkpoint.v2";
/**
 * Upper bound of the stored record, asked before it is decoded: the longest
 * note, each of its LFs written as two characters in JSON, and the day, the
 * format and the JSON around them.
 */
export const MAX_DAILY_CHECKPOINT_RECORD_BYTES =
  CHECKPOINT_NOTE_MAX_BYTES + (CHECKPOINT_NOTE_MAX_SIGNATURES + 4) + 256;

/** The stored record of one day in format v2. */
export type DailyCheckpointRecord = {
  day: string;
  format: typeof DAILY_CHECKPOINT_FORMAT;
  note: string;
};

/** What `verifyDailyCheckpoint` can say, as v1 plus the two answers of a note. */
export type DailyCheckpointProblem = DailyRootProblem | "origin_mismatch" | "signature_missing";

/**
 * The answer of `verifyDailyCheckpoint`. Only `treeSize` and `rootHash` (hex)
 * come from the signed note. The note signs the origin, the tree size and the
 * root, never the day: the day sits beside the note in the stored record, so
 * a record whose day was changed verifies the same as long as no entry falls
 * after it. `unsignedDay` is therefore only what the record says, named so
 * that no caller shows it as checked; a time stamp over the note (ISTR-2 step
 * 3, O-6(a)) is what will bind the note to a time.
 */
export type DailyCheckpointVerification =
  | { ok: true; treeSize: number; rootHash: string; unsignedDay: string }
  | { ok: false; problem: DailyCheckpointProblem };

const RECORD_KEYS = ["day", "format", "note"];

/** Whether every entry was accepted before the end of `day` (UTC): the log as it stood that midnight. */
export function entriesThroughDay(entries: readonly DailyRootEntry[], day: string): boolean {
  const start = dayStart(day);
  if (start === null) return false;
  return entries.every((entry) => Date.parse(entry.acceptedAt) < start + DAY_MS);
}

/**
 * Whether at most MAX_DAILY_ROOT_ENTRIES of `entries` were accepted on `day`
 * itself (UTC). The bound is of one day, as in v1; the tree size of the note
 * is the whole log and passes it after enough days.
 */
export function dayWithinEntryBound(entries: readonly DailyRootEntry[], day: string): boolean {
  const start = dayStart(day);
  if (start === null) return false;
  let onDay = 0;
  for (const entry of entries) {
    const time = Date.parse(entry.acceptedAt);
    if (time >= start && time < start + DAY_MS) onDay += 1;
  }
  return onDay <= MAX_DAILY_ROOT_ENTRIES;
}

/**
 * The log as it stood at the end of `day`, read once and ordered, or the
 * code of the first thing wrong with it: a bad entry, a repeated receipt id
 * or more than MAX_DAILY_ROOT_ENTRIES accepted on `day` is entries_malformed,
 * an entry accepted after `day` is entry_outside_day. Asked before anything
 * is hashed.
 */
export function readCheckpointEntries(
  value: unknown,
  day: string,
): DailyRootEntry[] | "entries_malformed" | "entry_outside_day" {
  const read = readEvidenceLogEntries(value);
  if (read === null) return "entries_malformed";
  if (!entriesThroughDay(read, day)) return "entry_outside_day";
  if (!dayWithinEntryBound(read, day)) return "entries_malformed";
  return read;
}

/** The body of the checkpoint over entries already read and ordered. */
export async function dailyCheckpointBody(
  origin: string,
  entries: readonly DailyRootEntry[],
): Promise<CheckpointNoteBody> {
  const root = await dailyRootOf(entries);
  return { origin, treeSize: entries.length, rootHash: new Uint8Array(Buffer.from(root, "hex")) };
}

/** The stored form: the JCS text of the record as UTF-8. */
export function encodeDailyCheckpoint(record: DailyCheckpointRecord): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    canonicalizeJcs({ day: record.day, format: record.format, note: record.note }),
  );
}

/** The record read once into a new plain object, or null. The note is checked by the verifier. */
export function readDailyCheckpointRecord(value: unknown): DailyCheckpointRecord | null {
  if (!isPlainObject(value)) return null;
  const own = Object.keys(value);
  if (own.length !== RECORD_KEYS.length || !RECORD_KEYS.every((key) => Object.hasOwn(value, key)))
    return null;
  const record = { day: value.day, format: value.format, note: value.note };
  if (
    dayStart(record.day) === null ||
    record.format !== DAILY_CHECKPOINT_FORMAT ||
    typeof record.note !== "string" ||
    record.note.length === 0 ||
    record.note.length > CHECKPOINT_NOTE_MAX_BYTES
  ) {
    return null;
  }
  return record as DailyCheckpointRecord;
}

/** The record from its stored bytes or as parsed JSON, or null. */
export function decodeDailyCheckpoint(value: unknown): DailyCheckpointRecord | null {
  if (!(value instanceof Uint8Array)) return readDailyCheckpointRecord(value);
  if (value.byteLength === 0 || value.byteLength > MAX_DAILY_CHECKPOINT_RECORD_BYTES) return null;
  // Strict UTF-8; a kept byte order mark is a character, so it fails to parse.
  const text = decodeStrictUtf8(new Uint8Array(value));
  if (text === null) return null;
  try {
    return readDailyCheckpointRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The raw 32-byte Ed25519 key of a KeyObject, or null. */
function rawEd25519(key: KeyObject | null): Uint8Array | null {
  if (key === null || key.type !== "public" || key.asymmetricKeyType !== "ed25519") return null;
  try {
    const jwk = key.export({ format: "jwk" });
    if (typeof jwk.x !== "string") return null;
    const raw = Buffer.from(jwk.x, "base64url");
    return raw.byteLength === 32 ? new Uint8Array(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Whether `record` (its stored bytes or the parsed object) holds a note of
 * `origin` signed by `publicKey` and whose size and root are exactly those of
 * `entries` (any order), all accepted before the end of the record's day. The
 * note's signature is checked first, so nothing it says is trusted before it.
 * The record's day is not under that signature and is answered as `unsignedDay`.
 */
export async function verifyDailyCheckpoint(
  record: unknown,
  entries: unknown,
  publicKey: KeyObject | null,
  origin: string,
): Promise<DailyCheckpointVerification> {
  const refuse = (problem: DailyCheckpointProblem): DailyCheckpointVerification => ({
    ok: false,
    problem,
  });
  try {
    const stored = decodeDailyCheckpoint(record);
    if (stored === null) return refuse("record_malformed");
    const key = rawEd25519(publicKey);
    if (key === null) return refuse("key_invalid");
    const note = verifyCheckpointNote(stored.note, { origin, publicKey: key });
    if (!note.ok)
      return refuse(note.problem === "note_malformed" ? "record_malformed" : note.problem);

    const read = readCheckpointEntries(entries, stored.day);
    if (typeof read === "string") return refuse(read);
    if (read.length !== note.treeSize) return refuse("count_mismatch");
    const root = await dailyRootOf(read);
    const signedRoot = Buffer.from(note.rootHash).toString("hex");
    return root === signedRoot
      ? { ok: true, treeSize: note.treeSize, rootHash: signedRoot, unsignedDay: stored.day }
      : refuse("root_mismatch");
  } catch {
    return refuse("verification_unavailable");
  }
}
