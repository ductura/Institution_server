import { randomUUID } from "node:crypto";

import { Value } from "@sinclair/typebox/value";

import { BIBLIOGRAPHY_TEXT_MAX, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  BIBLIOGRAPHY_FILE_NAMES,
  createWorkSources,
  exportBibliography,
  isBibliographyFormat,
  planBibliographyImport,
  type BibliographyFormat,
  type WithActor,
  type WorkSource,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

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

const UPLOAD = ROUTES.find((route) => route.id === "student.work-sources.import.post")!;
const DOWNLOAD = ROUTES.find((route) => route.id === "student.work-sources.export.get")!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
/**
 * An absolute deadline for the body. The largest file a work can export (BIBLIOGRAPHY_TEXT_MAX
 * units, the route's maxBodyBytes) needs about 13 Mbit/s to arrive within it.
 */
const BODY_TIMEOUT_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function assignmentOf(segment: string | undefined): string | undefined {
  const id = workIdFromPath(segment ?? "");
  return id !== null && UUID.test(id) ? id : undefined;
}

/** The one `format` of the query, or undefined for any other key, a repeated key or no key. */
function formatOf(target: string | undefined): string | undefined {
  const params = new URL(target ?? "/", "http://localhost").searchParams;
  const keys = [...params.keys()];
  return keys.length === 1 && keys[0] === "format"
    ? (params.get("format") ?? undefined)
    : undefined;
}

function unavailable(response: Parameters<typeof sendProblem>[0], route: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** The tail of the queue of each key: a call runs after the earlier ones for its key have settled. */
const queues = new Map<string, Promise<unknown>>();
async function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve();
  const mine = before.then(run, run);
  const tail = mine.catch(() => undefined);
  queues.set(key, tail);
  try {
    return await mine;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
}

/**
 * SRV-LIT-UVOZ: the literature of a work as a file of a reference manager. Both routes touch the
 * caller's own source list only: an assignment the caller cannot reach is 404, as for the list
 * itself. The file is read in memory and never stored; the sources go in through the same
 * RPC as a source typed by hand (createWorkSources.save).
 */
export function createWorkSourceBibliographyRoutesFor({
  withActor,
  exportLimit = BIBLIOGRAPHY_TEXT_MAX,
}: {
  withActor: WithActor;
  /** The longest file the export writes, in UTF-16 units; lower only in a test. */
  exportLimit?: number;
}): Route[] {
  const workSources = createWorkSources(withActor);
  return [
    {
      contract: UPLOAD,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          UPLOAD.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const assignmentId = assignmentOf(params?.assignmentId);
        if (assignmentId === undefined) return sendProblem(response, 404, "not_found");
        if (!Value.Check(UPLOAD.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { format, text } = json.value as { format: BibliographyFormat; text: string };
        let done = false;
        try {
          // One import of a work at a time per session: the list read for the duplicates and the
          // saves of the same upload are not interleaved with a second upload (a double click, a
          // second tab). Another session or another server instance is the atomic import (SRV-LIT-UVOZ-ATOM).
          const refusal = (status: 401 | 404 | 422, code: string): false => {
            sendProblem(response, status, code);
            return false;
          };
          done = await serialized(`${assignmentId}:${token}`, async () => {
            const list = await workSources.list(token, assignmentId, null);
            if (list.status === "unauthorized") return refusal(401, "unauthorized");
            if (list.status !== "read") return refusal(404, "not_found");
            const plan = planBibliographyImport({
              format,
              text,
              today: new Date().toISOString().slice(0, 10),
              existing: list.sources.map((s) => ({ id: s.id, doi: s.doi, title: s.record.title })),
              newId: randomUUID,
            });
            if (!plan.ok) return refusal(422, "invalid_input");
            const imported: WorkSource[] = [];
            const rejected = [...plan.rejected];
            for (const { index, record, entry } of plan.added) {
              const saved = await workSources.save(token, {
                assignmentId,
                record,
                doi: entry.doi,
                isbn: entry.isbn,
                undated: entry.undated,
              });
              if (saved.status === "saved") imported.push(saved.source);
              else if (saved.status === "invalid_input")
                rejected.push({ index, reason: "invalid_record" });
              else if (saved.status === "unauthorized") return refusal(401, "unauthorized");
              else return refusal(404, "not_found");
            }
            rejected.sort((a, b) => a.index - b.index);
            sendJson(response, 200, { imported, duplicates: plan.duplicates, rejected });
            return true;
          });
        } catch (error) {
          return unavailable(response, UPLOAD.id, error);
        }
        if (done) void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: DOWNLOAD,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const assignmentId = assignmentOf(params?.assignmentId);
        if (assignmentId === undefined) return sendProblem(response, 404, "not_found");
        const format = formatOf(request.url);
        if (!isBibliographyFormat(format)) return sendProblem(response, 422, "invalid_input");
        try {
          const list = await workSources.list(token, assignmentId, null);
          if (list.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (list.status !== "read") return sendProblem(response, 404, "not_found");
          // A file longer than an import takes is refused, never written (only a BibTeX file of
          // tildes can get there; the limit is derived from the widest export of every format).
          const text = exportBibliography(format, list.sources, exportLimit);
          if (text === null) return sendProblem(response, 413, "body_too_large");
          sendJson(response, 200, {
            format,
            fileName: BIBLIOGRAPHY_FILE_NAMES[format],
            count: list.sources.length,
            text,
          });
        } catch (error) {
          unavailable(response, DOWNLOAD.id, error);
        }
      },
    },
  ];
}
