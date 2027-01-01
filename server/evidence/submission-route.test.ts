import { describe, expect, it, vi } from "vitest";

import { InMemoryEvidencePayloadStore } from "../external/storage/in-memory-evidence-payload-store.ts";
import type { SigningKeyProvider } from "../external/keys/signing-key-provider.ts";
import type { ActorTransaction, WithActor } from "../database/with-actor.ts";

import type { SubmissionOutcome } from "./submission.ts";
import {
  handleSubmissionRequest,
  submissionResponse,
  type SubmissionRouteDeps,
} from "./submission-route.ts";

// B-12 step 4b2: invented ids; the database is a script of rows.
const ORIGIN = "http://localhost:3000";
const HEADERS = {
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "ductus-protocol": "1",
  "content-type": "application/json",
};
const BODY = { documentId: "dokument-1", revision: 2 };
const REQUEST_ID = "00000000-0000-4000-8000-0000000000f1";

function post(body: unknown, headers: Record<string, string | undefined> = {}, method = "POST") {
  const merged = Object.fromEntries(
    Object.entries({ ...HEADERS, ...headers }).filter(([, v]) => v !== undefined),
  ) as Record<string, string>;
  return new Request(`${ORIGIN}/api/submission`, {
    method,
    headers: merged,
    ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

const signer: SigningKeyProvider = {
  sign: () => Promise.reject(new Error("unused")),
  verify: () => Promise.reject(new Error("unused")),
  publicVerificationKey: () => Promise.reject(new Error("unused")),
};

function setup(
  rows: {
    actor?: unknown;
    request?: unknown[];
    record?: () => unknown[];
    recorded?: unknown[];
  } = {},
) {
  const queries: string[] = [];
  const withActor = vi.fn(
    async (_token: string | null, fn: (tx: ActorTransaction) => Promise<unknown>) => {
      const tx: ActorTransaction = {
        async query(text) {
          queries.push(text);
          if (text.includes("read_submission_record") && rows.record) {
            const result = rows.record();
            return { rows: result as never[], rowCount: result.length };
          }
          const result = text.includes("current_user_id")
            ? [{ user_id: "actor" in rows ? rows.actor : "00000000-0000-4000-8000-0000000000e1" }]
            : text.includes("record_requested_submission") && rows.recorded
              ? rows.recorded
              : (rows.request ?? []);
          return { rows: result as never[], rowCount: result.length };
        },
      };
      return fn(tx);
    },
  );
  const log = vi.fn();
  const deps: SubmissionRouteDeps = {
    withActor: withActor as unknown as WithActor,
    payloads: new InMemoryEvidencePayloadStore(),
    signer,
    expectedOrigin: ORIGIN,
    sessionToken: "A".repeat(43),
    log,
  };
  return { deps, withActor, queries, log };
}

describe("POST /api/submission", () => {
  it.each<[string, Request, number, string]>([
    ["no Origin", post(BODY, { origin: undefined }), 403, "forbidden"],
    ["a foreign Origin", post(BODY, { origin: "https://drugi.example" }), 403, "forbidden"],
    ["a cross-site fetch", post(BODY, { "sec-fetch-site": "cross-site" }), 403, "forbidden"],
    ["a GET", post(BODY, {}, "GET"), 405, "method_not_allowed"],
    ["another protocol", post(BODY, { "ductus-protocol": "2" }), 426, "upgrade_required"],
    [
      "another media type",
      post(BODY, { "content-type": "text/plain" }),
      415,
      "unsupported_media_type",
    ],
  ])("refuses %s before reading the body or the database", async (_name, request, status, body) => {
    const { deps, withActor } = setup();
    const response = await handleSubmissionRequest(request, deps);
    expect([response.status, await response.json()]).toEqual([status, { status: body }]);
    expect(withActor).not.toHaveBeenCalled();
  });

  it("answers no session cookie with 401 before the database", async () => {
    const { deps, withActor } = setup();
    const response = await handleSubmissionRequest(post(BODY), {
      ...deps,
      sessionToken: undefined,
    });
    expect(response.status).toBe(401);
    expect(withActor).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ["a time from the client (A1)", { ...BODY, requestedAt: "2026-11-01T09:00:00.000Z" }],
    ["a document from the client (B2)", { ...BODY, document: "e30=" }],
    ["a negative revision", { ...BODY, revision: -1 }],
    ["a revision as text", { ...BODY, revision: "2" }],
    ["a fractional revision", { ...BODY, revision: 1.5 }],
    ["an empty document id", { ...BODY, documentId: "" }],
    ["no revision", { documentId: "dokument-1" }],
    ["not JSON", "{"],
  ])("refuses %s as invalid, without the database", async (_name, body) => {
    const { deps, withActor } = setup();
    const response = await handleSubmissionRequest(post(body), deps);
    expect([response.status, await response.json()]).toEqual([422, { status: "invalid" }]);
    expect(withActor).not.toHaveBeenCalled();
  });

  it("tells an ended session (401) apart from a refusal (404), and asks no further", async () => {
    const ended = setup({ actor: null });
    const response = await handleSubmissionRequest(post(BODY), ended.deps);
    expect([response.status, await response.json()]).toEqual([401, { status: "unauthenticated" }]);
    expect(ended.queries).toHaveLength(1);

    const refused = setup({ request: [{ outcome: "unauthorized" }] });
    const other = await handleSubmissionRequest(post(BODY), refused.deps);
    expect([other.status, await other.json()]).toEqual([404, { status: "not_found" }]);
  });

  it.each<[unknown, number, Record<string, unknown>]>([
    [
      { outcome: "stale_revision", revision: "3" },
      409,
      { status: "stale_revision", currentRevision: 3 },
    ],
    [
      { outcome: "existing", submission_request_id: REQUEST_ID, revision: "1" },
      409,
      { status: "already_requested", revision: 1 },
    ],
    [
      { outcome: "existing", submission_request_id: REQUEST_ID, revision: "3" },
      409,
      { status: "already_requested", revision: 3 },
    ],
    [
      { outcome: "existing", submission_request_id: REQUEST_ID, revision: null },
      503,
      { status: "unavailable", stage: "request" },
    ],
    [
      { outcome: "existing", submission_request_id: REQUEST_ID, revision: "0" },
      503,
      { status: "unavailable", stage: "request" },
    ],
    [{ outcome: "not_acknowledged" }, 409, { status: "not_acknowledged" }],
    [{ outcome: "not_open" }, 409, { status: "not_open" }],
    [{ outcome: "no_evidence" }, 409, { status: "blocked", reason: "no_evidence" }],
    [{ outcome: "invalid" }, 422, { status: "invalid" }],
    [{ outcome: "later" }, 503, { status: "unavailable", stage: "request" }],
  ])("maps the request outcome %o, writing nothing more", async (row, status, body) => {
    const { deps, queries, log } = setup({ request: [row] });
    const response = await handleSubmissionRequest(post(BODY), deps);
    expect([response.status, await response.json()]).toEqual([status, body]);
    expect(queries.some((text) => /record_(requested_)?submission/.test(text))).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toContain("dokument-1");
  });

  it("R-203: a first request and retries record the submission while the record is unreadable, and sign nothing", async () => {
    const row = { outcome: "requested", submission_request_id: REQUEST_ID, revision: "2" };
    const record = vi
      .fn<() => unknown[]>()
      .mockImplementationOnce(() => {
        throw new Error("offline");
      })
      .mockReturnValueOnce([{ outcome: "found", segment_count: 1, segments: [] }])
      .mockReturnValueOnce([{ outcome: "unavailable" }]);
    const { deps, queries, log } = setup({
      request: [row],
      record,
      recorded: [{ outcome: "recorded", submission_id: REQUEST_ID }],
    });
    const sign = vi.fn(signer.sign);
    for (const outcome of ["requested", "existing", "existing"]) {
      row.outcome = outcome;
      const response = await handleSubmissionRequest(post(BODY), {
        ...deps,
        signer: { ...signer, sign },
      });
      expect([response.status, await response.json()]).toEqual([
        503,
        { status: "unavailable", stage: "signing" },
      ]);
    }
    expect(record).toHaveBeenCalledTimes(3);
    expect(queries.filter((sql) => sql.includes("record_requested_submission"))).toHaveLength(3);
    expect(sign).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("offline");
  });

  it("takes revision 0 to the database, which blocks a work with nothing saved as no_evidence", async () => {
    const { deps, queries } = setup({ request: [{ outcome: "no_evidence" }] });
    const response = await handleSubmissionRequest(post({ ...BODY, revision: 0 }), deps);
    expect([response.status, await response.json()]).toEqual([
      409,
      { status: "blocked", reason: "no_evidence" },
    ]);
    expect(queries.some((text) => text.includes("request_submission"))).toBe(true);
  });

  it.each<[SubmissionOutcome, number, Record<string, unknown>]>([
    [
      { status: "blocked", reason: "record_mismatch" },
      409,
      { status: "blocked", reason: "record_mismatch" },
    ],
    [
      { status: "already_requested", revision: 2 },
      409,
      { status: "already_requested", revision: 2 },
    ],
    [
      { status: "blocked", reason: "segment_unsigned" },
      409,
      { status: "blocked", reason: "segment_unsigned" },
    ],
    [
      { status: "blocked", reason: "record_discontinuous" },
      409,
      { status: "blocked", reason: "record_discontinuous" },
    ],
    [
      { status: "unavailable", stage: "verification", code: "x" },
      503,
      { status: "unavailable", stage: "verification" },
    ],
    [
      { status: "unavailable", stage: "signing", code: "signing" },
      503,
      { status: "unavailable", stage: "signing" },
    ],
    [{ status: "not_found" }, 404, { status: "not_found" }],
    [{ status: "unauthenticated" }, 401, { status: "unauthenticated" }],
    [{ status: "unknown" } as never, 503, { status: "unavailable", stage: "submission" }],
  ])(
    "puts %o on the wire without a code, and an unknown status never as a success",
    async (outcome, status, body) => {
      const response = submissionResponse(outcome);
      expect([response.status, await response.json()]).toEqual([status, body]);
      expect(response.headers.get("cache-control")).toBe("no-store");
      if (status === 503) expect(response.headers.get("retry-after")).toBe("5");
    },
  );
});

// PIL-K-IZJAVA-SRV (review point 5 on #646): this entry goes through the same
// submitWork, so the database's refusal of a request without the required
// declaration (ZD428) is 409 declaration_required here too, never a pass and
// never a retry; any other failure stays 503 request.
describe("a request the database refuses for a missing declaration", () => {
  function refusing(error: unknown) {
    const { deps, queries } = setup();
    const withActor = async (
      _token: string | null,
      fn: (tx: ActorTransaction) => Promise<unknown>,
    ) =>
      fn({
        async query(text) {
          queries.push(text);
          if (text.includes("request_submission")) throw error;
          return {
            rows: [{ user_id: "00000000-0000-4000-8000-0000000000e1" }] as never[],
            rowCount: 1,
          };
        },
      });
    return { deps: { ...deps, withActor: withActor as unknown as WithActor }, queries };
  }

  it("ZD428 is 409 declaration_required and nothing is recorded", async () => {
    const { deps, queries } = refusing(
      Object.assign(new Error("declaration_required"), { code: "ZD428" }),
    );
    const response = await handleSubmissionRequest(post(BODY), deps);
    expect([response.status, await response.json()]).toEqual([
      409,
      { status: "declaration_required" },
    ]);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(queries.some((text) => /record_(requested_)?submission/.test(text))).toBe(false);
  });

  it("another database error stays 503 request", async () => {
    const { deps } = refusing(Object.assign(new Error("izmišljeno"), { code: "57014" }));
    const response = await handleSubmissionRequest(post(BODY), deps);
    expect([response.status, await response.json()]).toEqual([
      503,
      { status: "unavailable", stage: "request" },
    ]);
  });

  it("the closed mapping names declaration_required", async () => {
    const response = submissionResponse({ status: "declaration_required" });
    expect([response.status, await response.json()]).toEqual([
      409,
      { status: "declaration_required" },
    ]);
  });
});
