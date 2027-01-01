import { randomUUID } from "node:crypto";

import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  BIBLIOGRAPHY_FILE_NAMES,
  BIBLIOGRAPHY_TEXT_LIMIT,
  bibliographyRecordWithId,
  createWorkSources,
  isBibliographyFormat,
  parseBibliographyFile,
  parseBibliographyFileEntries,
  parseBibliographyFileRecords,
  serializeBibliography,
  type BibliographyFormat,
  type BibliographyRejection,
  type WithActor,
  type WorkSourceEntryImport,
  type WorkSourceImport,
  type WorkSourceRecordImport,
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
const UPLOAD_RECORDS = ROUTES.find(
  (route) => route.id === "student.work-source-records.import.post",
)!;
const UPLOAD_ENTRIES = ROUTES.find(
  (route) => route.id === "student.work-source-entries.import.post",
)!;
const DOWNLOAD = ROUTES.find((route) => route.id === "student.work-sources.export.get")!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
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
 * SRV-LIT-UVOZ: the literature of a work as a file of a reference manager. All routes touch the
 * caller's own source list only: an assignment the caller cannot reach is 404, as for the list
 * itself. The file is read in memory and never stored; the sources go in through the same
 * RPC as a source typed by hand (createWorkSources.importSource, importRecord and importEntry). The export
 * holds every source of the list, the incomplete ones (ED-POB-26-SRV) and those of the types only
 * v5 has (ED-FAK-04-SRV) too.
 */
export function createWorkSourceBibliographyRoutesFor({
  withActor,
}: {
  withActor: WithActor;
}): Route[] {
  const workSources = createWorkSources(withActor);

  /** An upload whose file is read into candidates, each saved by one call. */
  function uploadRoute(
    contract: typeof UPLOAD,
    read: (
      format: BibliographyFormat,
      text: string,
    ) =>
      | { readonly ok: false }
      | {
          readonly ok: true;
          readonly candidates: readonly {
            readonly index: number;
            readonly save: (
              token: string,
              assignmentId: string,
            ) => Promise<WorkSourceImport | WorkSourceRecordImport | WorkSourceEntryImport>;
          }[];
          readonly rejected: readonly BibliographyRejection[];
        },
  ): Route {
    return {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const assignmentId = assignmentOf(params?.assignmentId);
        if (assignmentId === undefined) return sendProblem(response, 404, "not_found");
        if (!Value.Check(contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { format, text } = json.value as { format: BibliographyFormat; text: string };
        let done = false;
        try {
          // SRV-LIT-UVOZ-ATOM: each entry is one transaction under the lock of the work's list
          // (createWorkSources.importSource): the list is read again, a repeat or a full list is
          // answered, and only a new entry is saved. So two uploads of the same work, from any
          // session or server instance, never save one source twice and never pass the bound; an
          // upload stopped by a 503 keeps what it saved, and the same file again finds it as a
          // repeat. The queue of this process only keeps one session's uploads of a work whole,
          // one after the other (a double click, a second tab), so each answer reads in file order.
          const refusal = (status: 401 | 404 | 422, code: string): false => {
            sendProblem(response, status, code);
            return false;
          };
          done = await serialized(`${assignmentId}:${token}`, async () => {
            // The caller's own list first, as before: a work the caller cannot reach is 404 for
            // every file, also one with no entry to import.
            const list = await workSources.list(token, assignmentId, null);
            if (list.status === "unauthorized") return refusal(401, "unauthorized");
            if (list.status !== "read") return refusal(404, "not_found");
            const parsed = read(format, text);
            if (!parsed.ok) return refusal(422, "invalid_input");
            const imported: unknown[] = [];
            const duplicates: { index: number; of: string; by: "doi" | "title" }[] = [];
            const rejected = [...parsed.rejected];
            for (const { index, save } of parsed.candidates) {
              const outcome = await save(token, assignmentId);
              if (outcome.status === "saved") imported.push(outcome.source);
              else if (outcome.status === "duplicate")
                duplicates.push({ index, of: outcome.of, by: outcome.by });
              else if (outcome.status === "list_full")
                rejected.push({ index, reason: "list_full" });
              else if (outcome.status === "invalid_input")
                rejected.push({ index, reason: "invalid_record" });
              else if (outcome.status === "unauthorized") return refusal(401, "unauthorized");
              else return refusal(404, "not_found");
            }
            rejected.sort((a, b) => a.index - b.index);
            sendJson(response, 200, { imported, duplicates, rejected });
            return true;
          });
        } catch (error) {
          return unavailable(response, contract.id, error);
        }
        if (done) void recordActivity(token, withActor).catch(() => undefined);
      },
    };
  }

  return [
    uploadRoute(UPLOAD, (format, text) => {
      const parsed = parseBibliographyFile(format, text, new Date().toISOString().slice(0, 10));
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        rejected: parsed.rejected,
        candidates: parsed.entries.map(({ index, entry }) => ({
          index,
          save: (token, assignmentId) =>
            workSources.importSource(token, {
              assignmentId,
              record: bibliographyRecordWithId(entry.draft, randomUUID()),
              doi: entry.doi,
              isbn: entry.isbn,
              undated: entry.undated,
            }),
        })),
      };
    }),
    // ED-POB-26-SRV: an entry that lacks a field is kept as an incomplete source.
    uploadRoute(UPLOAD_RECORDS, (format, text) => {
      const parsed = parseBibliographyFileRecords(format, text);
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        rejected: parsed.rejected,
        candidates: parsed.entries.map(({ index, draft }) => ({
          index,
          save: (token, assignmentId) =>
            workSources.importRecord(token, {
              assignmentId,
              record: { ...draft, id: randomUUID() },
            }),
        })),
      };
    }),
    // ED-FAK-04-SRV: an entry of a type only v5 has is kept as that type, once it may be written.
    uploadRoute(UPLOAD_ENTRIES, (format, text) => {
      const parsed = parseBibliographyFileEntries(format, text);
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        rejected: parsed.rejected,
        candidates: parsed.entries.map(({ index, draft }) => ({
          index,
          save: (token, assignmentId) =>
            workSources.importEntry(token, {
              assignmentId,
              record: { ...draft, id: randomUUID() },
            }),
        })),
      };
    }),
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
          const list = await workSources.listEntries(token, assignmentId);
          if (list.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (list.status !== "read") return sendProblem(response, 404, "not_found");
          const text = serializeBibliography(
            format,
            list.sources.map(({ record }) => ({
              record,
              doi: record.doi ?? null,
              isbn: record.isbn ?? null,
              undated: record.year === undefined,
            })),
          );
          // A file the import would refuse is not written: the export keeps to the same limit.
          if (text.length > BIBLIOGRAPHY_TEXT_LIMIT) return sendProblem(response, 413, "too_large");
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
