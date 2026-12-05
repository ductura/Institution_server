// EVID-KLIJENT-PROVJERA-SRV (Ductus#2063): the evidence log routes, so a client
// checks the institution's log itself (RFC 9162).
//
//   GET /api/v1/evidence/log/inclusion?digest=…[&day=…]     evidence.log-inclusion.get
//   GET /api/v1/evidence/log/consistency?firstSize=…[&day=…] evidence.log-consistency.get
//   GET /api/v1/evidence/log/keys                            evidence.log-keys.get
//
// The HTTP edge only: Sec-Fetch-Site, when sent, exactly one same-origin
// (403); the exact query of the contract (422); a live session whose actor
// names an institution (401). The institution comes from the session only;
// the service (server/evidence/log-proofs) reads, checks and proves. Every
// answer is checked against its contract before it leaves; a throw is 503.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  evidenceLogConsistencyGet,
  evidenceLogInclusionGet,
  evidenceLogKeysGet,
  type RouteContract,
} from "../contracts/index.ts";
import type { ActorReader } from "../database/index.ts";
import {
  createEvidenceLogProofs,
  dailyCheckpointDayKey,
  type EvidenceLogProofs,
} from "../evidence/index.ts";
import type { SigningKeyProvider } from "../external/keys/index.ts";
import type { DayAddressedObjectStore } from "../external/storage/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

const DIGEST = /^[0-9a-f]{64}$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const SIZE = /^(?:0|[1-9][0-9]{0,15})$/u;

type Query = Readonly<Record<string, string>>;

/**
 * The query as one value per key, or null when a key is outside `allowed`,
 * a required key is missing or any key is repeated.
 */
export function queryOf(
  request: Pick<IncomingMessage, "url">,
  required: readonly string[],
  optional: readonly string[] = [],
): Query | null {
  const params = new URL(request.url ?? "/", "http://localhost").searchParams;
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) return null;
  if (keys.some((key) => !required.includes(key) && !optional.includes(key))) return null;
  if (required.some((key) => !params.has(key))) return null;
  return Object.fromEntries(keys.map((key) => [key, params.get(key)!]));
}

function bodyOf(contract: RouteContract): TSchema {
  const body = contract.responses.find((r) => r.status === 200)?.body;
  if (body === undefined) throw new Error(`no 200 body for ${contract.id}`);
  return body;
}

/** The institution of the session's actor; null for no live session or an actor without one. */
export type InstitutionOf = (token: string) => Promise<string | null>;

type Answer =
  | { status: "ok"; body: unknown }
  | { status: "not_found" | "invalid_input" | "conflict" | "unavailable" };

function route(
  contract: RouteContract,
  institutionOf: InstitutionOf,
  read: (request: IncomingMessage) => Query | null,
  answer: (institutionId: string, query: Query) => Promise<Answer>,
): Route {
  const schema = bodyOf(contract);
  return {
    contract,
    async handle(request: IncomingMessage, response: ServerResponse) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const query = read(request);
      if (query === null) return sendProblem(response, 422, "invalid_input");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const institutionId = await institutionOf(token);
        if (institutionId === null) return sendProblem(response, 401, "unauthorized");
        const result = await answer(institutionId, query);
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
        if (result.status === "conflict") return sendProblem(response, 409, "conflict");
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        if (Value.Check(schema, result.body)) return sendJson(response, 200, result.body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
        sendProblem(response, 503, "unavailable");
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

const dayOf = (query: Query): string | null | undefined =>
  query.day === undefined ? null : DAY.test(query.day) ? query.day : undefined;

export function createEvidenceLogRoutes(
  proofs: EvidenceLogProofs,
  institutionOf: InstitutionOf,
): Route[] {
  return [
    route(
      evidenceLogInclusionGet,
      institutionOf,
      (request) => {
        const query = queryOf(request, ["digest"], ["day"]);
        return query !== null && DIGEST.test(query.digest!) && dayOf(query) !== undefined
          ? query
          : null;
      },
      async (institutionId, query) => {
        const result = await proofs.inclusion(institutionId, query.digest!, dayOf(query) ?? null);
        if (result.status !== "ok") return result;
        const { checkpoint, leafIndex, auditPath } = result;
        return {
          status: "ok",
          body: { checkpoint: { ...checkpoint }, leafIndex, auditPath: [...auditPath] },
        };
      },
    ),
    route(
      evidenceLogConsistencyGet,
      institutionOf,
      (request) => {
        const query = queryOf(request, ["firstSize"], ["day"]);
        return query !== null &&
          SIZE.test(query.firstSize!) &&
          Number.isSafeInteger(Number(query.firstSize)) &&
          dayOf(query) !== undefined
          ? query
          : null;
      },
      async (institutionId, query) => {
        const result = await proofs.consistency(
          institutionId,
          Number(query.firstSize),
          dayOf(query) ?? null,
        );
        if (result.status !== "ok") return { status: result.status };
        const { checkpoint, firstSize, proof } = result;
        return {
          status: "ok",
          body: { checkpoint: { ...checkpoint }, firstSize, proof: [...proof] },
        };
      },
    ),
    route(
      evidenceLogKeysGet,
      institutionOf,
      (request) => queryOf(request, []),
      async () => {
        const result = await proofs.keys();
        if (result.status !== "ok") return result;
        return { status: "ok", body: { keys: result.keys.map((key) => ({ ...key })) } };
      },
    ),
  ];
}

/**
 * The routes of this process: the checkpoint from the evidence storage
 * (day-addressed, where the worker's daily job writes it), the keys from the
 * process's signer. The log reader does not exist yet (the worker's daily job
 * is not composed either), so inclusion and consistency answer 503 until one
 * is passed as `readEntries`.
 */
export function createEvidenceLogRoutesFor(
  main: { readonly actorReader: Pick<ActorReader, "currentActor"> },
  evidence: {
    readonly payloads: object;
    readonly signer: Pick<SigningKeyProvider, "publicVerificationKey">;
  },
  readEntries: Parameters<typeof createEvidenceLogProofs>[0]["readEntries"] = null,
): Route[] {
  const store = evidence.payloads as Partial<Pick<DayAddressedObjectStore, "readDayAddressed">>;
  const proofs = createEvidenceLogProofs({
    async readCheckpoint(institutionId, day) {
      if (typeof store.readDayAddressed !== "function") {
        return { status: "unavailable", reason: "storage_not_day_addressed" };
      }
      return store.readDayAddressed({
        institutionId,
        group: "evidence-daily-root",
        dayKey: dailyCheckpointDayKey(day),
      });
    },
    readEntries,
    async readKeys() {
      const key = await evidence.signer.publicVerificationKey();
      return key.ok ? [key.value] : null;
    },
    now: () => new Date(),
  });
  return createEvidenceLogRoutes(proofs, async (token) => {
    const actor = await main.actorReader.currentActor(token);
    return actor.userId === null ? null : actor.institutionId;
  });
}
