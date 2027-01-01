import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, FRESH_FORBIDDEN } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-1312 (plan M7.10; D-49, A-07, D-173, D-263 Q24): the portable record
// of one submission, for the student who submitted it. A deterministic ZIP
// (stored entries, fixed time and order: the same submission gives the same
// bytes) of the signed receipt V2, its key, the exact submitted text, the
// receipt PDF whose QR carries only the submission id and the SHA-256 of the
// text in the URL fragment, and, once the day is closed, the signed daily
// root with the Merkle proof of the receipt's entry (SRV-1311), all named in
// manifest.json with their SHA-256. It is checked offline with
// scripts/evidence-verify --record or through the existing public check of
// the receipt; there is no new public route with data.

const SubmissionId = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});

export const studentPortableRecordGet = defineRoute({
  id: "student.portable-record.get",
  method: "GET",
  path: "/api/v1/student/submissions/{submissionId}/portable-record",
  inventory: "app/api/student/submissions/[submissionId]/portable-record/route.ts",
  access: "student_owner",
  summary:
    "Download the portable record of the caller's own submission as application/zip (prenosivi-zapis.zip). The ZIP holds manifest.json (format ductura.portable-record.v1: the submission id, dailyRoot included or pending, and every other file with its size and SHA-256), potvrda.json (the signed submission receipt V2), kljuc-potvrde.json (its public key and validity), rad.json (the exact submitted text, whose SHA-256 is the receipt's artifactSha256), potvrda-predaje.pdf (the receipt PDF; its QR carries only the submission id and that SHA-256, in the URL fragment) and, once the day of signing is closed, dnevni-korijen.json, kljuc-dnevnog-korijena.pem and merkle-dokaz.json (the signed daily root and the inclusion proof of the receipt's entry). The same submission gives the same bytes; X-Content-SHA256 is the SHA-256 of the ZIP. Another's, an unknown or a malformed submission, and one without a signed receipt, return 404.",
  request: { params: closed({ submissionId: SubmissionId }) },
  responses: [
    {
      status: 200,
      description: "ZIP bytes (application/zip); the contract format has no binary body",
      headers: ["content-disposition", "cache-control", "x-content-sha256"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// R-25: the record above with its list of files signed. In v1 nothing signs
// manifest.json, so the PDF could be changed together with its line. A new
// path, because a reader of v1 refuses a file and a format it does not know.
export const studentPortableRecordSecondGet = defineRoute({
  id: "student.portable-record-second.get",
  method: "GET",
  path: "/api/v1/student/submissions/{submissionId}/portable-record/v2",
  inventory: "app/api/student/submissions/[submissionId]/portable-record/v2/route.ts",
  access: "student_owner",
  summary:
    "Download the portable record of the caller's own submission with a signed list of files, as application/zip (prenosivi-zapis.zip). It is the record of student.portable-record.get with format ductura.portable-record.v2 in manifest.json and one file more, potpis-popisa.json: { schema ductura.portable-record-list.v1, key (the public Ed25519 key, SPKI DER in base64url), signature } over the schema, LF and the raw SHA-256 of the bytes of manifest.json. The manifest names every other file with its size and SHA-256, but not potpis-popisa.json. A reader trusts the signature only when the key is the receipt's own (kljuc-potvrde.json) or one the institution publishes (evidence.log-keys.get), so a file changed together with its line of the list is found. The same submission gives the same bytes while the server signs with the same key; X-Content-SHA256 is the SHA-256 of the ZIP. Another's, an unknown or a malformed submission, and one without a signed receipt, return 404; 503 also when the list cannot be signed.",
  request: { params: closed({ submissionId: SubmissionId }) },
  responses: [
    {
      status: 200,
      description: "ZIP bytes (application/zip); the contract format has no binary body",
      headers: ["content-disposition", "cache-control", "x-content-sha256"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// NF-S-EVID-IZVOZ-SRV (PRODUCT §6 Student 11): the student exports their own
// evidence at any time, before a submission too, in the form of the portable
// record: a deterministic ZIP whose manifest names every file with its
// SHA-256, checked offline with scripts/evidence-verify. It is not a
// submission and says so. Only the evidence class goes in (PRODUCT §5 rule 4,
// §9): segments with whole-minute times, never the per-change timing class
// or the student's own history of the work (rule 7).
export const studentEvidenceExportGet = defineRoute({
  id: "student.evidence-export.get",
  method: "GET",
  path: "/api/v1/student/works/{documentId}/evidence-export",
  inventory: "app/api/student/works/[documentId]/evidence-export/route.ts",
  access: "student_owner",
  summary:
    "Download the evidence of the caller's own work up to its last confirmed revision (the last segment whose receipt is signed) as application/zip (evidencija-rada.zip), at any time and before a submission too. It is not a submission: manifest.json (format ductura.evidence-export.v1) says submission false and procitaj-me.txt says so in words, with what the hash and the signatures do and do not show. manifest.json names every other file with its size and SHA-256: paket.json (the chain package of scripts/evidence-verify --chain, format ductura-evidence-chain-v1), odsjecak-NNNNN.json (the stored bytes of each segment in chain order: its events with their author source, pastes, imports and AI transfers, and its device times to the whole minute), potvrda-NNNNN.json (the signed receipt v2 of each segment, the minute the server accepted it), kljucevi-potvrda.json (the receipt keys of the work's evidence domain), napomene.json (the student's explanations of events, to the minute) and, when the record does not start at a revision 0, dokument-0.json. No per-change time, live view or own history of the work is included. The same record gives the same bytes; X-Content-SHA256 is the SHA-256 of the ZIP. Another's, an unknown or a malformed work returns 404, also for a teacher of the work.",
  request: {
    params: closed({ documentId: Type.String({ minLength: 1, maxLength: 256 }) }),
  },
  responses: [
    {
      status: 200,
      description:
        "ZIP bytes (application/zip); the contract format has no binary body. procitaj-me.txt also lists every submission of the work, the withdrawn ones too, with the API version and the components it was taken under, its citation style and print version and, for the submission that holds, the release and the profile of the formatting rules; what a submission did not record is said to be not recorded. It answers nine questions about the quality of the record (ALCOA+), each with what the answer does not show, and counts the gaps of the record; an export with no segment says that nothing was checked.",
      headers: ["content-disposition", "cache-control", "x-content-sha256"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    FRESH_FORBIDDEN,
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// OC-83 (rule 5, D-135): the record of one published grade for the student it
// was given to, readable without Ductura and an account. Only what the student
// already reads of the own work goes in; no published grade is the same 404 as
// another's work.
export const studentGradeRecordGet = defineRoute({
  id: "student.grade-record.get",
  method: "GET",
  path: "/api/v1/student/works/{documentId}/grade-record",
  inventory: "app/api/student/works/[documentId]/grade-record/route.ts",
  access: "student_owner",
  summary:
    "Download the record of the published grade of the caller's own work as application/zip (zapis-ocjene.zip), readable without Ductura and without an account. manifest.json (format ductura.grade-record.v1) is the table of contents: it names every other file with its size and SHA-256 and is not signed. zapis-ocjene.txt says everything in words; ocjena.json holds the published grades with their points, reasons and rubric version (official is always false: the official grade is the one in ISVU) and the submission that holds now with its revision, time, text hash and receipt digest; rubrika.json holds the latest published justification with the criteria and levels of the rubric version it was given by, the chosen levels and the feedback, and says whether it is the one the grade names; komentari.json holds the published comments of the work by role, without names, with times in five-minute windows; izjava.json holds the declaration bound to the submission or null; rad.json is the exact submitted text, left out when there is no submission; procitaj-me.txt says what the package holds and what it does not show. A draft grade, an unpublished justification or comment, a draft declaration and uploaded files never go in, and nothing says that one exists. The signed receipt itself is in the portable record (student.portable-record.get). Nothing is stored; the same data gives the same bytes, and a later comment, grade or submission changes them. X-Content-SHA256 is the SHA-256 of the ZIP. A work without a published grade, another's or an unknown work and a teacher of the work are the same 404.",
  request: {
    params: closed({ documentId: Type.String({ minLength: 1, maxLength: 256 }) }),
  },
  responses: [
    {
      status: 200,
      description: "ZIP bytes (application/zip); the contract format has no binary body",
      headers: ["content-disposition", "cache-control", "x-content-sha256"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// NF-PORTFELJ (prenosivi-portfelj-procesa, Daniel 8. 12. 2026.): the student's
// process portfolio across the whole study. The student alone names the works
// that go in (assignments from student.archive.get) and alone decides whom the
// file goes to: the server builds it in this answer and keeps nothing, so no
// teacher or institution read of it exists. Each work is its portable record
// exactly as student.portable-record.get gives it (the receipt signed with
// the institution's key), so the package is checked without Ductura.
/** At most this many works in one portfolio. */
export const PROCESS_PORTFOLIO_MAX_WORKS = 30;
const AssignmentId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

export const studentProcessPortfolioPost = defineRoute({
  id: "student.process-portfolio.post",
  method: "POST",
  path: "/api/v1/student/process-portfolio",
  inventory: "app/api/student/process-portfolio/route.ts",
  access: "student_owner",
  summary:
    "Build the caller's process portfolio across the whole study from the works the caller names: exactly {assignmentIds}, 1 to 30 distinct lowercase assignment ids (as student.archive.get lists them), at most 2048 bytes, as application/json. The answer is application/zip (portfelj-procesa.zip): manifest.json (format ductura.process-portfolio.v1: per work its record path, submission id, course, academic year, assignment title, kind, submission and signing time, afterDeadline, evidenceRecord, artifactSha256 and receipt digest; and every other file with its size and SHA-256), radovi/NN/prenosivi-zapis.zip (the portable record of the caller's current confirmed submission of each work, byte for byte as student.portable-record.get gives it, in the archive's order), europass.json (format ductura.process-portfolio.europass.v1, one entry per work for the Projects section of a Europass profile), dodatak-diplomi.txt (the same works in lines for a diploma supplement) and procitaj-me.txt (what the package holds, what the signatures do and do not show, how to check it offline). Nothing of a teacher (grade, comment, criteria), no history of the work and no per-change time is included. Nothing is stored: the portfolio exists only in this answer, so no teacher or institution can read it. The same selection gives the same bytes; X-Content-SHA256 is the SHA-256 of the ZIP. A named work that is not the caller's, is unknown, has no confirmed submission or no portable record makes the whole request 404, never a shorter portfolio.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 2048,
    body: closed({
      assignmentIds: Type.Array(AssignmentId, {
        minItems: 1,
        maxItems: PROCESS_PORTFOLIO_MAX_WORKS,
      }),
      // A repeated id is the route's 422 invalid_input (uniqueItems is not in the generated validator).
    }),
  },
  responses: [
    {
      status: 200,
      description: "ZIP bytes (application/zip); the contract format has no binary body",
      headers: ["content-disposition", "cache-control", "x-content-sha256"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const portableRecordRoutes = [
  studentPortableRecordGet,
  studentPortableRecordSecondGet,
  studentEvidenceExportGet,
  studentGradeRecordGet,
  studentProcessPortfolioPost,
] as const;
