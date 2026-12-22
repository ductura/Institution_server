import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  blocksOf,
  diffBlocks,
  MAX_COMPARE_BLOCKS,
  verifyWorkSnapshot,
  workKindFields,
} from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  type Databases,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

import { createTimeMachineStore, type TimeMachineStore } from "./store.ts";

const CONTRACT = ROUTES.find((route) => route.id === "work.version.get")!;

function revisionOf(value: string): number | null {
  if (!/^[1-9][0-9]{0,15}(?![\s\S])/u.test(value)) return null;
  const revision = Number(value);
  return Number.isSafeInteger(revision) ? revision : null;
}

export function createWorkVersionRoute(read: TimeMachineStore["read"]): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return sendProblem(response, 404, "not_found");
      }
      const revision = revisionOf(params?.revision ?? "");
      const target = request.url ?? "";
      const queryStart = target.indexOf("?");
      const query = new URLSearchParams(queryStart === -1 ? "" : target.slice(queryStart + 1));
      const from = revisionOf(query.get("compareFrom") ?? "");
      if (
        revision === null ||
        (query.size !== 0 && (query.size !== 1 || from === null || from >= revision))
      ) {
        return sendProblem(response, 422, "invalid_input");
      }

      try {
        const readout = await read(
          token,
          documentId,
          from === null ? [revision] : [from, revision],
        );
        if (readout.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (readout.status === "not_found") return sendProblem(response, 404, "not_found");
        if (readout.status !== "found") return sendProblem(response, 503, "unavailable");
        const versions: { text: string; kind: Parameters<typeof workKindFields>[0] }[] = [];
        for (const { body, hash } of readout.snapshots) {
          const checked = await verifyWorkSnapshot(Buffer.from(body, "utf8"));
          if (!checked.ok || checked.sha256 !== hash)
            return sendProblem(response, 503, "unavailable");
          versions.push(checked);
        }
        if (from === null && versions.length === 1) {
          const sameAsSubmitted =
            readout.submittedHash === undefined
              ? undefined
              : readout.snapshots[0]!.hash === readout.submittedHash;
          return sendJson(response, 200, {
            revision,
            document: versions[0]!.text,
            ...workKindFields(versions[0]!.kind),
            ...(sameAsSubmitted === undefined ? {} : { sameAsSubmitted }),
          });
        }
        if (from === null || versions.length !== 2)
          return sendProblem(response, 503, "unavailable");
        // The comparison has blocks of text only, so there is none to give for the
        // versions of a deck or of a spreadsheet: the request is refused, and the
        // 503 stays for a record the server could not read.
        if (versions.some(({ kind }) => Object.keys(workKindFields(kind)).length !== 0)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const before = blocksOf(versions[0]!.text);
        const after = blocksOf(versions[1]!.text);
        if (before === null || after === null) return sendProblem(response, 503, "unavailable");
        if (before.length > MAX_COMPARE_BLOCKS || after.length > MAX_COMPARE_BLOCKS) {
          return sendProblem(response, 422, "invalid_input");
        }
        return sendJson(response, 200, { from, to: revision, blocks: diffBlocks(before, after) });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createWorkVersionRouteFor(
  main: Pick<Databases["main"], "withActor">,
  deps: { readonly payloads: InstitutionEvidencePayloadReader },
): Route {
  const store = createTimeMachineStore(main.withActor, deps.payloads);
  return createWorkVersionRoute(store.read);
}
