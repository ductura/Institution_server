// GET and POST /api/v1/works/{documentId}/similarity and GET
// /api/v1/works/{documentId}/similarity/sources/{sourceId} (PODUDARNOST-SRV,
// D-260): the check of a work against public sources by the separate service.
// The session decides who asks and server/database/work-similarity whose work it
// is; only then does the text go to the service, as the DOCX of work.export.get,
// so citations and the list of sources are read as the reader sees them. While
// the check is off nothing is read or sent. Nothing here writes to our database.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  workIdFromPath,
  workSimilarityGet,
  workSimilarityPost,
  workSimilaritySourceGet,
} from "../../contracts/index.ts";
import {
  createMyAccountReader,
  createSimilarityWorkReader,
  createWorkExportFormatReader,
  type SimilarityWork,
  type WithActor,
} from "../../database/index.ts";
import { pageSetupOf, renderWorkDocxWithImages } from "../../downloads/index.ts";
import {
  createSimilarityClient,
  type SimilarityClient,
  type SimilaritySubject,
} from "../../external/similarity/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";
import { useSourceCopyPolicy } from "../security/index.ts";
import { WORK_DOCX_LABELS } from "../work-export/index.ts";
import { similarityConfig } from "./config.ts";

const STATE = workSimilarityGet.responses[0]!.body!;
const SOURCE_ID = workSimilaritySourceGet.request.params!.properties.sourceId!;
/** Only the invented faculty of the local stack (D-201, D-232). */
const DEMO_FACULTY = "demo-fakultet";

type Found = Extract<SimilarityWork, { status: "ok" }>;
type Asker = { readonly userId: string; readonly institutionId: string; readonly slug: string };

export type WorkSimilarityDeps = {
  /** Null while the check is turned off. */
  readonly client: SimilarityClient | null;
  /** Null when the session is not live. */
  readonly asker: (token: string) => Promise<Asker | null>;
  readonly work: (token: string, documentId: string) => Promise<SimilarityWork>;
  readonly docx: (token: string, documentId: string, work: Found) => Promise<Uint8Array>;
};

type Access =
  | { readonly status: "refused" }
  | { readonly status: "off" | "not_submitted" }
  | {
      readonly status: "ok";
      readonly client: SimilarityClient;
      readonly work: Found;
      readonly subject: () => Promise<SimilaritySubject>;
    };

/**
 * One check per version once submitted, one that follows the text before: the
 * student's check before submission is never the check of the submitted text.
 */
const subjectId = (work: Found) =>
  work.submitted ? `${work.workId}#${work.revision}` : work.workId;

export function createWorkSimilarityRoutes(deps: WorkSimilarityDeps): Route[] {
  async function access(
    request: IncomingMessage,
    response: ServerResponse,
    params: Readonly<Record<string, string>> | undefined,
  ): Promise<Access> {
    const refused = (status: 401 | 404 | 503, code: string): Access => {
      refuse(response, status, code);
      return { status: "refused" };
    };
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) return refused(401, "unauthorized");
    const documentId = workIdFromPath(params?.documentId ?? "");
    if (documentId === null || !isWorkId(documentId)) return refused(404, "not_found");
    const asker = await deps.asker(token);
    if (asker === null) return refused(401, "unauthorized");
    const { client } = deps;
    if (client === null || asker.slug !== DEMO_FACULTY) return { status: "off" };
    const work = await deps.work(token, documentId);
    if (work.status !== "ok") {
      if (work.status === "not_submitted") return { status: "not_submitted" };
      if (work.status === "unauthenticated") return refused(401, "unauthorized");
      return work.status === "not_found" ? refused(404, "not_found") : refused(503, "unavailable");
    }
    return {
      status: "ok",
      client,
      work,
      subject: async () => ({
        institutionId: asker.institutionId,
        userId: asker.userId,
        relation: work.relation,
        submitted: work.submitted,
        workId: subjectId(work),
        docx: await deps.docx(token, documentId, work),
      }),
    };
  }

  /** A caller who left stops the call to the service too; a throw is 503 and reported. */
  const route = (
    contract: Route["contract"],
    run: (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>> | undefined,
      gone: AbortSignal,
    ) => Promise<void>,
  ): Route => ({
    contract,
    async handle(request, response, params) {
      const gone = new AbortController();
      const onClose = () => gone.abort();
      response.once("close", onClose);
      try {
        await run(request, response, params, gone.signal);
      } catch (error) {
        if (gone.signal.aborted) return;
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      } finally {
        response.off("close", onClose);
      }
    },
  });

  return [
    route(workSimilarityGet, async (request, response, params, gone) => {
      const found = await access(request, response, params);
      if (found.status === "refused") return;
      response.setHeader("cache-control", "private, no-store");
      if (found.status !== "ok") return sendJson(response, 200, { state: found.status });
      const { revision, submitted } = found.work;
      const answer = await found.client.read(await found.subject(), gone);
      const body = { ...answer, revision, submitted };
      if (!Value.Check(STATE, body)) throw new Error("similarity: the report is not as agreed");
      sendJson(response, 200, body);
    }),
    route(workSimilarityPost, async (request, response, params, gone) => {
      const found = await access(request, response, params);
      if (found.status === "refused") return;
      if (found.status !== "ok") {
        return found.status === "off"
          ? refuse(response, 503, "unavailable")
          : refuse(response, 404, "not_found");
      }
      const started = await found.client.start(await found.subject(), gone);
      if (started.status === "too_soon") {
        response.setHeader("Retry-After", String(started.retryAfter));
        return refuse(response, 429, "too_many_attempts");
      }
      response.writeHead(202, { "cache-control": "no-store", "content-length": "0" }).end();
    }),
    route(workSimilaritySourceGet, async (request, response, params, gone) => {
      const query = [...new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"))];
      const part = query[0]?.[1] ?? "page";
      const asked = query.length === 0 || (query.length === 1 && query[0]![0] === "part");
      const found = await access(request, response, params);
      if (found.status === "refused") return;
      if (!asked || (part !== "page" && part !== "pdf")) {
        return refuse(response, 422, "invalid_input");
      }
      const sourceId = params?.sourceId ?? "";
      if (found.status !== "ok" || !Value.Check(SOURCE_ID, sourceId)) {
        return refuse(response, 404, "not_found");
      }
      const copy = await found.client.source(await found.subject(), sourceId, part, gone);
      if (copy === null) return refuse(response, 404, "not_found");
      if (copy.type === "text/html") useSourceCopyPolicy(response);
      response.writeHead(200, {
        "content-type": copy.type === "text/html" ? "text/html; charset=utf-8" : copy.type,
        "content-length": String(copy.bytes.byteLength),
        "content-disposition": "inline",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      response.end(Buffer.from(copy.bytes));
    }),
  ];
}

/** The routes over main's application withActor. */
export function createWorkSimilarityRoutesFor(
  main: { readonly withActor: WithActor },
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
): Route[] {
  const config = similarityConfig(env);
  const readAccount = createMyAccountReader(main.withActor);
  const format = createWorkExportFormatReader(main.withActor);
  return createWorkSimilarityRoutes({
    client: config && createSimilarityClient({ ...config, fetch: fetcher }),
    async asker(token) {
      const account = await readAccount(token);
      if (!account.ok) return null;
      const { userId, institutionId, value } = account;
      return { userId, institutionId, slug: value.institution.slug };
    },
    work: createSimilarityWorkReader(main.withActor),
    async docx(token, documentId, work) {
      const rules = await format(token, documentId, null);
      const { faculty, citationStyle } = await rules(work.submitted ? "submitted" : "saved");
      const docx = await renderWorkDocxWithImages({
        body: work.body,
        revision: work.revision,
        savedAt: work.savedAt,
        labels: WORK_DOCX_LABELS,
        pageSetup: pageSetupOf(faculty, "word"),
        citations: { kind: "styled", style: citationStyle },
      });
      if (docx.status === "unreadable") throw new Error(`similarity: ${docx.reason}`);
      return docx.bytes;
    },
  });
}
