// POST /api/v1/evidence/team-changes (IP-6): the changes of a team's shared
// document after a revision, for a current member of the team only. Behind the
// guards of the evidence routes (docs/vs1-rute.md): the headers before the
// body and a closed body of exactly {documentId, fromRevision}. Who asks comes
// only from the session cookie. Access, the head, the list and the authors
// come from one query, so one snapshot; the bytes come from storage and are
// checked against that list before anything is sent. A page is sent whole or
// not at all. Rules: docs/contracts/work-team-v1.md, "Dohvat promjena".
import { ROUTES } from "../contracts/index.ts";
import { type ActorReader, sessionTeamDocumentChanges, type WithActor } from "../database/index.ts";
import {
  isReplayDocumentId,
  readTeamChangesPage,
  type TeamChangesPage,
  type TeamChangesResult,
} from "../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../external/storage/index.ts";

import { reportServerError } from "./error-catalog.ts";
import {
  type EvidenceAnswer,
  parseClosedObject,
  readEvidenceBody,
  sendEvidenceAnswer,
} from "./evidence-request.ts";
import { REPLAY_MAX_BYTES, REPLAY_PROTOCOLS, REPLAY_TIMEOUT_MS } from "./evidence-replay.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";
import { type TeamChangesGate, TeamChangesGateError } from "./team-changes-gate.ts";

const ID = "evidence.team-changes.post";
const found = ROUTES.find((route) => route.id === ID);
if (found === undefined) throw new Error(`no contract ${ID}`);
const contract = found;

/** A revision as decimal digits: no sign, no leading zero, no exponent. */
const REVISION = /^(?:0|[1-9][0-9]{0,15})$/;

export type TeamChangesRouteOptions = {
  readonly actorReader: ActorReader;
  readonly withActor: WithActor;
  /** The places of these reads in the database pool, one gate for the whole server. */
  readonly gate: TeamChangesGate;
  /** Storage of every institution, already bounded for all pages of this server together. */
  readonly payloads: InstitutionEvidencePayloadReader;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export type TeamChangesRequest = { documentId: string; fromRevision: number };

/** The closed body `{documentId, fromRevision}`; anything else is null. */
export function parseTeamChangesRequest(bytes: Uint8Array): TeamChangesRequest | null {
  const body = parseClosedObject(bytes, ["documentId", "fromRevision"]);
  if (body === null) return null;
  const { documentId, fromRevision } = body;
  if (typeof documentId !== "string") return null;
  if (typeof fromRevision !== "string" || !REVISION.test(fromRevision)) return null;
  const revision = Number(fromRevision);
  return Number.isSafeInteger(revision) ? { documentId, fromRevision: revision } : null;
}

const refusal = (status: number, code: string): EvidenceAnswer => ({
  status,
  body: { status: code },
});
const unavailable = (stage: "context" | "storage"): EvidenceAnswer => ({
  status: 503,
  body: { status: "unavailable", stage },
  headers: { "retry-after": "5" },
});

/** The closed mapping of a read to the wire; null when the client is gone. */
export function teamChangesAnswer(
  read: TeamChangesResult,
): { readonly page: TeamChangesPage } | EvidenceAnswer | null {
  switch (read.status) {
    case "ready":
      return { page: read.page };
    case "not_found":
      return refusal(404, "not_found");
    case "unauthenticated":
      return refusal(401, "unauthenticated");
    case "ahead":
      // Only a member gets here: access is decided before the revision is compared.
      return refusal(409, "record_changed");
    case "aborted":
      return null;
    case "unavailable":
      return unavailable(
        read.reason === "changes_unavailable" || read.reason === "changes_malformed"
          ? "context"
          : "storage",
      );
  }
}

/** One line on stderr: a closed reason and the request id, never an id of a work, a name or text. */
function reportUnavailable(requestId: string | undefined, reason: string): void {
  try {
    console.error(JSON.stringify({ event: "team_changes_unavailable", reason, requestId }));
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export function createTeamChangesRoute(options: TeamChangesRouteOptions): Route {
  const timeoutMs = options.timeoutMs ?? REPLAY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response) {
      const refuse = (a: EvidenceAnswer) => sendEvidenceAnswer(response, contract, a);
      // A client that leaves stops the reading of its page.
      const gone = new AbortController();
      const onClose = () => {
        if (!response.writableEnded) gone.abort();
      };
      response.on("close", onClose);
      try {
        const read = await readEvidenceBody(request, options.actorReader, {
          protocols: REPLAY_PROTOCOLS,
          maxBytes: REPLAY_MAX_BYTES,
          timeoutMs,
          live: false,
        });
        if (!read.ok) return refuse(read.answer);
        const body = parseTeamChangesRequest(read.bytes);
        if (body === null) return refuse(refusal(422, "invalid"));
        // An id no document can have gets the answer of a document of others.
        if (!isReplayDocumentId(body.documentId)) return refuse(refusal(404, "not_found"));
        // The only database work of the request, the session included, waits for its place.
        const withActor: WithActor = (token, fn) =>
          options.gate.run(gone.signal, () => options.withActor(token, fn));
        let result: TeamChangesResult;
        try {
          result = await readTeamChangesPage(
            {
              source: sessionTeamDocumentChanges(withActor, read.token),
              payloads: options.payloads,
            },
            body,
            gone.signal,
          );
          if (result.status === "unavailable") {
            reportUnavailable(requestIdOf(response), result.reason);
          }
        } catch (error) {
          if (error instanceof TeamChangesGateError) {
            if (error.reason === "left") return;
            reportUnavailable(requestIdOf(response), "database_busy");
          } else {
            // Only the class of the error: never its message, the request or a token.
            reportServerError("route", error, requestIdOf(response), contract.id);
          }
          result = { status: "unavailable", reason: "changes_unavailable" };
        }
        const answer = teamChangesAnswer(result);
        if (answer === null) return;
        if ("page" in answer) return sendJson(response, 200, answer.page);
        refuse(answer);
      } finally {
        response.off("close", onClose);
      }
    },
  };
}
