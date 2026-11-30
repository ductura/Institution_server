// FUN-ASISTENT-POVRATNA-SRV (Daniel 29. 11. 2026., FUN2-P4 to P7): the route
// student.practice-feedback.post on a real server with the real pipeline,
// over fakes of the database ports and the real synthetic adapter, never a
// real provider. Every id, token and text is invented.
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type {
  AssistantRefusal,
  AssistantRejectReason,
  AssistantRequests,
  BeginRequestInput,
  PracticeFeedbackAvailability,
} from "../../database/index.ts";
import {
  createSyntheticAssistant,
  type AssistantPort,
  type SyntheticBranch,
} from "../../external/assistant/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import {
  createPracticeFeedbackRoutes,
  createPracticeFeedbackRoutesFor,
  parseAssistantProviderConfig,
  type PracticeNoticeReader,
} from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "izmisljeni-token-studenta-00000000000000001";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000003a1";
const KEY = "00000000-0000-4000-8000-0000000003b1";
const PATH = `/api/v1/student/assignments/${ASSIGNMENT}/practice-feedback`;
const PARAGRAPH = "Izmišljeni odlomak vježbe o mlinovima na izmišljenoj rijeci.";
const ANSWER = "Izmišljena povratna informacija: teza je jasna, drugoj rečenici treba primjer.";
const SCHEMA = ROUTES.find((r) => r.id === "student.practice-feedback.post")!.responses[0]!.body!;

const CONFIG = (() => {
  const parsed = parseAssistantProviderConfig({
    configVersion: "test-config-1",
    provider: {
      providerId: "provider-test-a",
      modelId: "model-test-1",
      headquarters: "HR",
      modelDeveloperHeadquarters: "HR",
      processingCountries: ["HR"],
    },
  });
  if (!parsed.ok) throw new Error("test configuration not loaded");
  return parsed.config;
})();

type Calls = { name: string; args: unknown[] }[];

/** A fake of the request ledger: begin reserves, the rest settles; every call recorded. */
function fakeRequests(
  options: {
    reject?: AssistantRejectReason;
    refuse?: AssistantRefusal["status"];
    down?: boolean;
  } = {},
) {
  const calls: Calls = [];
  const begun = new Map<string, { input: BeginRequestInput; text: string | null }>();
  const requests: AssistantRequests = {
    async begin(token, input) {
      calls.push({ name: "begin", args: [token, input] });
      if (options.down) throw new Error("izmišljena greška baze");
      if (options.refuse !== undefined) return { status: options.refuse } as AssistantRefusal;
      const earlier = begun.get(input.idempotencyKey);
      const base = {
        status: "ok" as const,
        requestId: "00000000-0000-4000-8000-0000000003d1",
        conversationId: "00000000-0000-4000-8000-0000000003c1",
        tools: [],
      };
      if (earlier !== undefined) {
        if (JSON.stringify(earlier.input) !== JSON.stringify(input))
          return { status: "idempotency_conflict" };
        return {
          ...base,
          state: "completed" as const,
          reason: null,
          replayed: true,
          response:
            earlier.text === null
              ? null
              : { id: "00000000-0000-4000-8000-0000000003d2", text: earlier.text },
        };
      }
      begun.set(input.idempotencyKey, { input, text: null });
      if (options.reject !== undefined) {
        return {
          ...base,
          conversationId: null,
          state: "rejected",
          reason: options.reject,
          replayed: false,
          response: null,
        };
      }
      return { ...base, state: "reserved", reason: null, replayed: false, response: null };
    },
    async markSent(token, requestId) {
      calls.push({ name: "markSent", args: [token, requestId] });
      return { status: "ok", state: "sent", reason: null };
    },
    async complete(token, requestId, response, actualMicro) {
      calls.push({ name: "complete", args: [token, requestId, response, actualMicro] });
      for (const row of begun.values()) row.text = response;
      return {
        status: "ok",
        state: "completed",
        accepted: true,
        responseId: "00000000-0000-4000-8000-0000000003d2",
      };
    },
    async fail(token, requestId, actualMicro) {
      calls.push({ name: "fail", args: [token, requestId, actualMicro] });
      return { status: "ok", state: "provider_failed", accepted: true };
    },
    async markOutcomeUnknown(token, requestId) {
      calls.push({ name: "markOutcomeUnknown", args: [token, requestId] });
      return { status: "ok", state: "outcome_unknown" };
    },
    async readConversation() {
      throw new Error("not used");
    },
    async publishCostConfig() {
      throw new Error("not used");
    },
  };
  return { requests, calls };
}

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Setup = {
  open?: PracticeFeedbackAvailability | "throw";
  notice?: Awaited<ReturnType<PracticeNoticeReader>>;
  port?: AssistantPort | null;
  ledger?: ReturnType<typeof fakeRequests>;
};

async function start(setup: Setup = {}) {
  const ledger = setup.ledger ?? fakeRequests();
  const port =
    setup.port === undefined
      ? createSyntheticAssistant({ branch: "success", actualMicro: 7n, text: ANSWER })
      : setup.port;
  const reads: string[] = [];
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createPracticeFeedbackRoutes({
      requests: ledger.requests,
      practice: {
        async available(token, assignmentId) {
          reads.push(`practice:${token}:${assignmentId}`);
          if (setup.open === "throw") throw new Error("izmišljena greška baze");
          return token === STUDENT
            ? (setup.open ?? { status: "read", available: true })
            : { status: "unauthorized" };
        },
      },
      notice: async (token, assignmentId) => {
        reads.push(`notice:${token}:${assignmentId}`);
        return (
          setup.notice ?? {
            status: "ok",
            rules: { aiPolicy: "partially_allowed", aiPurposes: ["proofreading"] },
            catalogVersion: 2,
          }
        );
      },
      provider: port === null ? null : { config: CONFIG, port },
    }),
  });
  return { ...ledger, port, reads, base: `http://127.0.0.1:${running.port}` };
}

function post(
  base: string,
  options: {
    path?: string;
    body?: string;
    key?: string | null;
    token?: string;
    type?: string;
  } = {},
) {
  const headers: Record<string, string> = {
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": options.type ?? "application/json",
    cookie: `__Host-ductus_session=${options.token ?? STUDENT}`,
  };
  const key = options.key === undefined ? KEY : options.key;
  if (key !== null) headers["idempotency-key"] = key;
  return fetch(`${base}${options.path ?? PATH}`, {
    method: "POST",
    headers,
    body: options.body ?? JSON.stringify({ paragraph: PARAGRAPH }),
  });
}

async function problem(got: Response) {
  return { status: got.status, code: ((await got.json()) as { code: string }).code };
}

describe("student.practice-feedback.post", () => {
  it("records the request with the practice purpose and answers one paragraph of feedback", async () => {
    const run = await start();
    const got = await post(run.base);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    const body = await got.json();
    expect(Value.Check(SCHEMA, body)).toBe(true);
    expect(body).toEqual({
      outcome: "completed",
      requestId: "00000000-0000-4000-8000-0000000003d1",
      conversationId: "00000000-0000-4000-8000-0000000003c1",
      response: { id: "00000000-0000-4000-8000-0000000003d2", text: ANSWER },
    });
    // P7: through begin_request like every request; the purpose and the
    // catalogue version come from the server, never from the body.
    expect(run.calls.map((c) => c.name)).toEqual(["begin", "markSent", "complete"]);
    expect(run.calls[0]!.args[1]).toEqual({
      idempotencyKey: KEY,
      assignmentId: ASSIGNMENT,
      conversationId: null,
      purposeCatalogVersion: 2,
      purposeKey: "practice_feedback",
      paragraph: PARAGRAPH,
      providerId: "provider-test-a",
      modelId: "model-test-1",
      configVersion: "test-config-1",
      offeredTools: [],
    });
    expect(run.calls[2]!.args.slice(2)).toEqual([ANSWER, 7n]);
    // One call of the one provider, with the feedback instructions and no tool.
    const calls = (run.port as ReturnType<typeof createSyntheticAssistant>).calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.purposeKey).toBe("practice_feedback");
    expect(calls[0]!.instructions).toContain("Purpose: feedback on a practice assignment.");
    expect(calls[0]!.instructions).toContain("in exactly one paragraph");
    expect(calls[0]!.tools).toEqual([]);
    expect(calls[0]!.data).toEqual([{ kind: "paragraph", text: PARAGRAPH, truncated: false }]);
    // Nothing of identity reaches the provider.
    for (const secret of [STUDENT, ASSIGNMENT, KEY]) {
      expect(JSON.stringify(calls)).not.toContain(secret);
    }
  });

  it("the same key replays the response without a second provider call", async () => {
    const run = await start();
    const first = await (await post(run.base)).json();
    const again = await post(run.base);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect((run.port as ReturnType<typeof createSyntheticAssistant>).calls).toHaveLength(1);
    const other = await post(run.base, { body: JSON.stringify({ paragraph: "Drugi odlomak." }) });
    expect(await other.json()).toEqual({
      outcome: "idempotency_conflict",
      requestId: null,
      conversationId: null,
    });
  });

  it("lower-cases the assignment id and the key", async () => {
    const run = await start();
    const got = await post(run.base, {
      path: PATH.replace(ASSIGNMENT, ASSIGNMENT.toUpperCase()),
      key: KEY.toUpperCase(),
    });
    expect(got.status).toBe(200);
    expect(run.calls[0]!.args[1]).toMatchObject({ assignmentId: ASSIGNMENT, idempotencyKey: KEY });
  });

  it("409 practice_feedback_off when the feedback is not open, before any request row", async () => {
    const run = await start({ open: { status: "read", available: false } });
    expect(await problem(await post(run.base))).toEqual({
      status: 409,
      code: "practice_feedback_off",
    });
    expect(run.calls).toEqual([]);
    expect(run.reads).toEqual([`practice:${STUDENT}:${ASSIGNMENT}`]);
  });

  it("409 when the database refuses the purpose in between (switched off), the refusal recorded", async () => {
    const run = await start({ ledger: fakeRequests({ reject: "purpose_not_allowed" }) });
    expect(await problem(await post(run.base))).toEqual({
      status: 409,
      code: "practice_feedback_off",
    });
    expect(run.calls.map((c) => c.name)).toEqual(["begin"]);
    expect((run.port as ReturnType<typeof createSyntheticAssistant>).calls).toHaveLength(0);
  });

  it("403 when begin_request refuses the relation; 401 when it finds no session", async () => {
    const forbidden = await start({ ledger: fakeRequests({ refuse: "forbidden" }) });
    expect(await problem(await post(forbidden.base))).toEqual({ status: 403, code: "forbidden" });
    await running?.close();
    const gone = await start({ ledger: fakeRequests({ refuse: "unauthenticated" }) });
    expect(await problem(await post(gone.base))).toEqual({ status: 401, code: "unauthorized" });
  });

  it("another's, an unknown and a malformed assignment are the same 404, without a row", async () => {
    const run = await start({ open: { status: "not_found" } });
    expect(await problem(await post(run.base))).toEqual({ status: 404, code: "not_found" });
    for (const id of ["nije-uuid", "00000000-0000-4000-8000-0000000003a", `${ASSIGNMENT}x`]) {
      expect(await problem(await post(run.base, { path: PATH.replace(ASSIGNMENT, id) }))).toEqual({
        status: 404,
        code: "not_found",
      });
    }
    expect(run.calls).toEqual([]);
    expect(run.reads).toEqual([`practice:${STUDENT}:${ASSIGNMENT}`]);
  });

  it("503 ai_disabled without a provider, after the session and the relation", async () => {
    const run = await start({ port: null });
    expect(await problem(await post(run.base))).toEqual({ status: 503, code: "ai_disabled" });
    expect(run.calls).toEqual([]);
    expect(await problem(await post(run.base, { token: "x".repeat(43) }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    await running?.close();
    const stranger = await start({ port: null, open: { status: "not_found" } });
    expect(await problem(await post(stranger.base))).toEqual({ status: 404, code: "not_found" });
  });

  it("the production route is off: no provider, ai_disabled", async () => {
    const routes = createPracticeFeedbackRoutesFor({
      withActor: async () => {
        throw Object.assign(new Error("izmišljeno"), { code: "ZD401" });
      },
    });
    // FUN-ASISTENT-POVRATNA-SRV2 mounts the teacher's switch with it.
    expect(routes.map((r) => r.contract.id)).toEqual([
      "student.practice-feedback.post",
      "teacher.practice-feedback.get",
      "teacher.practice-feedback.put",
    ]);
  });

  it("refuses a body outside {paragraph} with 422 and a bad key with 428, before the database", async () => {
    const run = await start();
    for (const body of [
      "{}",
      "[]",
      "null",
      '{"paragraph":',
      JSON.stringify({ paragraph: "" }),
      JSON.stringify({ paragraph: "   " }),
      JSON.stringify({ paragraph: 5 }),
      JSON.stringify({ paragraph: "a\u0007b" }),
      JSON.stringify({ paragraph: "a‮b" }),
      JSON.stringify({ paragraph: "x".repeat(5001) }),
      JSON.stringify({ paragraph: PARAGRAPH, assignmentId: ASSIGNMENT }),
      JSON.stringify({ paragraph: PARAGRAPH, purposeKey: "proofreading" }),
      JSON.stringify({ paragraph: PARAGRAPH, provider: "provider-test-b" }),
    ]) {
      expect(await problem(await post(run.base, { body })), body.slice(0, 40)).toEqual({
        status: 422,
        code: "invalid_input",
      });
    }
    for (const key of [null, "", "nije-uuid", `${KEY},${KEY}`]) {
      expect(await problem(await post(run.base, { key }))).toEqual({
        status: 428,
        code: "precondition_required",
      });
    }
    expect(await problem(await post(run.base, { type: "text/plain" }))).toEqual({
      status: 415,
      code: "unsupported_media_type",
    });
    expect(run.calls).toEqual([]);
    expect(run.reads).toEqual([]);
  });

  it("401 without a session, before anything is read", async () => {
    const run = await start();
    const got = await fetch(`${run.base}${PATH}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "idempotency-key": KEY,
      },
      body: JSON.stringify({ paragraph: PARAGRAPH }),
    });
    expect(got.status).toBe(401);
    expect(run.reads).toEqual([]);
  });

  it("each provider outcome keeps the closed answer", async () => {
    const cases: [SyntheticBranch, string][] = [
      [{ branch: "provider_error", actualMicro: 2n }, "provider_failed"],
      [{ branch: "timeout" }, "request_outcome_unknown"],
    ];
    for (const [branch, outcome] of cases) {
      const run = await start({ port: createSyntheticAssistant(branch) });
      const got = await post(run.base);
      expect(got.status).toBe(200);
      const body = await got.json();
      expect(Value.Check(SCHEMA, body)).toBe(true);
      expect((body as { outcome: string }).outcome).toBe(outcome);
      await running?.close();
      running = undefined;
    }
    const over = await start({ ledger: fakeRequests({ reject: "budget_exceeded" }) });
    expect(await (await post(over.base)).json()).toMatchObject({ outcome: "budget_exceeded" });
  });

  it("503 for a database it cannot vouch for and a notice it cannot read", async () => {
    const thrown = await start({ open: "throw" });
    expect(await problem(await post(thrown.base))).toEqual({ status: 503, code: "unavailable" });
    await running?.close();
    const unread = await start({ notice: { status: "unavailable" } });
    expect(await problem(await post(unread.base))).toEqual({ status: 503, code: "unavailable" });
    expect(unread.calls).toEqual([]);
    await running?.close();
    const down = await start({ ledger: fakeRequests({ down: true }) });
    expect(await problem(await post(down.base))).toEqual({ status: 503, code: "unavailable" });
    await running?.close();
    const odd = await start({
      notice: {
        status: "ok",
        rules: { aiPolicy: "encouraged", aiPurposes: [] },
        catalogVersion: 9,
      },
    });
    expect(await problem(await post(odd.base))).toEqual({ status: 503, code: "unavailable" });
    expect(odd.calls).toEqual([]);
  });

  it("the notice's 404 and 401 pass through", async () => {
    const gone = await start({ notice: { status: "not_found" } });
    expect(await problem(await post(gone.base))).toEqual({ status: 404, code: "not_found" });
    await running?.close();
    const expired = await start({ notice: { status: "unauthenticated" } });
    expect(await problem(await post(expired.base))).toEqual({ status: 401, code: "unauthorized" });
  });
});
