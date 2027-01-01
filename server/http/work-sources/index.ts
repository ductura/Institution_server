import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  ROUTES,
  workIdFromPath,
  WorkSourceEntryRecord,
  WorkSourceRecord,
  WorkSourceRecordV5,
} from "../../contracts/index.ts";
import {
  createWorkSources,
  type WithActor,
  type WorkSourceEntryList,
  type WorkSourceEntrySave,
  type WorkSourceInput,
  type WorkSourceList,
  type WorkSourceRecordList,
  type WorkSourceRecordSave,
  type WorkSourceSave,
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

export { createWorkSourceBibliographyRoutesFor } from "./bibliography.ts";
export { createWorkSourceCheckRouteFor } from "./check.ts";
export { createWorkSourceExistenceRouteFor } from "./existence.ts";

const LIST = ROUTES.find((route) => route.id === "student.work-sources.get")!;
const SAVE = ROUTES.find((route) => route.id === "student.work-sources.put")!;
const RECORDS = ROUTES.find((route) => route.id === "student.work-source-records.get")!;
const SAVE_RECORD = ROUTES.find((route) => route.id === "student.work-source-records.put")!;
const ENTRIES = ROUTES.find((route) => route.id === "student.work-source-entries.get")!;
const SAVE_ENTRY = ROUTES.find((route) => route.id === "student.work-source-entries.put")!;
const REMOVE = ROUTES.find((route) => route.id === "student.work-sources.delete")!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function pathId(segment: string | undefined, pattern = UUID): string | undefined {
  const id = workIdFromPath(segment ?? "");
  return id !== null && pattern.test(id) ? id : undefined;
}

type Refusal = "unauthorized" | "not_found" | "invalid_input";

function sendRefusal(response: ServerResponse, code: Refusal): void {
  if (code === "unauthorized") return sendProblem(response, 401, code);
  if (code === "not_found") return sendProblem(response, 404, code);
  sendProblem(response, 422, code);
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

type Listing = Promise<WorkSourceList | WorkSourceRecordList | WorkSourceEntryList>;
type Saving = Promise<WorkSourceSave | WorkSourceRecordSave | WorkSourceEntrySave> | undefined;

export function createWorkSourceRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const workSources = createWorkSources(withActor);
  /** The three GET routes differ only in the port method they call. */
  const listing = (
    contract: typeof LIST,
    list: (token: string, assignmentId: string) => Listing,
  ): Route => ({
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendRefusal(response, "unauthorized");
      const assignmentId = pathId(params?.assignmentId);
      if (assignmentId === undefined) return sendRefusal(response, "not_found");
      try {
        const result = await list(token, assignmentId);
        if (result.status !== "read") return sendRefusal(response, result.status);
        sendJson(response, 200, { sources: result.sources });
      } catch (error) {
        unavailable(response, contract.id, error);
      }
    },
  });
  /** The three PUT routes differ only in the record they take and the port method they call. */
  const saving = (
    contract: typeof SAVE,
    save: (token: string, assignmentId: string, sourceId: string, body: unknown) => Saving,
  ): Route => ({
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
      const assignmentId = pathId(params?.assignmentId);
      const sourceId = pathId(params?.sourceId, SOURCE_ID);
      if (assignmentId === undefined || sourceId === undefined) {
        return sendRefusal(response, "not_found");
      }
      if (!Value.Check(contract.request.body!, json.value)) {
        return sendRefusal(response, "invalid_input");
      }
      const saved = save(token, assignmentId, sourceId, json.value);
      if (saved === undefined) return sendRefusal(response, "invalid_input");
      try {
        const result = await saved;
        if (result.status !== "saved") return sendRefusal(response, result.status);
        sendJson(response, 200, result.source);
      } catch (error) {
        return unavailable(response, contract.id, error);
      }
      void recordActivity(token, withActor).catch(() => undefined);
    },
  });

  return [
    listing(LIST, (token, assignmentId) => workSources.list(token, assignmentId, null)),
    saving(SAVE, (token, assignmentId, sourceId, body) => {
      const input = body as Omit<WorkSourceInput, "assignmentId">;
      if (!Value.Check(WorkSourceRecord, input.record) || input.record.id !== sourceId)
        return undefined;
      return workSources.save(token, { ...input, assignmentId });
    }),
    listing(RECORDS, workSources.listRecords),
    saving(SAVE_RECORD, (token, assignmentId, sourceId, body) => {
      const { record } = body as { record: unknown };
      if (!Value.Check(WorkSourceRecordV5, record) || record.id !== sourceId) return undefined;
      return workSources.saveRecord(token, { assignmentId, record });
    }),
    listing(ENTRIES, workSources.listEntries),
    saving(SAVE_ENTRY, (token, assignmentId, sourceId, body) => {
      const { record } = body as { record: unknown };
      if (!Value.Check(WorkSourceEntryRecord, record) || record.id !== sourceId) return undefined;
      return workSources.saveEntry(token, { assignmentId, record });
    }),
    {
      contract: REMOVE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const assignmentId = pathId(params?.assignmentId);
        const sourceId = pathId(params?.sourceId, SOURCE_ID);
        if (assignmentId === undefined || sourceId === undefined) {
          return sendRefusal(response, "not_found");
        }
        try {
          const { status } = await workSources.remove(token, assignmentId, sourceId);
          if (status !== "removed") {
            return sendRefusal(response, status === "absent" ? "not_found" : status);
          }
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
        } catch (error) {
          return unavailable(response, REMOVE.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
  ];
}
