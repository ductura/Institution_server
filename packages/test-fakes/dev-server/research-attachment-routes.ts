// Research attachments on the dev fake server (SRV-PRILOZI-ISTR): data sets,
// questionnaires and code of an own work, their description, the derived
// reference and the package of the submission. The real rules are in
// server/domain/research-attachments and server/http/research-attachments; the
// fake keeps one small in-memory list per state and does not look into bytes;
// the file type from the name, the reference and the manifest digest are the real ones.
import { createHash } from "node:crypto";

import {
  mediaTypeOfFileName,
  researchAttachmentCitation,
  researchAttachmentManifestSha256,
  type ResearchAttachmentMediaType,
} from "../../../server/domain/index.ts";

import type { Handlers } from "./server.ts";
import { readerOf, type State, type Work } from "./state.ts";

type Description = {
  title: string;
  authors: string[];
  year: number | null;
  versionLabel: string | null;
  description: string | null;
  license: string | null;
  includeInSubmission: boolean;
};
type Kind = "dataset" | "questionnaire" | "code";
type Row = {
  id: string;
  documentId: string;
  kind: Kind;
  fileName: string;
  mediaType: ResearchAttachmentMediaType;
  bytes: Buffer;
  sha256: string;
  createdAt: string;
  version: number;
  describedAt: string;
  description: Description;
};

const MAX_BYTES = 10 * 1024 * 1024;

// Keyed by the works array: a reset of the fake replaces it, and the rows go too.
const ROWS = new WeakMap<object, Row[]>();
const rowsOf = (state: State): Row[] => {
  const rows = ROWS.get(state.works) ?? [];
  ROWS.set(state.works, rows);
  return rows;
};

const idOf = (n: number): string => `00000000-0000-4000-8000-b${String(n).padStart(11, "0")}`;
const sha = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

// The same reference and manifest as the real service (server/domain/research-attachments).
const citation = (row: Row) => researchAttachmentCitation({ kind: row.kind, ...row.description });

const shape = (row: Row) => ({
  attachmentId: row.id,
  kind: row.kind,
  fileName: row.fileName,
  mediaType: row.mediaType as never,
  byteSize: row.bytes.length,
  sha256: row.sha256,
  createdAt: row.createdAt,
  version: row.version,
  describedAt: row.describedAt,
  description: row.description,
  citation: citation(row),
});

/** The attachments that go with a submission of a work, as its elements (TEH-54). */
export const submittedAttachmentsOf = (state: State, documentId: string) =>
  rowsOf(state)
    .filter((r) => r.documentId === documentId && r.description.includeInSubmission)
    .map(({ kind, fileName, version, sha256 }) => ({ kind, name: fileName, version, sha256 }));

function listOf(state: State, work: Work) {
  const rows = rowsOf(state).filter((r) => r.documentId === work.documentId);
  const submitted = work.state === "submitted" && work.submittedAt !== null;
  const packaged = rows.filter((r) => r.description.includeInSubmission);
  return {
    attachments: rows.map(shape),
    submission: submitted
      ? {
          state: "confirmed" as const,
          submittedAt: work.submittedAt as string,
          manifestSha256: researchAttachmentManifestSha256(
            work.submittedAt as string,
            packaged.map((row) => ({
              attachmentId: row.id,
              kind: row.kind,
              fileName: row.fileName,
              mediaType: row.mediaType,
              byteSize: row.bytes.length,
              sha256: row.sha256,
              version: row.version,
              title: row.description.title,
              authors: row.description.authors,
              year: row.description.year,
              versionLabel: row.description.versionLabel,
              license: row.description.license,
            })),
          ),
          attachments: packaged.map((row) => {
            const rest: Partial<ReturnType<typeof shape>> = { ...shape(row) };
            delete rest.createdAt;
            delete rest.describedAt;
            return rest;
          }),
        }
      : {
          state: "none" as const,
          submittedAt: null,
          manifestSha256: null,
          attachments: [],
        },
  };
}

/** The files handed in with a work, as the package for the repository lists them. */
export const handedInOf = (state: State, documentId: string) =>
  rowsOf(state)
    .filter((row) => row.documentId === documentId && row.description.includeInSubmission)
    .map((row) => ({
      attachmentId: row.id,
      kind: row.kind,
      fileName: row.fileName,
      mediaType: row.mediaType as never,
      byteSize: row.bytes.length,
      sha256: row.sha256,
      title: row.description.title,
      authors: row.description.authors,
      license: row.description.license,
    }));

function descriptionOf(body: Description): Description {
  return {
    title: body.title,
    authors: body.authors,
    year: body.year,
    versionLabel: body.versionLabel,
    description: body.description,
    license: body.license,
    includeInSubmission: body.includeInSubmission,
  };
}

const isSubmitted = (work: Work): boolean => work.state === "submitted";

export const RESEARCH_ATTACHMENT_HANDLERS: Handlers = {
  "student.research-attachments.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    if (isSubmitted(work)) return { error: "already_submitted" };
    const mediaType = mediaTypeOfFileName(body.fileName);
    const bytes = Buffer.from(body.contentBase64, "base64");
    if (mediaType === undefined || bytes.length === 0 || bytes.length > MAX_BYTES)
      return { error: "invalid_input" };
    const digest = sha(bytes);
    const rows = rowsOf(state);
    const old = rows.find((r) => r.documentId === work.documentId && r.sha256 === digest);
    const at = now.toISOString();
    const row: Row = old ?? {
      id: idOf(rows.length + 1),
      documentId: work.documentId,
      kind: body.kind,
      fileName: body.fileName,
      mediaType,
      bytes,
      sha256: digest,
      createdAt: at,
      version: 1,
      describedAt: at,
      description: descriptionOf(body),
    };
    if (old === undefined) rows.push(row);
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { attachment: shape(row) as never, created: old === undefined },
    };
  },
  "student.research-attachments.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) => w.assignmentId === params.assignmentId.toLowerCase() && w.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: listOf(state, work) as never,
    };
  },
  "student.research-attachment.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const row = rowsOf(state).find((r) => r.id === params.attachmentId.toLowerCase());
    const work = state.works.find((w) => w.documentId === row?.documentId);
    if (row === undefined || work === undefined || work.studentId !== account.id)
      return { error: "not_found" };
    if (isSubmitted(work)) return { error: "already_submitted" };
    if (body.expectedVersion !== row.version) return { error: "conflict" };
    row.version += 1;
    row.describedAt = now.toISOString();
    row.description = descriptionOf(body);
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { attachment: shape(row) as never },
    };
  },
  "work.research-attachment.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const row = rowsOf(state).find((r) => r.id === params.attachmentId.toLowerCase());
    const work = state.works.find((w) => w.documentId === row?.documentId);
    if (row === undefined || readerOf(state, work, account) === null) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { attachment: shape(row) as never, contentBase64: row.bytes.toString("base64") },
    };
  },
  "teacher.research-attachments.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (w) =>
        w.assignmentId === params.assignmentId.toLowerCase() &&
        w.studentId === params.studentId.toLowerCase(),
    );
    if (work === undefined || readerOf(state, work, account) !== "teacher")
      return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: listOf(state, work) as never,
    };
  },
};
