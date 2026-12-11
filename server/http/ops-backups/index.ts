// NF-O-KOPIJE-SRV (Ductus#2071): the operator's read of the backups.
//   GET /api/v1/ops/backups   ops.backups.get
// An operator path: step 8 of the pipeline lets only a listed operator with a
// confirmed second factor reach this handler. The answer carries closed facts
// only (times, sizes, durations, closed words); no key and no path or address
// of the store is ever read into it. An answer outside the contract, or a
// throw of the journal, is 503 and the throw is reported; a server that keeps
// no journal is 404.
import { Value } from "@sinclair/typebox/value";

import {
  backupStatusFromEnv,
  createBackupService,
  type BackupService,
} from "../../backup/index.ts";
import { opsBackupsGet } from "../../contracts/index.ts";
import type { ActorReader } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const BODY = opsBackupsGet.responses[0]!.body!;

export function createOpsBackupsRoute(
  { actorReader }: { actorReader: Pick<ActorReader, "currentActor"> },
  service: BackupService,
): Route {
  return {
    contract: opsBackupsGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      if ((request.url ?? "").includes("?")) return sendProblem(response, 422, "invalid_input");
      try {
        const { userId } = await actorReader.currentActor(token);
        if (userId === null) return sendProblem(response, 401, "unauthenticated");
        const result = await service.status();
        if (result.status === "not_configured") return sendProblem(response, 404, "not_found");
        if (!Value.Check(BODY, result.body)) throw new Error("invalid backup status");
        sendJson(response, 200, result.body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsBackupsGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over the journal file named by the environment (DUCTURA_BACKUP_STATUS_FILE). */
export function createOpsBackupsRouteFor(
  reader: { actorReader: Pick<ActorReader, "currentActor"> },
  env: Readonly<Record<string, string | undefined>>,
): Route {
  return createOpsBackupsRoute(reader, createBackupService(backupStatusFromEnv(env)));
}
