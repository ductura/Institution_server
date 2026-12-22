import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

/**
 * The add-in's two routes carry no cookie, so the origin layer does not check them
 * (server/http/mutation-request.ts, ADDIN_ROUTES): the LibreOffice extension sends
 * no Origin. Only the body guards of MUTATION_GUARD apply.
 */
const BODY_GUARD = MUTATION_GUARD.filter(
  (spec) => !["origin_missing", "origin_mismatch", "cross_site"].includes(spec.code),
);

// PROC-DODATAK-SRV (Ductus#2064, Ustav v1.13 C-14 „Rad pisan izvan Ducture”, C-45,
// N-1; docs/contracts/addin-link-v1.md): the reception of the add-in for Word and the
// extension for LibreOffice. The student links one document of a work with the add-in
// through a short-lived pairing code; the add-in sends snapshots of that document and
// the fact of a paste with its length. Never keys, other documents, other programs, the
// screen or the camera: the closed bodies have no field for them. Everything carries its
// source and is never shown as writing in Ductura (C-45). Database:
// 20261221790000_addin_link.sql.

/** The pairing code: this many characters of PAIRING_CODE_ALPHABET. */
export const PAIRING_CODE_LENGTH = 8;
/** Upper-case letters and digits without 0, 1, I, L and O, which read alike. */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Minutes a pairing code holds (the database sets the expiry). */
export const PAIRING_CODE_MINUTES = 10;
/** The longest snapshot, in code points. */
export const ADDIN_SNAPSHOT_MAX_CHARACTERS = 1_000_000;
/** The longest paste the add-in may report, in characters. */
export const ADDIN_PASTE_MAX_CHARACTERS = 10_000_000;
/**
 * The body of a record at most. The code-point bound is reachable for any text in
 * unescaped UTF-8 (at most 4 bytes per code point), so a longer snapshot fits here and
 * gets 422 invalid_input; only text with many JSON escapes reaches this bound first (413).
 */
export const ADDIN_RECORD_MAX_BODY_BYTES = 4 * 1024 * 1024;
/** The most records the list answers, newest first. */
export const ADDIN_RECORDS_LIST_MAX = 500;
/** The add-in's token: 32 random bytes in base64url, as a session token. */
export const ADDIN_TOKEN_PATTERN = "^[A-Za-z0-9_-]{43}$";

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Date.toISOString of a finite instant. */
const Timestamp = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

/** Where a record came from; never "typed in Ductura" (C-45). */
export const AddinSource = Type.Union([
  Type.Literal("addin_word"),
  Type.Literal("addin_libreoffice"),
]);
export type AddinSource = Static<typeof AddinSource>;

export const AddinLinkState = Type.Union([
  Type.Literal("pending"),
  Type.Literal("expired"),
  Type.Literal("paired"),
  Type.Literal("revoked"),
]);

export const AddinLink = closed({
  linkId: Uuid,
  state: AddinLinkState,
  /** null until the add-in pairs. */
  source: Type.Union([AddinSource, Type.Null()]),
  codeExpiresAt: Timestamp,
  createdAt: Timestamp,
  pairedAt: Type.Union([Timestamp, Type.Null()]),
  revokedAt: Type.Union([Timestamp, Type.Null()]),
});
export type AddinLink = Static<typeof AddinLink>;

const RecordKind = Type.Union([Type.Literal("snapshot"), Type.Literal("paste")]);
const SnapshotTrigger = Type.Union([Type.Literal("interval"), Type.Literal("save")]);
const Characters = Type.Integer({ minimum: 0, maximum: ADDIN_PASTE_MAX_CHARACTERS });

const recordFields = {
  recordId: Uuid,
  linkId: Uuid,
  kind: RecordKind,
  /** The cause of a snapshot; null for a paste. */
  trigger: Type.Union([SnapshotTrigger, Type.Null()]),
  /** A snapshot: the length of its text in code points; a paste: its length as reported. */
  characters: Characters,
  source: AddinSource,
  receivedAt: Timestamp,
};

export const AddinRecordSummary = closed(recordFields);
export type AddinRecordSummary = Static<typeof AddinRecordSummary>;

export const AddinRecord = closed({
  ...recordFields,
  /** The whole text of a snapshot; null for a paste (its content is never sent). */
  text: Type.Union([Type.String({ maxLength: 2 * ADDIN_SNAPSHOT_MAX_CHARACTERS }), Type.Null()]),
});
export type AddinRecord = Static<typeof AddinRecord>;

export const StudentAddinLinkState = closed({
  /** The live link of the work; null when there is none. */
  link: Type.Union([AddinLink, Type.Null()]),
  /** What the add-in sent for the work, over every link, newest first. */
  records: Type.Array(AddinRecordSummary, { maxItems: ADDIN_RECORDS_LIST_MAX }),
  /** How many records there are in all (records holds at most the newest 500). */
  recordCount: Type.Integer({ minimum: 0 }),
});
export type StudentAddinLinkState = Static<typeof StudentAddinLinkState>;

export const StudentAddinLinkCreated = closed({
  /** Shown once to the student, who types it into the add-in. Never stored. */
  code: Type.String({ pattern: `^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$` }),
  link: AddinLink,
});
export type StudentAddinLinkCreated = Static<typeof StudentAddinLinkCreated>;

export const AddinPairInput = closed({
  /** Case and spaces as typed are tolerated by the server: it upper-cases and drops spaces and hyphens. */
  code: Type.String({ minLength: 1, maxLength: 32 }),
  application: Type.Union([Type.Literal("word"), Type.Literal("libreoffice")]),
});
export type AddinPairInput = Static<typeof AddinPairInput>;

export const AddinPaired = closed({
  /** The add-in's only proof, sent as Authorization: Bearer. Shown once, never stored. */
  token: Type.String({ pattern: ADDIN_TOKEN_PATTERN }),
  linkId: Uuid,
  assignmentId: Uuid,
  source: AddinSource,
});
export type AddinPaired = Static<typeof AddinPaired>;

export const AddinSnapshotInput = closed({
  kind: Type.Literal("snapshot"),
  trigger: SnapshotTrigger,
  /** The whole text of the linked document as it is now. */
  text: Type.String({ maxLength: 2 * ADDIN_SNAPSHOT_MAX_CHARACTERS }),
  requestKey: RequestKeyWithoutConflict,
});
export const AddinPasteInput = closed({
  kind: Type.Literal("paste"),
  /** Only the length of what was pasted, never its content. */
  characters: Type.Integer({ minimum: 1, maximum: ADDIN_PASTE_MAX_CHARACTERS }),
  requestKey: RequestKeyWithoutConflict,
});
export const AddinRecordInput = Type.Union([AddinSnapshotInput, AddinPasteInput]);
export type AddinRecordInput = Static<typeof AddinRecordInput>;

export const AddinRecordAccepted = closed({
  recordId: Uuid,
  source: AddinSource,
  receivedAt: Timestamp,
});
export type AddinRecordAccepted = Static<typeof AddinRecordAccepted>;

const params = closed({ assignmentId: Type.String({ minLength: 1 }) });
const recordParams = closed({
  assignmentId: Type.String({ minLength: 1 }),
  recordId: Type.String({ minLength: 1 }),
});
const noQuery = Type.Object({}, { maxProperties: 0 });

const C23 =
  "Only the student of the work (a student of the assignment's course or the student of its mentorship), whatever the role; another student's work, an unknown and a malformed assignment are the same 404 (C-23).";
const C45 =
  "Everything the add-in sent carries its source (addin_word, addin_libreoffice) and is never shown as writing in Ductura (C-45).";
const PATH = "/api/v1/student/assignments/{assignmentId}/addin-link";
const INVENTORY = "app/api/student/assignments/[assignmentId]/addin-link/route.ts";

export const studentAddinLinkPost = defineRoute({
  id: "student.addin-link.post",
  method: "POST",
  path: PATH,
  inventory: INVENTORY,
  access: "student_owner",
  summary: `The student starts linking one document of the work with the add-in for Word or the extension for LibreOffice: no body. Answers 201 {code, link}: a pairing code of ${PAIRING_CODE_LENGTH} characters, valid for ${PAIRING_CODE_MINUTES} minutes and once, shown only in this answer, and the pending link. A pending or expired code of the work is replaced; a paired link is 409 conflict (disconnect it first). ${C23}`,
  request: { params },
  responses: [
    {
      status: 201,
      description: "the pairing code and the pending link",
      body: StudentAddinLinkCreated,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const studentAddinLinkGet = defineRoute({
  id: "student.addin-link.get",
  method: "GET",
  path: PATH,
  inventory: INVENTORY,
  access: "student_owner",
  summary: `The student reads the live link of the work (null when none) and everything the add-in sent for the work over every link, newest first, at most ${ADDIN_RECORDS_LIST_MAX}, with recordCount of all: {link, records, recordCount}. A record has no text here; student.addin-record.get gives it. No query. ${C23} ${C45}`,
  request: { params, query: noQuery },
  responses: [
    {
      status: 200,
      description: "the link and the records",
      body: StudentAddinLinkState,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const studentAddinLinkDelete = defineRoute({
  id: "student.addin-link.delete",
  method: "DELETE",
  path: PATH,
  inventory: INVENTORY,
  access: "student_owner",
  summary: `The student disconnects the live link of the work, pending or paired: the code and the add-in's token stop at once, and nothing more is received. Answers {link} as revoked; what was received stays and the student still reads it. No live link is 404. ${C23}`,
  request: { params },
  responses: [
    {
      status: 200,
      description: "the revoked link",
      body: closed({ link: AddinLink }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const studentAddinRecordGet = defineRoute({
  id: "student.addin-record.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/addin-records/{recordId}",
  inventory: "app/api/student/assignments/[assignmentId]/addin-records/[recordId]/route.ts",
  access: "student_owner",
  summary: `The student reads one record the add-in sent for the work, with the whole text of a snapshot (null for a paste, whose content is never sent). No query. A record of another work, of another student, an unknown and a malformed id are the same 404. ${C23} ${C45}`,
  request: { params: recordParams, query: noQuery },
  responses: [
    { status: 200, description: "the record", body: AddinRecord, headers: ["cache-control"] },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const addinPairPost = defineRoute({
  id: "addin.pair.post",
  method: "POST",
  path: "/api/v1/addin/pair",
  inventory: "app/api/addin/pair/route.ts",
  access: "anyone",
  summary: `The add-in for Word or the extension for LibreOffice pairs with the code the student got from student.addin-link.post: exactly {code, application}, at most 1 KiB, application/json; no session and no cookie are read. The code is upper-cased with spaces and hyphens dropped; it works once, for ${PAIRING_CODE_MINUTES} minutes, and only while its student is still the student of the work. Answers {token, linkId, assignmentId, source}: the token is shown only here and is the add-in's only proof for addin.records.post, valid for the one linked work until the student disconnects it. It is not a sign-in: it opens no session and reads nothing. A code that is unknown, expired, used or revoked is one 404; a body outside the contract is 422 invalid_input.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: AddinPairInput,
  },
  responses: [
    { status: 200, description: "the link token", body: AddinPaired, headers: ["cache-control"] },
  ],
  errors: [
    ...BODY_GUARD,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const addinRecordsPost = defineRoute({
  id: "addin.records.post",
  method: "POST",
  path: "/api/v1/addin/records",
  inventory: "app/api/addin/records/route.ts",
  access: "anyone",
  summary: `The add-in sends one record of the linked document with Authorization: Bearer <token> from addin.pair.post (no cookie is read): either {kind: "snapshot", trigger: "interval"|"save", text}, the whole text of the document as it is now (at most ${ADDIN_SNAPSHOT_MAX_CHARACTERS} code points), or {kind: "paste", characters}, the fact of a paste with its length and never its content. Nothing else is accepted: no keys, other documents, other programs, the screen or the camera; any other field is 422 invalid_input. At most ${ADDIN_RECORD_MAX_BODY_BYTES} bytes, application/json. A second snapshot of one link within 10 seconds is 429 too_many_attempts. A missing, malformed, unknown or revoked token, and a student no longer in the work's relation, are 401. Answers 201 {recordId, source, receivedAt}. ${C45}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: ADDIN_RECORD_MAX_BODY_BYTES,
    body: AddinRecordInput,
  },
  responses: [
    {
      status: 201,
      description: "the record as received",
      body: AddinRecordAccepted,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...BODY_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(429, "too_many_attempts"),
    error(503, "unavailable"),
  ],
});

export const addinLinkRoutes = [
  studentAddinLinkPost,
  studentAddinLinkGet,
  studentAddinLinkDelete,
  studentAddinRecordGet,
  addinPairPost,
  addinRecordsPost,
] as const;
