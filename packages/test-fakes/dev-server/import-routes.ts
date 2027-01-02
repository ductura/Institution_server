// A DOCX import into a work on the dev fake server (work.imports.post and
// work.imports.confirm.post, SRV-1803; M8.2, M8.2b, D-282). The file is read by
// the real reader of server/import, so the preview is the one the server
// gives; only the student owner imports, only while the assignment allows it
// and the work is not submitted. The confirmation follows the order of the
// contract and gives one event per import. The real record, its locks and the
// time are the RPCs of 20261202100000; this fake keeps imports in memory.
import { randomUUID } from "node:crypto";

import {
  IMPORT_PENDING_LIFETIME_MS,
  IMPORT_READ_LIMITS,
  MAX_IMPORT_RAW_BYTES,
} from "../../../server/contracts/index.ts";
import {
  inspectStudio,
  importFormatOf,
  prepareDocxImport,
  prepareDocxImportV4,
  prepareOdtImportV5,
} from "../../../server/import/index.ts";

import type { Operations } from "../../contracts/index.ts";

import type { Context, Handlers, Reply } from "./server.ts";
import { requestKeyOf } from "./request-key.ts";
import { readerOf, type State, type Work } from "./state.ts";

/** The reader builds only text blocks; the contract names that narrower shape. */
type PreviewContent = Operations["work.imports.post"]["success"]["body"]["content"];
type ListsBody = Operations["work.imports.preview-lists.post"]["success"]["body"];

type Prepared = {
  readonly documentId: string;
  readonly importKind: "file-upload" | "cloud-version";
  readonly manifestSha256: string;
  readonly preparedAt: number;
  readonly baseRevision: number;
  readonly rawByteLength: number;
  readonly fileName: string | null;
  confirmedAt: number | null;
  eventId: string | null;
};

/**
 * The ids of the n-th import of a fake state (from 1): a fixed import id and
 * fixed node ids, so a scenario can name the import and its manifest hash.
 */
export function fakeImportIds(n: number): { importId: string; uuid: () => string } {
  const hex = n.toString(16).padStart(12, "0");
  let node = 0;
  return {
    importId: `0000017e-0000-4000-8000-${hex}`,
    uuid: () => {
      node += 1;
      return `${n.toString(16).padStart(8, "0")}-0000-4000-9000-${node.toString(16).padStart(12, "0")}`;
    },
  };
}

/** The imports of each fake state, by import id. */
const IMPORTS = new WeakMap<State, Map<string, Prepared>>();

function importsOf(state: State): Map<string, Prepared> {
  let all = IMPORTS.get(state);
  if (all === undefined) IMPORTS.set(state, (all = new Map()));
  return all;
}

/** "Dopušten uvoz" on the current version and the work not submitted. */
function takesImport(state: State, work: Work): boolean {
  const assignment = state.assignments.find((a) => a.id === work.assignmentId);
  return assignment?.content.importAllowed === true && work.state !== "submitted";
}

/**
 * Records a prepared import made by another route (a cloud version), so
 * work.imports.confirm.post and work.imports.get see it like any other, with
 * its importKind cloud-version as the real data port keeps it.
 */
export function registerFakeImport(
  state: State,
  importId: string,
  prepared: {
    readonly documentId: string;
    readonly manifestSha256: string;
    readonly preparedAt: number;
    readonly baseRevision: number;
    readonly rawByteLength: number;
  },
): void {
  importsOf(state).set(importId, {
    ...prepared,
    importKind: "cloud-version",
    fileName: null,
    confirmedAt: null,
    eventId: null,
  });
}

/** ARH-S9b: what the first request under a request key stored, for its repeat. */
export function fakeImportOf(
  state: State,
  importId: string,
): { readonly preparedAt: number; readonly baseRevision: number } | undefined {
  return importsOf(state).get(importId);
}

/** How many imports a fake state holds (the next one is this plus one). */
export function fakeImportCount(state: State): number {
  return importsOf(state).size;
}

/** "Dopušten uvoz" on the current version and the work not submitted. */
export function fakeTakesImport(state: State, work: Work): boolean {
  return takesImport(state, work);
}

type StudioDetail = Operations["work.imports.studio.get"]["success"]["body"];
type StudioReceipt = Operations["work.imports.studio.post"]["success"]["body"];
const studioWorks = new WeakMap<
  Work,
  { receipts: Map<string, StudioReceipt>; blocks: Map<string, StudioDetail> }
>();

type ReviewReply = Reply<"work.imports.review.post">;

/** The review of a DOCX or an ODT: document v4, or v5 with its lists (ED-POB-120-SRV). */
function previewOf(
  {
    state,
    account,
    params,
    body,
  }: Pick<Context<"work.imports.preview.post">, "state" | "account" | "params" | "body">,
  withLists: boolean,
  review = false,
  full = false,
  cited = false,
  lines = false,
  format: "docx" | "odt" = "docx",
  importNumber = importsOf(state).size + 1,
): ReviewReply {
  if (account === null) return { error: "unauthorized" };
  const work = state.works.find((w) => w.documentId === params.documentId);
  if (work === undefined || readerOf(state, work, account) !== "owner")
    return { error: "not_found" };
  if (!takesImport(state, work)) return { error: "import_not_allowed" };
  const bytes = Buffer.from(body.fileBase64, "base64");
  if (bytes.toString("base64") !== body.fileBase64) return { error: "invalid_input" };
  if (bytes.length > MAX_IMPORT_RAW_BYTES) return { error: "body_too_large" };
  const input = new Uint8Array(bytes);
  if (importFormatOf(input) !== format) return { error: "invalid_document" };
  const ids = fakeImportIds(importNumber);
  const prepared = (format === "odt" ? prepareOdtImportV5 : prepareDocxImportV4)({
    bytes: input,
    documentId: work.documentId,
    fileName: body.fileName,
    limits: IMPORT_READ_LIMITS,
    importId: ids.importId,
    uuid: ids.uuid,
    withLists,
    full,
    cited,
    lines,
  });
  if (!prepared.ok) {
    return { error: prepared.code === "MANIFEST_INVALID" ? "invalid_input" : "invalid_document" };
  }
  const { preview } = prepared;
  return {
    status: 200,
    body: {
      importId: preview.importId,
      manifestSha256: preview.manifestSha256,
      source: "import",
      evidenceKind: "imported",
      fileFormat: format as "docx",
      content: preview.content as ListsBody["content"],
      traces: [...preview.traces],
      omitted: [...preview.omitted],
      ...(review ? { formattingOmitted: [...preview.formattingOmitted] } : {}),
      ...(withLists
        ? {
            comments: [...preview.comments.comments],
            commentsUnread: [...preview.comments.unread],
          }
        : {}),
      rawByteLength: preview.rawByteLength,
      fileName: preview.fileName,
    },
  };
}

export const IMPORT_HANDLERS: Handlers = {
  "work.imports.studio.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (!work || readerOf(state, work, account) !== "owner") return { error: "not_found" };
    if (!takesImport(state, work)) return { error: "import_not_allowed" };
    const bytes = Buffer.from(body.fileBase64, "base64");
    if (bytes.toString("base64") !== body.fileBase64) return { error: "invalid_input" };
    if (bytes.length > MAX_IMPORT_RAW_BYTES) return { error: "body_too_large" };
    // The fake returns receipt IDs only. It never signs the image projection.
    const parsed = inspectStudio(bytes, body.packageHash, (png) => png);
    if (!parsed) return { error: "invalid_document" };
    const store = studioWorks.get(work) ?? {
      receipts: new Map<string, StudioReceipt>(),
      blocks: new Map<string, StudioDetail>(),
    };
    const repeat = store.receipts.get(parsed.packageHash);
    if (repeat) return { status: 200, body: { ...repeat, repeated: true } };
    const receipt: StudioReceipt = {
      importId: randomUUID(),
      packageHash: parsed.packageHash,
      acceptedIds: [],
      skippedIds: [],
      repeated: false,
    };
    for (const block of parsed.blocks) {
      if (store.blocks.has(block.blockId)) {
        receipt.skippedIds.push(block.blockId);
        continue;
      }
      receipt.acceptedIds.push(block.blockId);
      store.blocks.set(block.blockId, {
        blockId: block.blockId,
        kind: block.kind,
        hash: block.hash,
        history: block.history,
        exportedAt: parsed.exportedAt,
        importedAt: now.toISOString(),
        importId: receipt.importId,
        packageHash: receipt.packageHash,
      });
    }
    store.receipts.set(parsed.packageHash, receipt);
    studioWorks.set(work, store);
    return { status: 200, body: receipt };
  },
  "work.imports.studio.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (!work || readerOf(state, work, account) !== "owner") return { error: "not_found" };
    const detail = studioWorks.get(work)?.blocks.get(params.blockId);
    if (!detail) return { error: "not_found" };
    return { status: 200, body: detail };
  },
  // The student owner and a teacher of the assignment read the metadata only.
  "work.imports.get": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    const listed = [...importsOf(state).entries()]
      .filter(([, prepared]) => prepared.documentId === work.documentId)
      .reverse()
      .map(([importId, prepared]) => {
        const confirmed = prepared.eventId !== null && prepared.confirmedAt !== null;
        const expired = now.getTime() - prepared.preparedAt >= IMPORT_PENDING_LIFETIME_MS;
        return {
          importId,
          importKind: prepared.importKind,
          fileFormat: "docx" as const,
          rawByteLength: prepared.rawByteLength,
          fileName: prepared.fileName,
          baseRevision: prepared.baseRevision,
          preparedAt: new Date(prepared.preparedAt).toISOString(),
          state: confirmed
            ? ("confirmed" as const)
            : expired
              ? ("expired" as const)
              : ("pending" as const),
          confirmedAt: confirmed ? new Date(prepared.confirmedAt!).toISOString() : null,
          eventId: confirmed ? prepared.eventId : null,
        };
      });
    return { status: 200, body: { imports: listed } };
  },
  "work.imports.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    if (!takesImport(state, work)) return { error: "import_not_allowed" };
    const bytes = Buffer.from(body.fileBase64, "base64");
    if (bytes.toString("base64") !== body.fileBase64) return { error: "invalid_input" };
    if (bytes.length > MAX_IMPORT_RAW_BYTES) return { error: "body_too_large" };
    const content = [work.documentId, body.fileBase64, body.fileName];
    const key = requestKeyOf(state, account.id, "work.imports.post", body.requestKey, content);
    if (key.use === "other") return { error: "invalid_input" };
    // A repeat answers with the import already stored: its ids, revision and time.
    const stored = key.outcomeId === null ? undefined : importsOf(state).get(key.outcomeId);
    const n =
      stored === undefined
        ? importsOf(state).size + 1
        : Number.parseInt(key.outcomeId!.slice(-12), 16);
    const ids = fakeImportIds(n);
    const prepared = prepareDocxImport({
      bytes: new Uint8Array(bytes),
      documentId: work.documentId,
      fileName: body.fileName,
      limits: IMPORT_READ_LIMITS,
      importId: ids.importId,
      uuid: ids.uuid,
      withComments: true,
    });
    if (!prepared.ok) {
      return { error: prepared.code === "MANIFEST_INVALID" ? "invalid_input" : "invalid_document" };
    }
    const { preview } = prepared;
    const row: Prepared = stored ?? {
      documentId: work.documentId,
      importKind: "file-upload",
      manifestSha256: preview.manifestSha256,
      preparedAt: now.getTime(),
      baseRevision: work.revision,
      rawByteLength: preview.rawByteLength,
      fileName: preview.fileName,
      confirmedAt: null,
      eventId: null,
    };
    importsOf(state).set(preview.importId, row);
    key.remember(preview.importId);
    return {
      status: 201,
      body: {
        importId: preview.importId,
        manifestSha256: preview.manifestSha256,
        source: "import",
        evidenceKind: "imported",
        fileFormat: "docx",
        content: preview.content as PreviewContent,
        traces: [...preview.traces],
        comments: [...preview.comments.comments],
        commentsUnread: [...preview.comments.unread],
        rawByteLength: preview.rawByteLength,
        fileName: preview.fileName,
        baseRevision: row.baseRevision,
        expiresAt: new Date(row.preparedAt + IMPORT_PENDING_LIFETIME_MS).toISOString(),
      },
    };
  },
  // UVOZ-DOCX-FUSNOTE-SRV: the DOCX as document v4 for review, nothing kept.
  "work.imports.preview.post": (context) =>
    previewOf(context, false) as Reply<"work.imports.preview.post">,
  // UVOZ-SLIKA-SRV: the dev server keeps no attachments, so here the pictures stay counted as left out.
  "work.imports.preview-images.post": (context) =>
    previewOf(context, false) as Reply<"work.imports.preview-images.post">,
  // ED-POB-120-SRV: the same as document v5 with the lists of the DOCX.
  "work.imports.preview-lists.post": (context) =>
    previewOf(context, true) as Reply<"work.imports.preview-lists.post">,

  "work.imports.review.post": (context) => previewOf(context, true, true),
  "work.imports.review-full.post": (context) =>
    previewOf(context, true, true, true) as Reply<"work.imports.review-full.post">,
  "work.imports.preview-full.post": (context) =>
    previewOf(context, true, true, true) as Reply<"work.imports.preview-full.post">,
  // ED-POB-34-SRV: the same with the citations and their sources.
  "work.imports.review-cited.post": (context) =>
    previewOf(context, true, true, true, true) as Reply<"work.imports.review-cited.post">,
  "work.imports.preview-cited.post": (context) =>
    previewOf(context, true, true, true, true) as Reply<"work.imports.preview-cited.post">,
  // ED-POB-101-SRV, ED-POB-121-SRV: the same with line breaks, tab stops and horizontal rules.
  "work.imports.review-file.post": (context) =>
    previewOf(context, true, true, true, true, true) as Reply<"work.imports.review-file.post">,
  "work.imports.preview-file.post": (context) =>
    previewOf(context, true, true, true, true, true) as Reply<"work.imports.preview-file.post">,
  // ED-POB-114-SRV: the same for an ODT.
  "work.imports.review-odt.post": (context) =>
    previewOf(
      context,
      true,
      true,
      true,
      true,
      true,
      "odt",
    ) as Reply<"work.imports.review-odt.post">,
  // ED-POB-62-SRV: what preview-file reads, prepared for the confirmation as by work.imports.post.
  "work.imports.file.post": (context) => {
    const { state, account, params, body, now } = context;
    const key = requestKeyOf(state, account?.id ?? "", "work.imports.file.post", body.requestKey, [
      params.documentId,
      body.fileBase64,
      body.fileName,
      body.citations !== false,
    ]);
    const kept = key.outcomeId === null ? undefined : importsOf(state).get(key.outcomeId);
    const number = kept === undefined ? undefined : Number.parseInt(key.outcomeId!.slice(-12), 16);
    const read = previewOf(
      context,
      true,
      true,
      true,
      body.citations !== false,
      true,
      "docx",
      number,
    );
    if ("error" in read) return read;
    if (key.use === "other") return { error: "invalid_input" };
    const { importId, manifestSha256, rawByteLength, fileName } = read.body;
    const row: Prepared = kept ?? {
      documentId: params.documentId,
      importKind: "file-upload",
      manifestSha256,
      preparedAt: now.getTime(),
      baseRevision: state.works.find((w) => w.documentId === params.documentId)!.revision,
      rawByteLength,
      fileName,
      confirmedAt: null,
      eventId: null,
    };
    importsOf(state).set(importId, row);
    key.remember(importId);
    return {
      status: 201,
      body: {
        ...read.body,
        baseRevision: row.baseRevision,
        expiresAt: new Date(row.preparedAt + IMPORT_PENDING_LIFETIME_MS).toISOString(),
      },
    } as Reply<"work.imports.file.post">;
  },
  "work.imports.confirm.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (body.importId !== params.importId) return { error: "invalid_input" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const prepared = importsOf(state).get(params.importId);
    if (
      work === undefined ||
      readerOf(state, work, account) !== "owner" ||
      prepared === undefined ||
      prepared.documentId !== work.documentId
    )
      return { error: "import_not_found" };
    const same = prepared.manifestSha256 === body.manifestSha256;
    if (prepared.eventId !== null) {
      if (!same) return { error: "import_manifest_mismatch" };
      return { status: 200, body: { importId: params.importId, eventId: prepared.eventId } };
    }
    if (!same) return { error: "import_manifest_mismatch" };
    const age = now.getTime() - prepared.preparedAt;
    if (age < 0 || age >= IMPORT_PENDING_LIFETIME_MS) return { error: "import_expired" };
    if (!takesImport(state, work)) return { error: "import_not_allowed" };
    if (work.revision !== prepared.baseRevision) return { error: "import_revision_changed" };
    prepared.eventId = randomUUID();
    prepared.confirmedAt = now.getTime();
    return { status: 200, body: { importId: params.importId, eventId: prepared.eventId } };
  },
};
