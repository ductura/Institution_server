// POST /api/v1/institution/admin/teacher-imports,
// POST /api/v1/institution/admin/teacher-imports/{importId}/confirm and
// GET /api/v1/institution/admin/teacher-imports/{importId} (NF-A-UVOZ-NASTAVNIKA-SRV, Ductus#2071;
// contracts institution.teacher-imports.post, institution.teacher-import-confirm.post and
// institution.teacher-import.get) over institution.preview_teacher_import, confirm_teacher_import
// and teacher_import (20261223540000). The two writes go behind the same JSON reader as the
// roster import; the read behind the same-origin read of the administrator's reads. The file is
// read here with the roster import's reader (server/institution parseRosterCsv, the same format):
// rows the file already rules out (identifier, names, duplicate) never reach the database; the
// others are judged there. Who may is the RPCs' decision: a confirmed administrator only.
import {
  createTeacherImports,
  type TeacherImportConfirmOutcome,
  type TeacherImportPreviewOutcome,
  type TeacherImports,
} from "../database/index.ts";
import {
  parseRosterCsv,
  ROSTER_IMPORT_MAX_CSV_LENGTH,
  type RosterRow,
} from "../institution/index.ts";
import { ROUTES } from "../contracts/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import {
  decodeOnce,
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
} from "./institution-courses.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

const PREVIEW = ROUTES.find((route) => route.id === "institution.teacher-imports.post")!;
const CONFIRM = ROUTES.find((route) => route.id === "institution.teacher-import-confirm.post")!;
const READ = ROUTES.find((route) => route.id === "institution.teacher-import.get")!;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["invalid", [422, "invalid_input"]],
  ["expired", [410, "import_expired"]],
] as const);

/** Exactly {csv}: a string within the limit; else null (422). */
export function parseTeacherImportBody(value: unknown): { readonly csv: string } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.keys(value).length !== 1 || !Object.hasOwn(value, "csv")) return null;
  const { csv } = value as Record<string, unknown>;
  if (typeof csv !== "string" || csv.length > ROSTER_IMPORT_MAX_CSV_LENGTH) return null;
  return { csv };
}

type PreviewRow = {
  line: number;
  identifier: string;
  givenName: string;
  familyName: string;
  status: "new" | "already_imported" | "unsuitable";
  reason: string | null;
};

/** The answer of a preview: every row of the file, with the database's word on those it was sent. */
export function teacherPreviewAnswer(
  rows: readonly RosterRow[],
  outcome: Extract<TeacherImportPreviewOutcome, { status: "previewed" }>,
) {
  const statuses = [...outcome.statuses];
  const answered = rows.map((row): PreviewRow => {
    const cells = {
      line: row.line,
      identifier: row.identifier,
      givenName: row.givenName,
      familyName: row.familyName,
    };
    if (row.problem !== null) return { ...cells, status: "unsuitable", reason: row.problem };
    const said = statuses.shift();
    if (said === "new" || said === "already_imported")
      return { ...cells, status: said, reason: null };
    // name_mismatch, or a row the database did not answer: never counted as new.
    return { ...cells, status: "unsuitable", reason: "name_mismatch" };
  });
  const count = (status: PreviewRow["status"]) =>
    answered.filter((row) => row.status === status).length;
  return {
    importId: outcome.importId,
    expiresAt: outcome.expiresAt,
    counts: {
      new: count("new"),
      alreadyImported: count("already_imported"),
      unsuitable: count("unsuitable"),
    },
    rows: answered,
  };
}

/** The answer of a confirmation. */
export const teacherConfirmAnswer = (
  outcome: Extract<TeacherImportConfirmOutcome, { status: "confirmed" }>,
) => ({
  imported: outcome.imported,
  alreadyImported: outcome.alreadyImported,
  alreadyConfirmed: outcome.alreadyConfirmed,
});

export type TeacherImportRouteOptions = {
  readonly imports: TeacherImports;
  /** Session activity for an accepted answer (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

const refused = (response: Parameters<Route["handle"]>[1], status: string) => {
  const [code, name] = REFUSALS.get(status) ?? [503, "unavailable"];
  sendProblem(response, code, name);
};

export function createTeacherImportRoutes(options: TeacherImportRouteOptions): Route[] {
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const touch = (token: string) => void options.recordActivity(token).catch(() => undefined);

  const preview: Route = {
    contract: PREVIEW,
    async handle(request, response) {
      const maxBytes = PREVIEW.request.maxBodyBytes ?? 64;
      const input = await readInstitutionJson(request, response, [], maxBytes, timeoutMs);
      if (input === null) return;
      const body = parseTeacherImportBody(input.value);
      if (body === null) return sendProblem(response, 422, "invalid_input");
      const parsed = parseRosterCsv(body.csv);
      if (!parsed.ok) return sendProblem(response, 422, parsed.error);
      const candidates = parsed.rows.filter((row) => row.problem === null);
      try {
        const outcome = await options.imports.preview(input.token, candidates);
        if (outcome.status !== "previewed") return refused(response, outcome.status);
        sendJson(response, 200, teacherPreviewAnswer(parsed.rows, outcome));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), PREVIEW.id);
        return sendProblem(response, 503, "unavailable");
      }
      touch(input.token);
    },
  };

  const confirm: Route = {
    contract: CONFIRM,
    async handle(request, response, params) {
      const importId = decodeOnce(params?.importId);
      const maxBytes = CONFIRM.request.maxBodyBytes ?? 64;
      const input = await readInstitutionJson(request, response, [importId], maxBytes, timeoutMs);
      if (input === null) return;
      const value = input.value;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      if (Object.keys(value).length !== 0) return sendProblem(response, 422, "invalid_input");
      try {
        const outcome = await options.imports.confirm(input.token, importId.toLowerCase());
        if (outcome.status !== "confirmed") return refused(response, outcome.status);
        sendJson(response, 200, teacherConfirmAnswer(outcome));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONFIRM.id);
        return sendProblem(response, 503, "unavailable");
      }
      touch(input.token);
    },
  };

  const read: Route = {
    contract: READ,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const importId = decodeOnce(params?.importId);
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      const query = new URLSearchParams(queryAt >= 0 ? target.slice(queryAt + 1) : "");
      if (!UUID.test(importId) || query.size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const outcome = await options.imports.read(token, importId.toLowerCase());
        if (outcome.status !== "read") return refused(response, outcome.status);
        sendJson(response, 200, {
          importId: outcome.importId,
          createdAt: outcome.createdAt,
          rowCount: outcome.rowCount,
          confirmedAt: outcome.confirmedAt,
          imported: outcome.imported,
          alreadyImported: outcome.alreadyImported,
          candidates: outcome.candidates,
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), READ.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  return [preview, confirm, read];
}

/** The three routes over main's application withActor; server/server.ts mounts them. */
export function createTeacherImportRoutesFor(main: Pick<Databases["main"], "withActor">): Route[] {
  return createTeacherImportRoutes({
    imports: createTeacherImports(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
