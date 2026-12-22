// OPR-CER-1-SRV: the operator's read of the TLS certificates, DNS, SPF, DKIM
// and DMARC of the platform's domain. Reads only.
//   GET /api/v1/ops/certificates   ops.certificates.get
// An operator path: step 8 of the pipeline lets only a listed operator with a
// confirmed second factor reach this handler. One answer is kept for a minute,
// so repeated reads do not repeat the lookups.
import { Value } from "@sinclair/typebox/value";

import { opsCertificatesGet } from "../../contracts/index.ts";
import type { ActorReader } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

import { createNetwork } from "./network.ts";
import { certificatesReport } from "./report.ts";
import type { Network } from "./rules.ts";
import { targetsFor } from "./targets.ts";

const BODY = opsCertificatesGet.responses[0]!.body!;
/** How long one answer is kept. */
export const CERTIFICATES_CACHE_MS = 60_000;

export function createOpsCertificatesRouteFor(
  { actorReader }: { actorReader: Pick<ActorReader, "currentActor"> },
  appOrigin: string | null,
  {
    network = createNetwork(),
    now = () => new Date(),
  }: { network?: Network; now?: () => Date } = {},
): Route {
  const targets = targetsFor(appOrigin);
  let kept: { at: number; body: ReturnType<typeof certificatesReport> } | undefined;
  // Reads of one minute share one round of lookups; a failed round is not kept.
  const report = () => {
    const at = now();
    if (kept === undefined || at.getTime() - kept.at >= CERTIFICATES_CACHE_MS) {
      const entry = { at: at.getTime(), body: certificatesReport(targets, network, at) };
      entry.body.catch(() => {
        if (kept === entry) kept = undefined;
      });
      kept = entry;
    }
    return kept.body;
  };
  return {
    contract: opsCertificatesGet,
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
        const body = await report();
        if (!Value.Check(BODY, body)) throw new Error("invalid certificates report");
        sendJson(response, 200, body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsCertificatesGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
