// POST /api/v1/works/{documentId}/dictation (work.dictation.post;
// DIKTAT-GOVOR-SRV, docs/contracts/dictation-v1.md): a short piece of speech in,
// its Croatian text out. The HTTP edge only: a live session (401), the switch
// (503 before a byte of audio is read), the right to write in the work, a place
// under the limits, then the bounded body, the audio read from its bytes and
// server/dictation. The right to write is the database's own answer to a new
// change of the work (app.evidence_commit_context, as evidence.commit.post asks
// it), so nobody dictates into a work that would not take the words; its
// transaction ends before the recognition starts. The audio and the text live in
// this request only: no store, no file, no log line and no error carries them.
import { randomUUID } from "node:crypto";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, workDictationPost, workIdFromPath } from "../../contracts/index.ts";
import {
  type ActorReader,
  type CommitContextReader,
  createCommitContextReader,
  type WithActor,
} from "../../database/index.ts";
import {
  createSpeechRecognizer,
  dictationOrigin,
  isDictationWav,
  type SpeechRecognizer,
} from "../../dictation/index.ts";
import {
  liveSessionTokenFromCookie,
  recordActivity,
  sessionPrincipal,
} from "../../session/index.ts";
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

export { dictationProblems } from "../../dictation/index.ts";

import {
  createDictationLimits,
  DICTATION_BUSY_RETRY_SECONDS,
  type DictationLimits,
} from "./limits.ts";

const BODY_TIMEOUT_MS = 15_000;
const { body: BODY, maxBodyBytes: MAX_BODY_BYTES } = workDictationPost.request;

export type DictationDeps = {
  readonly actors: ActorReader;
  readonly works: CommitContextReader;
  /** Null while dictation is turned off. */
  readonly recognizer: SpeechRecognizer | null;
  readonly limits: DictationLimits;
  readonly touch?: (token: string) => void;
};

export function createDictationRoute(deps: DictationDeps): Route {
  return {
    contract: workDictationPost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const person = await sessionPrincipal(token, deps.actors);
      if (person.kind === "unverified") return refuse(response, 503, "unavailable");
      if (person.kind === "signed-out") return refuse(response, 401, "unauthorized");
      const { recognizer } = deps;
      if (recognizer === null) return refuse(response, 503, "unavailable");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) return refuse(response, 404, "not_found");

      // A fresh id is no known change, so the answer is about a new one.
      const work = await deps.works.readContext(token, documentId, randomUUID());
      if (work.status === "unauthenticated") return refuse(response, 401, "unauthorized");
      if (work.status === "not_accepting") return refuse(response, 409, "not_accepting");
      if (work.status === "unavailable") return refuse(response, 503, "unavailable");
      if (work.status !== "ok") return refuse(response, 404, "not_found");

      const place = deps.limits.enter(person.scope);
      if (!place.ok) {
        response.setHeader("Retry-After", String(place.retryAfter));
        return refuse(response, 429, "too_many_attempts");
      }
      // A caller who left stops the recognition too.
      const gone = new AbortController();
      const onClose = () => gone.abort();
      response.once("close", onClose);
      try {
        const raw = await readBodyWithLimit(request, MAX_BODY_BYTES!, BODY_TIMEOUT_MS);
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(BODY!, json.value)) return sendProblem(response, 422, "invalid_input");
        const { audioBase64 } = json.value;
        const audio = Buffer.from(audioBase64, "base64");
        // Only canonical Base64: Node would skip or pad what another reader refuses.
        if (audio.toString("base64") !== audioBase64 || !isDictationWav(audio)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const finish = deps.limits.start();
        if (finish === null) {
          response.setHeader("Retry-After", String(DICTATION_BUSY_RETRY_SECONDS));
          return sendProblem(response, 503, "unavailable");
        }
        const heard = await recognizer.recognize(audio, gone.signal).finally(finish);
        if (gone.signal.aborted) return;
        if (heard.status !== "ok") return sendProblem(response, 503, "unavailable");
        response.setHeader("cache-control", "no-store");
        sendJson(response, 200, { text: heard.text });
        deps.touch?.(token);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), workDictationPost.id);
        sendProblem(response, 503, "unavailable");
      } finally {
        response.off("close", onClose);
        place.leave();
      }
    },
  };
}

/** The route over main's application withActor; off (503) until the environment turns it on. */
export function createDictationRouteFor(
  main: { readonly withActor: WithActor; readonly actorReader: ActorReader },
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
): Route {
  const origin = dictationOrigin(env);
  return createDictationRoute({
    actors: main.actorReader,
    works: createCommitContextReader(main.withActor),
    recognizer: origin === null ? null : createSpeechRecognizer(origin, fetcher),
    limits: createDictationLimits(),
    touch: (token) => {
      void recordActivity(token, main.withActor).catch(() => undefined);
    },
  });
}
