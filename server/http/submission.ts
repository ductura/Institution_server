// POST /api/v1/submission (contract submission.submit.post; B-12 step 4b2,
// docs/BACKEND.md 4.6). Port of the HTTP edge of Ductus
// src/server/evidence/submission-route.ts at 078c780 (handleSubmissionRequest
// and submissionResponse): the guards of the evidence routes come before the
// body (readEvidenceBody: protocol 426, media type 415, cookie 401, body under
// 1 KiB and 5 s), the body is exactly {documentId, revision} (422 invalid),
// and the outcome of the submission goes onto the wire through one closed
// mapping: a status not named there is never a success. No time, document or
// hash comes from the client. The submission itself (Ductus submitWork: the
// request committed with the database clock, the reconstruction of that
// revision, record_submission with the reconstructed hash and the signed
// receipt v2) is the `submit` port; this edge never decides it.
//
// Mounted by server/server.ts (SRV-18, Ductus#2028): the port is Ductus
// submitWork in server/evidence/submission.ts, over main's withActor and the
// process's one signer and storage (evidence-deps.ts), the same the commit
// route writes with. The time of a submission is the database's clock.
//
// PIL-K-IZJAVA-SRV (owner decision of 23. 11. 2026; declaration-v1 OD-6,
// OD-15): while the assignment requires a declaration, the submission goes to
// submitWork only after declaration.submission_gate found one confirmed for
// the submitted revision; otherwise nothing is written and nothing is
// requested. The triggers that pin the declaration to the request and refuse
// the record without it stay the guarantee: submitWork answers their ZD428 as
// declaration_required too. On the wire that is 409 declaration_required on
// the second major of the route (POST /api/v1/submission/v2,
// submission.submit-second.post). The first major has no answer for it (a new
// 409 branch breaks its clients, scripts/check-breaking.ts) and keeps its 503
// request. A gate that fails to read is 503 request on both: never a pass
// (PRODUCT §5 rule 11), and a retry may succeed.
//
// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026, Ductus#2074 c.7837637082; it
// replaces the decision of 17. 12.): the third major (POST
// /api/v1/submission/v3, submission.submit-third.post) is the second plus a
// warning: before the submission, the word count of the submitted revision
// (submission-word-range.ts) is read against word_min and word_max of the
// assignment version; the submission then runs as on v2, and its 200 carries
// `warnings` with each bound not met. The range never refuses a submission
// (C-42, D-222). A range that cannot be read or counted gives no warning and
// only a closed code in the log. v1 and v2 are unchanged.
//
// ED-OGL-6-SRV (LAB-EDITOR BLOK, Ductus#2074 c.7825274188): the fourth major
// (POST /api/v1/submission/v4, submission.submit-fourth.post) is the third
// plus the student's message to the mentor. Its body is {documentId,
// revision} with an optional `message`, at most 32 KiB; the message is
// normalized once (normalizeSubmissionMessage: NFC, trim, empty is none) and
// a text outside the revision text rule is 422 invalid before anything is
// asked. The submission records it with the request (the first click binds)
// and the 200 carries the stored one, or null. The message is never logged:
// a failure reports only the route and a closed code. v1 to v3 are unchanged.
import { resolve } from "node:path";

import { API_VERSION, ROUTES } from "../contracts/index.ts";
import {
  type ActorReader,
  createSubmissionDeclarationGate,
  createSubmissionWordRangeReader,
  type SubmissionDeclarationGate,
  type SubmissionWordRangeReader,
  type UnmetWordRule,
  unmetWordRange,
} from "../database/index.ts";
import {
  createSubmissionTimeStamping,
  DUCTUS_PROTOCOL_VERSION,
  normalizeSubmissionMessage,
  type SubmissionBuild,
  type SubmissionTimeStamping,
  type SubmissionTimeStamps,
  submitWork,
} from "../evidence/index.ts";
import type { SigningKeyProvider } from "../external/keys/index.ts";
import type { DayAddressedObjectStore } from "../external/storage/index.ts";
import {
  createDailyTimeStamper,
  pinnedTrustMaterial,
  SUBMISSION_TSA_CONFIG,
  type TsaFetch,
} from "../external/tsa/index.ts";
import { codesLog } from "../log/index.ts";
import { recordActivity } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import type { ShutdownHook } from "./shutdown.ts";
import { reportServerError } from "./error-catalog.ts";
import type { EvidenceIngestDependencies } from "./evidence-deps.ts";
import {
  type EvidenceAnswer,
  parseClosedObject,
  readEvidenceBody,
  sendEvidenceAnswer,
} from "./evidence-request.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";
import {
  createFormPublished,
  createFormReader,
  DECLARATION_FORMS_ROOT,
} from "./statement/index.ts";
import { storableText } from "./storable-body.ts";

export const SUBMISSION_MAX_BYTES = 1024;
/** ED-OGL-6-SRV: the body of the fourth major, with the message (2000 code points escaped). */
export const SUBMISSION_WITH_MESSAGE_MAX_BYTES = 32 * 1024;
export const SUBMISSION_TIMEOUT_MS = 5_000;

/** The reasons a submission is blocked (Ductus SubmissionBlockReason). */
export type SubmissionBlockReason =
  "segment_unsigned" | "record_mismatch" | "record_discontinuous" | "no_evidence";
/** The stages of a submission that can be unavailable (Ductus SubmissionStage). */
export type SubmissionStage =
  "request" | "record" | "chain" | "storage" | "verification" | "submission" | "signing";

/** The outcome of Ductus submitWork, as the edge reads it. */
export type SubmissionOutcome =
  | {
      readonly status: "submitted";
      readonly receipt: unknown;
      /** IDE-F3-SRV-PREDAJA-BLOK: the word range bounds not met; the third and fourth majors send them. */
      readonly warnings?: readonly UnmetWordRule[];
      /** ED-OGL-6-SRV: the message stored with the submission; only the fourth major sends it. */
      readonly message?: string | null;
    }
  | { readonly status: "blocked"; readonly reason: SubmissionBlockReason }
  | { readonly status: "stale_revision"; readonly currentRevision: number }
  | { readonly status: "already_requested"; readonly revision: number }
  | {
      readonly status:
        | "not_acknowledged"
        | "not_open"
        | "not_found"
        | "unauthenticated"
        | "invalid"
        | "declaration_required";
    }
  | { readonly status: "unavailable"; readonly stage: SubmissionStage; readonly code: string };

/**
 * The input of a submission. `message` (normalized, or null for none) only on
 * the fourth major; without it the click is the one of the earlier majors.
 */
export type SubmitInput = {
  readonly documentId: string;
  readonly revision: number;
  readonly message?: string | null;
};

export type SubmitWork = (token: string, input: SubmitInput) => Promise<SubmissionOutcome>;

export type SubmissionRouteOptions = {
  readonly submit: SubmitWork;
  /** Asked only for the shape of the session here (live: false, as Ductus). */
  readonly actors: ActorReader;
  /** Session activity for a submission (Ductus counted). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
  /**
   * The major of the route: 1 is submission.submit.post, 2 is
   * submission.submit-second.post, with 409 declaration_required; 3 is
   * submission.submit-third.post, which adds the word range `warnings` to the 200;
   * 4 is submission.submit-fourth.post, which takes the message and answers it.
   */
  readonly major?: SubmissionMajor;
};

export type SubmissionMajor = 1 | 2 | 3 | 4;

const contractOf = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const CONTRACTS = {
  1: contractOf("submission.submit.post"),
  2: contractOf("submission.submit-second.post"),
  3: contractOf("submission.submit-third.post"),
  4: contractOf("submission.submit-fourth.post"),
} as const;
const BODY_KEYS = ["documentId", "revision"] as const;
const MESSAGE_BODY_KEYS = [...BODY_KEYS, "message"] as const;

const unavailable = (stage: string): EvidenceAnswer => ({
  status: 503,
  body: { status: "unavailable", stage },
  headers: { "retry-after": "5" },
});

/**
 * The closed mapping onto the wire (Ductus submissionResponse); a status not
 * named here is never a success. Null is the 200 of a submission.
 */
export function submissionAnswer(
  outcome: SubmissionOutcome,
  major: SubmissionMajor = 1,
): EvidenceAnswer | null {
  switch (outcome.status) {
    case "submitted":
      return null;
    case "blocked":
      return { status: 409, body: { status: "blocked", reason: outcome.reason } };
    case "stale_revision":
      return {
        status: 409,
        body: { status: "stale_revision", currentRevision: outcome.currentRevision },
      };
    case "already_requested":
      return { status: 409, body: { status: "already_requested", revision: outcome.revision } };
    case "not_acknowledged":
    case "not_open":
      return { status: 409, body: { status: outcome.status } };
    // PIL-K-IZJAVA-SRV: a retry alone never succeeds, so no major sends retry-after. The first
    // major has no 409 for it and answers its 503 request.
    case "declaration_required":
      return major >= 2
        ? { status: 409, body: { status: "declaration_required" } }
        : { ...unavailable("request"), headers: { "retry-after": null } };
    case "not_found":
      return { status: 404, body: { status: "not_found" } };
    case "unauthenticated":
      return { status: 401, body: { status: "unauthenticated" } };
    case "invalid":
      return { status: 422, body: { status: "invalid" } };
    case "unavailable":
      return unavailable(outcome.stage);
    default:
      return unavailable("submission");
  }
}

export function createSubmissionRoute(options: SubmissionRouteOptions): Route {
  const timeoutMs = options.timeoutMs ?? SUBMISSION_TIMEOUT_MS;
  const major = options.major ?? 1;
  const CONTRACT = CONTRACTS[major];
  return {
    contract: CONTRACT,
    async handle(request, response) {
      const refuse = (answer: EvidenceAnswer) => sendEvidenceAnswer(response, CONTRACT, answer);
      const read = await readEvidenceBody(request, options.actors, {
        protocols: [DUCTUS_PROTOCOL_VERSION],
        maxBytes: major === 4 ? SUBMISSION_WITH_MESSAGE_MAX_BYTES : SUBMISSION_MAX_BYTES,
        timeoutMs,
        live: false,
      });
      if (!read.ok) return refuse(read.answer);
      const body =
        (major === 4 ? parseClosedObject(read.bytes, MESSAGE_BODY_KEYS) : null) ??
        parseClosedObject(read.bytes, BODY_KEYS);
      const documentId = body?.documentId;
      const revision = body?.revision;
      // ED-OGL-6-SRV: only the fourth major reads a message; absent is none.
      const message = major === 4 ? normalizeSubmissionMessage(body?.message) : undefined;
      if (
        message?.ok === false ||
        typeof documentId !== "string" ||
        documentId === "" ||
        !storableText(documentId) ||
        typeof revision !== "number" ||
        !Number.isSafeInteger(revision) ||
        // Revision 0 is a work with nothing saved: the database answers `no_evidence`.
        revision < 0
      ) {
        return refuse({ status: 422, body: { status: "invalid" } });
      }
      const input: SubmitInput = message?.ok
        ? { documentId, revision, message: message.message }
        : { documentId, revision };
      let outcome: SubmissionOutcome;
      try {
        outcome = await options.submit(read.token, input);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return refuse(unavailable("submission"));
      }
      const answer = submissionAnswer(outcome, major);
      if (answer !== null) return refuse(answer);
      if (outcome.status === "submitted") {
        const warnings = major >= 3 ? (outcome.warnings ?? []) : [];
        sendJson(response, 200, {
          status: "submitted",
          receipt: outcome.receipt,
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(major === 4 ? { message: outcome.message ?? null } : {}),
        });
        // Only a submission counts, once written; a failure costs only the touch.
        void options.recordActivity(read.token).catch(() => undefined);
      }
    },
  };
}

/**
 * The submission behind the declaration gate: `submit` runs only on proceed.
 * A missing declaration is declaration_required (409 on the second major); a
 * gate that fails is 503 request. Nothing is requested without the gate's pass.
 */
export function gatedSubmit(gate: SubmissionDeclarationGate, submit: SubmitWork): SubmitWork {
  return async (token, input) => {
    let answer: Awaited<ReturnType<SubmissionDeclarationGate>>;
    try {
      answer = await gate(token, input);
    } catch {
      return { status: "unavailable", stage: "request", code: "declaration_gate_failed" };
    }
    if (answer === "declaration_required") return { status: "declaration_required" };
    return submit(token, input);
  };
}

/** Where a range that cannot be read is told: a closed code, nothing else. */
export type WordRangeLog = (code: "word_range_failed" | "word_range_unreadable") => void;

const logWordRange: WordRangeLog = (code) => codesLog("submission_word_range", code);

/**
 * IDE-F3-SRV-PREDAJA-BLOK: the submission with the word range of the
 * assignment version as a warning. The range is read first, at the revision
 * submitted; `submit` then always runs, and a submitted outcome carries the
 * bounds the count does not meet. Nothing to check (no work the caller acts
 * for at that revision, not text, no bound) is no warning. A range that
 * cannot be read or counted is no warning and one closed code in the log:
 * it never stops or delays the submission's answer.
 */
export function wordRangeSubmit(
  reader: SubmissionWordRangeReader,
  submit: SubmitWork,
  log: WordRangeLog = logWordRange,
): SubmitWork {
  return async (token, input) => {
    let warnings: readonly UnmetWordRule[] = [];
    try {
      const read = await reader(token, input);
      if (read.status === "unreadable") log("word_range_unreadable");
      else if (read.status === "count") warnings = unmetWordRange(read.words, read.range);
    } catch {
      log("word_range_failed");
    }
    const outcome = await submit(token, input);
    return outcome.status === "submitted" && warnings.length > 0
      ? { ...outcome, warnings }
      : outcome;
  };
}

/**
 * The port of a major: the declaration gate in front of `work` on every
 * major, and on the third and fourth the word range between the gate and `work`.
 */
export function submissionPortFor(
  major: SubmissionMajor,
  checks: {
    readonly gate: SubmissionDeclarationGate;
    readonly wordRange: SubmissionWordRangeReader;
  },
  work: SubmitWork,
): SubmitWork {
  return gatedSubmit(checks.gate, major >= 3 ? wordRangeSubmit(checks.wordRange, work) : work);
}

/**
 * The route over main's application withActor and actor reader, with Ductus
 * submitWork over this process's signer and payload storage (evidence-deps.ts).
 * `major` 2 is the second major of the route (submission.submit-second.post),
 * 3 the third (submission.submit-third.post): the declaration gate, then the
 * word range, then the submission; 4 the fourth (submission.submit-fourth.post),
 * the third with the message.
 */
export function createSubmissionRouteFor(
  main: Pick<Databases["main"], "withActor" | "actorReader">,
  deps: Pick<EvidenceIngestDependencies, "payloads"> & {
    readonly signer: SigningKeyProvider;
    /** EVID-ZIG-PREDAJE: one per process (submissionTimeStampingFor), shared by both majors. */
    readonly timeStamping?: SubmissionTimeStamping | undefined;
    /** R-189: this build beside the API version, recorded with every submission. */
    readonly build?: Omit<SubmissionBuild, "apiVersion"> | undefined;
  },
  major: SubmissionMajor = 1,
): Route {
  const work: SubmitWork = (token, input) =>
    submitWork(
      {
        withActor: main.withActor,
        payloads: deps.payloads,
        signer: deps.signer,
        timeStamping: deps.timeStamping,
        build: deps.build && { ...deps.build, apiVersion: API_VERSION },
      },
      token,
      input.message === undefined
        ? { documentId: input.documentId, revision: input.revision }
        : { documentId: input.documentId, revision: input.revision, message: input.message },
    );
  const submit = submissionPortFor(
    major,
    {
      gate: createSubmissionDeclarationGate(
        main.withActor,
        createFormPublished(main.withActor, createFormReader(resolve(DECLARATION_FORMS_ROOT))),
      ),
      wordRange: createSubmissionWordRangeReader(main.withActor),
    },
    work,
  );
  return createSubmissionRoute({
    submit,
    actors: main.actorReader,
    recordActivity: (token) => recordActivity(token, main.withActor),
    major,
  });
}

/**
 * EVID-ZIG-PREDAJE: the variable that lets this process call the configured
 * TSAs (SUBMISSION_TSA_CONFIG: the pilot TSAs, with attempts within the
 * run's budget) for each submission receipt; only the process's own exact
 * value "1" does, as DUCTUS_EVIDENCE_ASYNC_SIGNING. Off, every
 * submission still gets a gap record with the reason TSA_DISABLED.
 */
export const SUBMISSION_TSA_FLAG = "DUCTURA_SUBMISSION_TSA";

type Env = Readonly<Record<string, string | undefined>>;

function dayAddressedStoreOf(
  payloads: unknown,
): Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed"> | null {
  const store = payloads as Partial<DayAddressedObjectStore> | null;
  return typeof store?.putDayAddressed === "function" &&
    typeof store.readDayAddressed === "function"
    ? (store as DayAddressedObjectStore)
    : null;
}

/**
 * The time stamping of submission receipts for this process, over the
 * institution storage the submission writes with. Undefined when that storage
 * keeps no day-addressed objects (storage not configured: the submission
 * itself is then unavailable). `fetch` is injected: the TSA port never takes
 * the global one.
 */
export function submissionTimeStampingFor(
  env: Env,
  payloads: unknown,
  fetch: TsaFetch,
): SubmissionTimeStamping | undefined {
  const store = dayAddressedStoreOf(payloads);
  if (store === null) return undefined;
  const enabled = Object.hasOwn(env, SUBMISSION_TSA_FLAG) && env[SUBMISSION_TSA_FLAG] === "1";
  const trust = pinnedTrustMaterial();
  let stamper: SubmissionTimeStamps["stamper"] = { off: "TSA_DISABLED" };
  if (enabled && !trust.ok) stamper = { off: trust.error.code };
  else if (enabled && trust.ok)
    stamper = createDailyTimeStamper(SUBMISSION_TSA_CONFIG, trust.value, {
      fetch,
      now: () => new Date(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  return createSubmissionTimeStamping({
    store,
    timeStamps: {
      stamper,
      tsaIds: SUBMISSION_TSA_CONFIG.tsas.map((t) => t.id),
      // Codes only: no submission, institution or person reaches the log.
      alarm: (event) =>
        codesLog("submission_timestamp", event.kind, ...event.tsaIds, ...event.codes),
    },
  });
}

/**
 * The shutdown hook of the receipt time stamping (before the logs and the
 * databases): a run still waiting for a TSA when the process stops ends its
 * requests and writes its stamps or its gap record, so an answered submission
 * never loses both. None without a time stamping.
 */
export function submissionTimeStampingShutdownHooks(
  timeStamping: SubmissionTimeStamping | undefined,
): readonly ShutdownHook[] {
  return timeStamping === undefined
    ? []
    : [{ name: "submission_timestamps", run: () => timeStamping.drain() }];
}
