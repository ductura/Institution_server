// PROC-KT-SRV kontrolne-tocke-uvoz-verzije (contract docs/contracts/milestone-versions-v1.md):
//   POST /api/v1/works/{documentId}/milestones/{milestoneId}/versions          (upload, preview)
//   POST .../milestones/{milestoneId}/versions/{versionId}/confirm             (confirm)
//   POST .../milestones/{milestoneId}/versions/{versionId}/share               (send for review)
//   GET  /api/v1/works/{documentId}/milestone-versions                         (list)
//   GET  /api/v1/works/{documentId}/milestone-versions/compare?from=&to=       (compare two)
//   GET  /api/v1/works/{documentId}/milestone-versions/{versionId}/file-facts  (PROC-META-SRV)
// The HTTP edge only, as the import routes beside it: a live session cookie (401), the work id
// decoded once by workIdFromPath (one that is not a work id is the same 404 as another's work,
// C-23), the media type, the bounded body and its exact shape. For an upload the import gate
// is asked first, so another's work costs no read of the file; then the existing readers
// (server/import, by content, never by name) read the DOCX or ODT into document v2 and
// server/database/milestone-versions keeps it. No file name is received, read or kept. Every
// version is an import (C-45). The comparison is the block difference of SRV-9E over the two
// stored contents, never a replay. A throw is 503 and reported; no byte of the file reaches a
// log or an error. Every answer is checked against its contract before it leaves.
// PROC-META-SRV (Ustav v1.13 C-14 t. 1, C-45, N-1; docs/contracts/import-file-facts-v1.md):
// after a version is prepared, and only when the database says the institution's switch is
// on, the technical facts the file states about itself are read (server/import/file-facts)
// and kept beside it; never a person's name, an e-mail, the file name or an rsid value. A
// failure to keep them never fails the upload. They are read back by their own route.
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  IMPORT_CONFIRM_ERRORS,
  IMPORT_PENDING_LIFETIME_MS,
  IMPORT_READ_LIMITS,
  isWorkId,
  MAX_IMPORT_RAW_BYTES,
  ROUTES,
  UUID_V4_PATTERN,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createImports,
  createMilestoneFileFacts,
  createMilestoneVersions,
  type Imports,
  type MilestoneFileFacts,
  type MilestoneVersionRefusal,
  type MilestoneVersions,
  type WithActor,
} from "../../database/index.ts";
import { blocksOf, diffBlocks, MAX_COMPARE_BLOCKS } from "../../evidence/index.ts";
import {
  importFormatOf,
  isTooLarge,
  readDocx,
  readFileFacts,
  readOdt,
  requestIds,
  seededUuid,
} from "../../import/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const find = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const POST = find("work.milestone-versions.post");
const CONFIRM = find("work.milestone-versions.confirm.post");
const SHARE = find("work.milestone-versions.share.post");
const LIST = find("work.milestone-versions.get");
const COMPARE = find("work.milestone-versions.compare.get");
const FILE_FACTS = find("work.milestone-versions.file-facts.get");
const answerOf = (route: ReturnType<typeof find>) => {
  const body = route.responses[0]?.body;
  if (body === undefined) throw new Error(`no answer for ${route.id}`);
  return body;
};
const BODY_TIMEOUT_MS = 15_000;
const UUID_V4 = new RegExp(UUID_V4_PATTERN, "u");
/** A milestone id as the contract takes it (WorkMilestoneId): any case, kept lower case. */
const MILESTONE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

type Params = Parameters<Route["handle"]>[2];
type Request = Parameters<Route["handle"]>[0];

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** A whole UTC minute (D-24). */
const minuteOf = (instant: string) =>
  new Date(Math.floor(Date.parse(instant) / 60_000) * 60_000).toISOString();

function refusalOf(
  response: ServerResponse,
  refusal: { readonly status: string },
  notFound: string,
): void {
  if (refusal.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (refusal.status === "not_found") return sendProblem(response, 404, notFound);
  if (refusal.status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

const isRefusal = (value: { status: string }): value is MilestoneVersionRefusal =>
  value.status === "unauthenticated" ||
  value.status === "not_found" ||
  value.status === "invalid" ||
  value.status === "unavailable";

/** Sends the answer only when it matches the contract; else 503, reported. */
function sendChecked(
  response: ServerResponse,
  route: ReturnType<typeof find>,
  status: number,
  body: unknown,
): void {
  if (!Value.Check(answerOf(route), body)) {
    reportServerError(
      "route",
      new Error("answer outside the contract"),
      requestIdOf(response),
      route.id,
    );
    return sendProblem(response, 503, "unavailable");
  }
  sendJson(response, status, body);
}

const isJson = (types: string[] | undefined) =>
  types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json";

/** The JSON body exactly as the route's contract says, or a refusal already sent. */
async function bodyOf(
  request: IncomingMessage,
  response: ServerResponse,
  route: ReturnType<typeof find>,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  if (!isJson(request.headersDistinct["content-type"])) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, route.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(route.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, value: json.value };
}

type Target = { token: string; documentId: string; milestoneId: string; versionId: string };

/** Cookie (401), work, milestone and (when asked) version ids (404 `notFound`). */
function targetOf(
  request: Request,
  response: ServerResponse,
  params: Params,
  notFound: string,
  withVersion: boolean,
): Target | void {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) return refuse(response, 401, "unauthorized");
  const documentId = workIdFromPath(params?.documentId ?? "");
  const milestoneId = params?.milestoneId ?? "";
  const versionId = params?.versionId ?? "";
  if (
    documentId === null ||
    !isWorkId(documentId) ||
    !MILESTONE_ID.test(milestoneId) ||
    (withVersion && !UUID_V4.test(versionId))
  ) {
    return refuse(response, 404, notFound);
  }
  return { token, documentId, milestoneId: milestoneId.toLowerCase(), versionId };
}

export type ReadVersion =
  | { ok: true; format: "docx" | "odt"; content: unknown; canonical: string }
  | { ok: false; tooLarge: boolean };

/** The existing readers, chosen by content: a DOCX or an ODT into document v2 (also the cloud import's). */
export function readVersion(bytes: Uint8Array, uuid?: () => string): ReadVersion {
  const format = importFormatOf(bytes);
  if (format !== "docx" && format !== "odt") return { ok: false, tooLarge: false };
  const read =
    format === "docx"
      ? readDocx(bytes, IMPORT_READ_LIMITS, uuid)
      : readOdt(bytes, IMPORT_READ_LIMITS, uuid);
  if (!read.ok) return { ok: false, tooLarge: isTooLarge(read.code) };
  return { ok: true, format, content: read.content, canonical: read.contentCanonical };
}

/**
 * Keeps the facts the file states, only while the institution's switch is on (the database
 * decides, C-12/C-13: no fact is read otherwise). Never throws and never fails the upload.
 * ARH-S9b: a repeated request finds the facts already kept; that conflict is no failure.
 */
async function keepFileFacts(
  fileFacts: MilestoneFileFacts,
  token: string,
  documentId: string,
  versionId: string,
  bytes: Uint8Array,
  format: "docx" | "odt",
  requestId: string,
  replayed: boolean,
): Promise<void> {
  try {
    const enabled = await fileFacts.enabled(token, documentId);
    if (enabled.status !== "enabled" || !enabled.enabled) return;
    const facts = readFileFacts(bytes, format, IMPORT_READ_LIMITS);
    const kept = await fileFacts.record(token, documentId, versionId, facts);
    if (replayed && kept.status === "conflict") return;
    if (kept.status !== "recorded" && kept.status !== "off") {
      reportServerError("route", new Error("file facts not kept"), requestId, POST.id);
    }
  } catch (error) {
    reportServerError("route", error, requestId, POST.id);
  }
}

export function createMilestoneVersionPostRoute(
  versions: MilestoneVersions,
  imports: Pick<Imports, "gate">,
  fileFacts?: MilestoneFileFacts,
): Route {
  return {
    contract: POST,
    async handle(request, response, params) {
      const target = targetOf(request, response, params, "not_found", false);
      if (!target) return;
      const body = await bodyOf(request, response, POST);
      if (!body.ok) return;
      const { fileBase64, requestKey } = body.value as { fileBase64: string; requestKey?: string };
      const bytes = Buffer.from(fileBase64, "base64");
      // Standard Base64 only: the bytes must give back exactly the text sent.
      if (bytes.toString("base64") !== fileBase64)
        return sendProblem(response, 422, "invalid_input");
      if (bytes.length > MAX_IMPORT_RAW_BYTES) return sendProblem(response, 413, "body_too_large");
      const { token, documentId, milestoneId } = target;
      // ARH-S9b: under a request key the version and its nodes get ids read from the key, so the
      // file read again gives the content the first request stored.
      const ids =
        requestKey === undefined
          ? undefined
          : requestIds([POST.id, documentId, milestoneId], requestKey.toLowerCase());
      try {
        // Only the student owner passes the gate's scope (ZD403 otherwise), so another's work
        // costs no read of the file. Whether the assignment allows an import into the editor
        // (D-282) does not decide an upload of a version.
        const gate = await imports.gate(token, documentId);
        if (gate.status !== "allowed" && gate.status !== "not_allowed") {
          return refusalOf(response, gate, "not_found");
        }
        const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const read = readVersion(view, ids && seededUuid(ids.idSeed));
        if (!read.ok) {
          return read.tooLarge
            ? sendProblem(response, 413, "body_too_large")
            : sendProblem(response, 422, "invalid_document");
        }
        const versionId = ids?.id ?? randomUUID();
        const contentSha256 = sha256Hex(read.canonical);
        const stored = await versions.prepare(token, {
          documentId,
          milestoneId,
          versionId,
          fileFormat: read.format,
          rawByteLength: bytes.length,
          content: read.canonical,
          contentSha256,
          once: ids !== undefined,
        });
        if (stored.status === "not_allowed") {
          return sendProblem(response, 403, "import_not_allowed");
        }
        if (isRefusal(stored)) return refusalOf(response, stored, "not_found");
        if (fileFacts !== undefined) {
          await keepFileFacts(
            fileFacts,
            token,
            documentId,
            versionId,
            view,
            read.format,
            requestIdOf(response),
            stored.replayed === true,
          );
        }
        return sendChecked(response, POST, 201, {
          versionId,
          milestoneId,
          contentSha256,
          source: "import",
          evidenceKind: "imported",
          fileFormat: read.format,
          content: read.content,
          rawByteLength: bytes.length,
          expiresAt: new Date(
            Date.parse(stored.preparedAt) + IMPORT_PENDING_LIFETIME_MS,
          ).toISOString(),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), POST.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createMilestoneVersionConfirmRoute(versions: MilestoneVersions): Route {
  return {
    contract: CONFIRM,
    async handle(request, response, params) {
      const target = targetOf(request, response, params, "import_not_found", true);
      if (!target) return;
      const body = await bodyOf(request, response, CONFIRM);
      if (!body.ok) return;
      const { contentSha256 } = body.value as { contentSha256: string };
      const { token, documentId, milestoneId, versionId } = target;
      try {
        const answer = await versions.confirm(
          token,
          documentId,
          milestoneId,
          versionId,
          contentSha256,
        );
        if (answer.status === "confirmed" || answer.status === "already-confirmed") {
          return sendChecked(response, CONFIRM, 200, {
            versionId,
            confirmedMinute: minuteOf(answer.confirmedAt),
          });
        }
        if (answer.status === "rejected") {
          const spec = IMPORT_CONFIRM_ERRORS.find((entry) => entry.reason === answer.code);
          if (spec === undefined) return sendProblem(response, 503, "unavailable");
          return sendProblem(response, spec.status, spec.code);
        }
        return refusalOf(response, answer, "import_not_found");
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONFIRM.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createMilestoneVersionShareRoute(versions: MilestoneVersions): Route {
  return {
    contract: SHARE,
    async handle(request, response, params) {
      const target = targetOf(request, response, params, "not_found", true);
      if (!target) return;
      const body = await bodyOf(request, response, SHARE);
      if (!body.ok) return;
      const { token, documentId, milestoneId, versionId } = target;
      try {
        const answer = await versions.share(token, documentId, milestoneId, versionId);
        if (answer.status === "shared" || answer.status === "already-shared") {
          return sendChecked(response, SHARE, 200, {
            versionId,
            sharedMinute: minuteOf(answer.sharedAt),
          });
        }
        return refusalOf(response, answer, "not_found");
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), SHARE.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createMilestoneVersionListRoute(versions: MilestoneVersions): Route {
  return {
    contract: LIST,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) return refuse(response, 404, "not_found");
      try {
        const answer = await versions.list(token, documentId);
        if (answer.status !== "listed") return refusalOf(response, answer, "not_found");
        return sendChecked(response, LIST, 200, {
          versions: answer.versions.map((version) => ({
            versionId: version.versionId,
            milestoneId: version.milestoneId,
            source: "import",
            evidenceKind: "imported",
            fileFormat: version.fileFormat,
            rawByteLength: version.rawByteLength,
            confirmedMinute: minuteOf(version.confirmedAt),
            sharedMinute: version.sharedAt === null ? null : minuteOf(version.sharedAt),
          })),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), LIST.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createMilestoneVersionCompareRoute(versions: MilestoneVersions): Route {
  return {
    contract: COMPARE,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return sendProblem(response, 404, "not_found");
      }
      const target = request.url ?? "";
      const queryStart = target.indexOf("?");
      const query = new URLSearchParams(queryStart === -1 ? "" : target.slice(queryStart + 1));
      const from = query.get("from");
      const to = query.get("to");
      if (
        query.size !== 2 ||
        from === null ||
        to === null ||
        !UUID_V4.test(from) ||
        !UUID_V4.test(to) ||
        from === to
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const answer = await versions.pair(token, documentId, from, to);
        if (answer.status !== "read") return refusalOf(response, answer, "not_found");
        const before = answer.contents.get(from);
        const after = answer.contents.get(to);
        // A version the caller may not see is not returned: the same 404 as a missing one.
        if (before === undefined || after === undefined) {
          return sendProblem(response, 404, "not_found");
        }
        const a = blocksOf(before);
        const b = blocksOf(after);
        if (
          a === null ||
          b === null ||
          a.length > MAX_COMPARE_BLOCKS ||
          b.length > MAX_COMPARE_BLOCKS
        ) {
          return sendProblem(response, 503, "unavailable");
        }
        return sendChecked(response, COMPARE, 200, { from, to, blocks: diffBlocks(a, b) });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), COMPARE.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createMilestoneVersionFileFactsRoute(fileFacts: MilestoneFileFacts): Route {
  return {
    contract: FILE_FACTS,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      const versionId = params?.versionId ?? "";
      if (documentId === null || !isWorkId(documentId) || !UUID_V4.test(versionId)) {
        return refuse(response, 404, "not_found");
      }
      try {
        const answer = await fileFacts.read(token, documentId, versionId);
        if (answer.status !== "read") return refusalOf(response, answer, "not_found");
        // Not visible, no facts kept or the switch off: the same 404 as another's work.
        if (answer.facts === null) return sendProblem(response, 404, "not_found");
        return sendChecked(response, FILE_FACTS, 200, {
          versionId,
          source: "import",
          statedBy: "file",
          facts: answer.facts,
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), FILE_FACTS.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The six routes over main's application withActor. */
export function createMilestoneVersionRoutesFor(main: { withActor: WithActor }): Route[] {
  const versions = createMilestoneVersions(main.withActor);
  const imports = createImports(main.withActor);
  const fileFacts = createMilestoneFileFacts(main.withActor);
  return [
    createMilestoneVersionPostRoute(versions, imports, fileFacts),
    createMilestoneVersionConfirmRoute(versions),
    createMilestoneVersionShareRoute(versions),
    createMilestoneVersionListRoute(versions),
    createMilestoneVersionCompareRoute(versions),
    createMilestoneVersionFileFactsRoute(fileFacts),
  ];
}
