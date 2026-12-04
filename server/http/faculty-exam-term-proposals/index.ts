// GET and POST /api/v1/institution/faculty-exam-term-proposals and POST
// .../{proposalId}/confirm and .../{proposalId}/reject
// (institution.faculty-exam-term-proposals.*, SRV-ROK-PRIJEDLOZI). The caller
// comes only from the session; the database decides whether the caller is a
// confirmed administrator of the institution (403 otherwise). A load body the
// closed contract refuses, a document that does not hold together (an unknown
// faculty, a term without its fetched source, a window without its period, a
// day that does not exist) and any query on the list are 422; a confirmation
// against another standing term is 409; an unknown, another institution's and a
// malformed proposal are the same 404 (after the role). An answer outside the contract or a throw
// is 503 and reported, never a partial answer. The server never fetches
// anything. The origin layer checks the POSTs before they get here.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createFacultyExamTermProposals,
  isExamTermDay,
  isExamTermProposalInput,
  type ExamTermGranularity,
  type ExamTermKind,
  type ExamTermProposalInput,
  type ExamTermResult,
  type FacultyExamTermProposals,
  type WithActor,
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

const BODY_TIMEOUT_MS = 5_000;
const GET_ID = "institution.faculty-exam-term-proposals.get";
const POST_ID = "institution.faculty-exam-term-proposals.post";
const CONFIRM_ID = "institution.faculty-exam-term-proposals.confirm.post";
const REJECT_ID = "institution.faculty-exam-term-proposals.reject.post";

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}

const PROBLEMS = new Map<
  Exclude<ExamTermResult<unknown>["status"], "ok">,
  readonly [number, string]
>([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["invalid", [422, "invalid_input"]],
  ["unavailable", [503, "unavailable"]],
]);

/** The load body once the closed contract accepted it (the fields this adapter reads). */
export type ProposalLoadBody = {
  readonly facultyKey: string;
  readonly tool: string;
  readonly sources: readonly { url: string; sha256: string; fetchedAt: string }[];
  readonly faculties: readonly { key: string }[];
  readonly terms: readonly {
    faculty: string;
    id: string;
    name: string;
    startsOn: string;
    endsOn: string;
    kind: ExamTermKind;
    granularity: ExamTermGranularity;
    parentId?: string;
    sourceUrl: string;
    scopeNote?: string;
  }[];
};

const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;

/**
 * The terms of the caller's faculty as proposals, or null when the document
 * does not hold together: faculty keys, term ids and source links unique;
 * facultyKey and each term's faculty among the faculties; at least one term of
 * facultyKey; each of its terms on days that exist, with its source among the
 * fetched ones, and a written window under a period of the same faculty by
 * parentId (the days inside it are checked by the database), and everything
 * else the table checks of one term. A period with a parentId is refused.
 */
export function proposalTermsOf(body: ProposalLoadBody): ExamTermProposalInput[] | null {
  const keys = body.faculties.map((faculty) => faculty.key);
  if (
    !unique(keys) ||
    !unique(body.terms.map((term) => term.id)) ||
    !unique(body.sources.map((source) => source.url)) ||
    !keys.includes(body.facultyKey) ||
    !body.terms.every((term) => keys.includes(term.faculty))
  ) {
    return null;
  }
  const own = body.terms.filter((term) => term.faculty === body.facultyKey);
  const byId = new Map(own.map((term) => [term.id, term]));
  const sources = new Map(body.sources.map((source) => [source.url, source]));
  const proposals: ExamTermProposalInput[] = [];
  for (const term of own) {
    const source = sources.get(term.sourceUrl);
    if (source === undefined || !isExamTermDay(term.startsOn) || !isExamTermDay(term.endsOn)) {
      return null;
    }
    let parent: ExamTermProposalInput["parent"] = null;
    if (term.granularity === "written_window") {
      const period = term.parentId === undefined ? undefined : byId.get(term.parentId);
      if (period === undefined || period.granularity !== "period") return null;
      parent = { name: period.name, startsOn: period.startsOn };
    } else if (term.parentId !== undefined) {
      return null;
    }
    const proposal: ExamTermProposalInput = {
      name: term.name,
      startsOn: term.startsOn,
      endsOn: term.endsOn,
      kind: term.kind,
      granularity: term.granularity,
      parent,
      scopeNote: term.scopeNote ?? null,
      sourceUrl: term.sourceUrl,
      sourceSha256: source.sha256,
      fetchedAt: source.fetchedAt,
    };
    if (!isExamTermProposalInput(proposal)) return null;
    proposals.push(proposal);
  }
  return proposals.length === 0 ? null : proposals;
}

export type FacultyExamTermProposalRoutesOptions = {
  readonly store: Pick<FacultyExamTermProposals, "list" | "load" | "confirm" | "reject">;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The four routes over one store. */
export function createFacultyExamTermProposalRoutes({
  store,
  recordActivity: touch,
}: FacultyExamTermProposalRoutesOptions): Route[] {
  const getContract = contractOf(GET_ID);
  const listBody = getContract.responses[0]?.body;
  const postContract = contractOf(POST_ID);
  const input = postContract.request.body;
  const loadedBody = postContract.responses[0]?.body;
  const confirmContract = contractOf(CONFIRM_ID);
  const confirmedBody = confirmContract.responses[0]?.body;
  const rejectContract = contractOf(REJECT_ID);
  if (
    listBody === undefined ||
    input === undefined ||
    loadedBody === undefined ||
    confirmedBody === undefined
  ) {
    throw new Error("incomplete contract of the faculty exam term proposals");
  }

  /** Sends the refusal of a result that is not ok; true when it did. */
  const refused = <T>(
    response: Parameters<Route["handle"]>[1],
    result: ExamTermResult<T>,
  ): result is Exclude<ExamTermResult<T>, { status: "ok" }> => {
    if (result.status === "ok") return false;
    const [status, code] = PROBLEMS.get(result.status) ?? [503, "unavailable"];
    sendProblem(response, status, code);
    return true;
  };

  /** Answers an accepted result when it fits its body, else reports it and answers 503. */
  const answer = (
    response: Parameters<Route["handle"]>[1],
    id: string,
    body: NonNullable<typeof listBody>,
    value: unknown,
    token: string | undefined,
  ): void => {
    if (Value.Check(body, value)) {
      if (token !== undefined && touch !== undefined) void touch(token).catch(() => undefined);
      return sendJson(response, 200, value);
    }
    reportServerError("route", new Error("answer outside the contract"), requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  };

  const list: Route = {
    contract: getContract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await store.list(token);
        if (refused(response, result)) return;
        return answer(response, GET_ID, listBody, { proposals: result.value }, undefined);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), GET_ID);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const load: Route = {
    contract: postContract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(
        request,
        postContract.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const body = json.value as ProposalLoadBody;
      const terms = proposalTermsOf(body);
      if (terms === null) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.load(token, body.tool, terms);
        if (refused(response, result)) return;
        return answer(response, POST_ID, loadedBody, result.value, token);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), POST_ID);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  /** A POST without a body on one proposal. */
  const decide = (
    contract: Route["contract"],
    id: string,
    work: (
      token: string,
      proposalId: string,
      response: Parameters<Route["handle"]>[1],
    ) => Promise<void>,
  ): Route => ({
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      try {
        return await work(token, params?.proposalId ?? "", response);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  });

  const confirm = decide(confirmContract, CONFIRM_ID, async (token, proposalId, response) => {
    const result = await store.confirm(token, proposalId);
    if (refused(response, result)) return;
    answer(response, CONFIRM_ID, confirmedBody, { termId: result.value }, token);
  });

  const reject = decide(rejectContract, REJECT_ID, async (token, proposalId, response) => {
    const result = await store.reject(token, proposalId);
    if (refused(response, result)) return;
    if (touch !== undefined) void touch(token).catch(() => undefined);
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
  });

  return [list, load, confirm, reject];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createFacultyExamTermProposalRoutesFor(main: { withActor: WithActor }): Route[] {
  return createFacultyExamTermProposalRoutes({
    store: createFacultyExamTermProposals(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
