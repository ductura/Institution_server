// PROC-DODATAK-SRV (Ductus#2064; Ustav v1.13 C-14 „Rad pisan izvan Ducture”, C-45, N-1;
// docs/contracts/addin-link-v1.md): the HTTP edge of the add-in for Word and the
// extension for LibreOffice.
//
// The student (session cookie) starts a link of one work and gets a pairing code, reads
// the link and everything the add-in sent, reads one record with its text, and
// disconnects. The add-in (no cookie) pairs with the code and gets a token, then sends
// snapshots of the linked document and the fact of a paste with its length. The code and
// the token are made here from crypto random bytes, shown once, and only their SHA-256
// goes to the database. The token is not a sign-in: it opens no session and reads
// nothing; it only appends records to the one linked work. Nothing else is accepted: the
// contract bodies are closed, so keys, other documents, other programs, the screen or the
// camera have no field (422).
//
// A malformed, foreign or unknown work or record is one 404 (C-23); an answer outside the
// contract, or a throw, is 503 and the throw is reported.
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  ADDIN_RECORDS_LIST_MAX,
  addinLinkRoutes,
  AddinPairInput,
  AddinRecordInput,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
} from "../../contracts/index.ts";
import {
  createAddinLinkStore,
  type AddinLinkStore,
  type AddinSourceValue,
  type WithActor,
} from "../../database/index.ts";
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

const BODY_TIMEOUT_MS = 5_000;
/** A large snapshot may take longer to arrive than a small body. */
const RECORD_BODY_TIMEOUT_MS = 30_000;
/** The longest snapshot in code points (the database holds the same bound). */
export const SNAPSHOT_MAX_CODE_POINTS = 1_000_000;
/** Attempts to find a pending code no other link holds. */
const CODE_ATTEMPTS = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/u;
const CODE = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`, "u");

const SOURCES: Readonly<Record<"word" | "libreoffice", AddinSourceValue>> = {
  word: "addin_word",
  libreoffice: "addin_libreoffice",
};

/** Lowercase hex SHA-256 of the UTF-8 bytes of `value`. */
export const sha256Hex = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** A new pairing code: PAIRING_CODE_LENGTH characters of the alphabet, uniformly. */
export function newPairingCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  }
  return code;
}

/** A new link token: 32 random bytes in base64url (43 characters). */
export const newLinkToken = () => randomBytes(32).toString("base64url");

/** The code as typed: upper-cased, spaces and hyphens dropped; null when it cannot be one. */
export function normalizePairingCode(typed: string): string | null {
  const code = typed.replace(/[\s-]/gu, "").toUpperCase();
  return CODE.test(code) ? code : null;
}

/** The token of exactly one `Authorization: Bearer <token>`, else undefined. */
export function bearerTokenOf(request: IncomingMessage): string | undefined {
  const values = request.headersDistinct.authorization;
  if (values?.length !== 1) return undefined;
  return BEARER.exec(values[0] ?? "")?.[1];
}

/**
 * A snapshot the database can hold: well-formed UTF-16 (PostgreSQL refuses a lone
 * surrogate), no NUL (text cannot hold it) and at most SNAPSHOT_MAX_CODE_POINTS.
 */
export function isStorableSnapshot(text: string): boolean {
  if (/\p{Cs}/u.test(text) || text.includes("\u0000")) return false;
  let count = 0;
  for (const point of text) {
    count += point.length > 0 ? 1 : 0;
    if (count > SNAPSHOT_MAX_CODE_POINTS) return false;
  }
  return true;
}

function contractOf(id: string) {
  const contract = addinLinkRoutes.find((route) => route.id === id);
  const success = contract?.responses[0];
  if (contract === undefined || success?.body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body: success.body, status: success.status };
}

const hasQuery = (request: IncomingMessage) => {
  const target = request.url ?? "";
  const at = target.indexOf("?");
  return at >= 0 && new URLSearchParams(target.slice(at + 1)).size > 0;
};

const isJson = (request: IncomingMessage) => {
  const types = request.headersDistinct["content-type"];
  return (
    types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
};

type Problem = { readonly problem: readonly [number, string] };
type Answer =
  { readonly body: unknown; readonly headers?: Readonly<Record<string, string>> } | Problem;

const REFUSAL_PROBLEMS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthorized", [401, "unauthorized"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["invalid_input", [422, "invalid_input"]],
  ["too_many_attempts", [429, "too_many_attempts"]],
]);

/** A refusal of the store as the contract's problem; code_taken never leaves the handler. */
function problemOf(status: string): Problem {
  const problem = REFUSAL_PROBLEMS.get(status);
  if (problem === undefined) throw new Error(`unexpected add-in refusal ${status}`);
  return { problem };
}

/** The six routes over one store. */
export function createAddinLinkRoutes(store: AddinLinkStore): Route[] {
  function route(
    id: string,
    respond: (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>> | undefined,
    ) => Promise<Answer | undefined>,
  ): Route {
    const { contract, body, status } = contractOf(id);
    return {
      contract,
      async handle(request, response, params) {
        try {
          const answer = await respond(request, response, params);
          if (answer === undefined) return;
          if ("problem" in answer) return sendProblem(response, ...answer.problem);
          if (Value.Check(body, answer.body))
            return sendJson(response, status, answer.body, answer.headers);
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            id,
          );
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), id);
        }
        return sendProblem(response, 503, "unavailable");
      },
    };
  }

  /** The session token, or a refusal already sent. */
  function student(request: IncomingMessage, response: ServerResponse): string | undefined {
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) refuse(response, 401, "unauthorized");
    return token;
  }

  /** A state-changing student route has no body: anything sent is refused unread. */
  async function noBody(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const raw = await readBodyWithLimit(request, 0, BODY_TIMEOUT_MS);
    if (raw.ok) return true;
    refuse(response, raw.status, raw.reason);
    return false;
  }

  /** The JSON body of an add-in route, or a refusal already sent. */
  async function jsonBody(
    request: IncomingMessage,
    response: ServerResponse,
    maxBytes: number,
    timeoutMs: number,
  ): Promise<{ value: unknown } | undefined> {
    if (!isJson(request)) {
      refuse(response, 415, "unsupported_media_type");
      return undefined;
    }
    const raw = await readBodyWithLimit(request, maxBytes, timeoutMs);
    if (!raw.ok) {
      refuse(response, raw.status, raw.reason);
      return undefined;
    }
    const json = parseJson(raw.bytes);
    if (!json.ok) {
      sendProblem(response, 400, "invalid_json");
      return undefined;
    }
    return { value: json.value };
  }

  const assignmentOf = (params: Readonly<Record<string, string>> | undefined) => {
    const id = params?.assignmentId ?? "";
    return UUID.test(id) ? id.toLowerCase() : undefined;
  };

  const create = route("student.addin-link.post", async (request, response, params) => {
    const token = student(request, response);
    if (token === undefined || !(await noBody(request, response))) return undefined;
    const assignmentId = assignmentOf(params);
    if (assignmentId === undefined) return problemOf("not_found");
    for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
      const code = newPairingCode();
      const result = await store.create(token, assignmentId, sha256Hex(code));
      if (result.status === "ok") return { body: { code, link: result.link } };
      if (result.status !== "code_taken") return problemOf(result.status);
    }
    throw new Error("no free pairing code");
  });

  const read = route("student.addin-link.get", async (request, response, params) => {
    const token = student(request, response);
    if (token === undefined) return undefined;
    if (hasQuery(request)) return problemOf("invalid_input");
    const assignmentId = assignmentOf(params);
    if (assignmentId === undefined) return problemOf("not_found");
    const result = await store.read(token, assignmentId, ADDIN_RECORDS_LIST_MAX);
    if (result.status !== "ok") return problemOf(result.status);
    return {
      headers: { "Ductura-Link-Guard": "1" },
      body: { link: result.link, records: result.records, recordCount: result.recordCount },
    };
  });

  const revoke = route("student.addin-link.delete", async (request, response, params) => {
    const token = student(request, response);
    if (token === undefined || !(await noBody(request, response))) return undefined;
    const assignmentId = assignmentOf(params);
    if (assignmentId === undefined) return problemOf("not_found");
    const supplied = request.headersDistinct["ductura-expected-link-id"];
    if (supplied !== undefined && (supplied.length !== 1 || !UUID.test(supplied[0] ?? ""))) {
      return problemOf("not_found");
    }
    const result = await store.revoke(token, assignmentId, supplied?.[0]?.toLowerCase());
    if (result.status !== "ok") return problemOf(result.status);
    return { body: { link: result.link } };
  });

  const readRecord = route("student.addin-record.get", async (request, response, params) => {
    const token = student(request, response);
    if (token === undefined) return undefined;
    if (hasQuery(request)) return problemOf("invalid_input");
    const assignmentId = assignmentOf(params);
    const recordId = params?.recordId ?? "";
    if (assignmentId === undefined || !UUID.test(recordId)) return problemOf("not_found");
    const result = await store.readRecord(token, assignmentId, recordId.toLowerCase());
    if (result.status !== "ok") return problemOf(result.status);
    return { body: result.record };
  });

  const pairContract = contractOf("addin.pair.post").contract;
  const pair = route("addin.pair.post", async (request, response) => {
    const json = await jsonBody(
      request,
      response,
      (pairContract.request as { maxBodyBytes?: number }).maxBodyBytes ?? 0,
      BODY_TIMEOUT_MS,
    );
    if (json === undefined) return undefined;
    if (!Value.Check(AddinPairInput, json.value)) return problemOf("invalid_input");
    const code = normalizePairingCode(json.value.code);
    // A code that cannot be one is the same answer as an unknown one.
    if (code === null) return problemOf("not_found");
    const linkToken = newLinkToken();
    const result = await store.pair(
      sha256Hex(code),
      sha256Hex(linkToken),
      SOURCES[json.value.application],
    );
    if (result.status !== "ok") return problemOf(result.status);
    return {
      body: {
        token: linkToken,
        linkId: result.linkId,
        assignmentId: result.assignmentId,
        source: result.source,
      },
    };
  });

  const recordsContract = contractOf("addin.records.post").contract;
  const records = route("addin.records.post", async (request, response) => {
    const linkToken = bearerTokenOf(request);
    if (linkToken === undefined) {
      refuse(response, 401, "unauthorized");
      return undefined;
    }
    const json = await jsonBody(
      request,
      response,
      (recordsContract.request as { maxBodyBytes?: number }).maxBodyBytes ?? 0,
      RECORD_BODY_TIMEOUT_MS,
    );
    if (json === undefined) return undefined;
    if (!Value.Check(AddinRecordInput, json.value)) return problemOf("invalid_input");
    const input = json.value;
    if (input.kind === "snapshot" && !isStorableSnapshot(input.text)) {
      return problemOf("invalid_input");
    }
    const result = await store.addRecord(
      sha256Hex(linkToken),
      input.kind === "snapshot"
        ? { kind: "snapshot", trigger: input.trigger, text: input.text }
        : { kind: "paste", characters: input.characters },
      input.requestKey?.toLowerCase(),
    );
    if (result.status !== "ok") return problemOf(result.status);
    return {
      body: { recordId: result.recordId, source: result.source, receivedAt: result.receivedAt },
    };
  });

  return [create, read, revoke, readRecord, pair, records];
}

/**
 * Only with invented data until the legal opinion and the DPIA (Ustav v1.13): the
 * reception is on only in a local, CI or staging build (server/server.ts).
 */
export function addinReceptionMounted(security: {
  readonly local: boolean;
  readonly staging: boolean;
}): boolean {
  return security.local || security.staging;
}

/** The answer of each route while the reception is off: as for nothing that exists. */
const OFF_ANSWERS: Readonly<Record<string, readonly [number, string]>> = {
  "addin.records.post": [401, "unauthorized"],
};

/**
 * The routes over main's application withActor; server/server.ts mounts them. While
 * `enabled` is false (the default, and every production build) each route answers as for
 * nothing that exists (404, the records 401) and reaches no database; the routes stay
 * mounted so the contract's paths keep their contract answers.
 */
export function createAddinLinkRoutesFor(
  main: { withActor: WithActor },
  options: { readonly enabled: boolean } = { enabled: false },
): Route[] {
  const routes = createAddinLinkRoutes(createAddinLinkStore(main.withActor));
  if (options.enabled) return routes;
  return routes.map((route) => ({
    contract: route.contract,
    async handle(_request, response) {
      const [status, code] = OFF_ANSWERS[route.contract.id] ?? [404, "not_found"];
      return refuse(response, status, code);
    },
  }));
}
