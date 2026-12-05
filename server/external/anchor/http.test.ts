import { describe, expect, it, vi } from "vitest";

import {
  addCheckpointBody,
  decimalSize,
  createNotePublisher,
  createWitnessClient,
  MAX_WITNESS_RESPONSE_BYTES,
  type AnchorFetch,
  type AnchorHttpDeps,
} from "./http.ts";

type Call = { url: string; init: RequestInit };

const WITNESSES = [
  { name: "witness-1.invalid", vkey: "witness-1.invalid+aa+bb", url: "https://witness.invalid/w1" },
  { name: "witness-2.invalid", vkey: "witness-2.invalid+cc+dd", url: "https://witness.invalid/w2" },
];
const PUBLISH_URL = "https://anchor.invalid/checkpoints";
const NOTE = "anchor.invalid/log\n5\nhashhash\n\n— signer sig\n";
const PROOF = [new Uint8Array([1, 2, 3]), new Uint8Array(32).fill(255)];

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
const live = (): AbortSignal => new AbortController().signal;

/** A fake fetch that records calls and answers from a queue (the last one repeats). */
function fake(...answers: (Response | Error)[]): { fetch: AnchorFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: AnchorFetch = (url, init) => {
    calls.push({ url, init });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { fetch, calls };
}
const text = (body: string, status = 200): Response => new Response(body, { status });
const empty = (status: number): Response => new Response(null, { status });
const headersOf = (call: Call | undefined): Record<string, string> =>
  (call?.init.headers ?? {}) as Record<string, string>;

const witnessInput = (over: Partial<{ witness: string; oldSize: number }> = {}) => ({
  witness: "witness-1.invalid",
  oldSize: 4,
  proof: PROOF,
  note: NOTE,
  ...over,
});

describe("addCheckpointBody", () => {
  it("is old N, one base64 line per proof hash, an empty line, the note", () => {
    const b64 = PROOF.map((h) => Buffer.from(h).toString("base64"));
    expect(addCheckpointBody(4, PROOF, NOTE)).toBe(`old 4\n${b64[0]}\n${b64[1]}\n\n${NOTE}`);
  });

  it("has an empty line right after the size for an empty proof", () => {
    expect(addCheckpointBody(0, [], "note")).toBe("old 0\n\nnote");
  });
});

describe("createWitnessClient", () => {
  const client = (f: AnchorFetch, extra: Partial<AnchorHttpDeps> = {}) =>
    createWitnessClient(WITNESSES, { fetch: f, ...extra });

  it("posts the add-checkpoint body to the witness without following redirects", async () => {
    const { fetch, calls } = fake(text("— witness cosig\n"));
    const answer = await client(fetch)(witnessInput(), live());
    expect(answer).toEqual({ status: "cosigned", body: utf8("— witness cosig\n") });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://witness.invalid/w1/add-checkpoint");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.init.body).toBe(addCheckpointBody(4, PROOF, NOTE));
  });

  it("asks the witness of the given name", async () => {
    const { fetch, calls } = fake(text("ok"));
    await client(fetch)(witnessInput({ witness: "witness-2.invalid" }), live());
    expect(calls[0]?.url).toBe("https://witness.invalid/w2/add-checkpoint");
  });

  it("does not ask a witness outside the configuration", async () => {
    const { fetch, calls } = fake(text("ok"));
    const answer = await client(fetch)(witnessInput({ witness: "other.invalid" }), live());
    expect(answer).toEqual({ status: "failed", code: "witness_not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("refuses an invalid old size without a request", async () => {
    const { fetch, calls } = fake(text("ok"));
    for (const oldSize of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      const answer = await client(fetch)(witnessInput({ oldSize }), live());
      expect(answer).toEqual({ status: "failed", code: "witness_request_invalid" });
    }
    expect(calls).toHaveLength(0);
  });

  it("reads a conflict size from a 409", async () => {
    const { fetch } = fake(text("12\n", 409));
    expect(await client(fetch)(witnessInput(), live())).toEqual({ status: "conflict", size: 12 });
  });

  it("reads a conflict size without the newline, and zero", async () => {
    expect(await client(fake(text("0", 409)).fetch)(witnessInput(), live())).toEqual({
      status: "conflict",
      size: 0,
    });
  });

  const garbage = ["", "abc\n", "-1\n", "012\n", "1 2\n", "12\n\n", "1".repeat(17), "1".repeat(40)];
  it.each(garbage)("answers witness_conflict_invalid for a 409 body %j", async (body) => {
    const { fetch } = fake(text(body, 409));
    expect(await client(fetch)(witnessInput(), live())).toEqual({
      status: "failed",
      code: "witness_conflict_invalid",
    });
  });

  const statuses: [number, string][] = [
    [400, "witness_request_rejected"],
    [403, "witness_key_unknown"],
    [404, "witness_log_unknown"],
    [422, "witness_proof_rejected"],
    [500, "witness_http_error"],
    [502, "witness_http_error"],
    [418, "witness_http_error"],
  ];
  it.each(statuses)("maps status %i to %s", async (status, code) => {
    const { fetch } = fake(text("detail that must not leak", status));
    const answer = await client(fetch)(witnessInput(), live());
    expect(answer).toEqual({ status: "failed", code });
  });

  it("answers witness_unreachable when fetch throws", async () => {
    const { fetch } = fake(new TypeError("connect refused to secret.invalid"));
    const answer = await client(fetch)(witnessInput(), live());
    expect(answer).toEqual({ status: "failed", code: "witness_unreachable" });
    expect(JSON.stringify(answer)).not.toContain("secret.invalid");
  });

  it("answers witness_timeout when the request's own limit fires", async () => {
    const controller = new AbortController();
    const hanging: AnchorFetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const timeout = vi.fn(() => controller.signal);
    const pending = client(hanging, { timeout, timeoutMs: 123 })(witnessInput(), live());
    controller.abort();
    expect(await pending).toEqual({ status: "failed", code: "witness_timeout" });
    expect(timeout).toHaveBeenCalledWith(123);
  });

  it("answers witness_timeout for an already aborted limit signal", async () => {
    const rejecting: AnchorFetch = (_url, init) =>
      init.signal?.aborted ? Promise.reject(new Error("aborted")) : Promise.resolve(text("ok"));
    const answer = await client(rejecting, { timeout: () => AbortSignal.abort() })(
      witnessInput(),
      live(),
    );
    expect(answer).toEqual({ status: "failed", code: "witness_timeout" });
  });

  it("answers aborted when the job signal is already aborted, without fetch", async () => {
    const { fetch, calls } = fake(text("ok"));
    const answer = await client(fetch)(witnessInput(), AbortSignal.abort());
    expect(answer).toEqual({ status: "failed", code: "aborted" });
    expect(calls).toHaveLength(0);
  });

  it("answers aborted when the job signal fires during the request", async () => {
    const controller = new AbortController();
    const hanging: AnchorFetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const pending = client(hanging)(witnessInput(), controller.signal);
    controller.abort();
    expect(await pending).toEqual({ status: "failed", code: "aborted" });
  });

  it("refuses an answer over the byte limit", async () => {
    const { fetch } = fake(text("x".repeat(MAX_WITNESS_RESPONSE_BYTES + 1)));
    expect(await client(fetch)(witnessInput(), live())).toEqual({
      status: "failed",
      code: "witness_answer_too_large",
    });
  });

  it("accepts an answer exactly at the byte limit", async () => {
    const body = "x".repeat(MAX_WITNESS_RESPONSE_BYTES);
    const { fetch } = fake(text(body));
    expect(await client(fetch)(witnessInput(), live())).toEqual({
      status: "cosigned",
      body: utf8(body),
    });
  });

  it("counts bytes, not characters", async () => {
    const body = "é".repeat(MAX_WITNESS_RESPONSE_BYTES / 2 + 1);
    const { fetch } = fake(text(body));
    expect(await client(fetch)(witnessInput(), live())).toEqual({
      status: "failed",
      code: "witness_answer_too_large",
    });
  });

  it("gives the bytes exactly as received, also when they are not UTF-8 (evidence refuses them)", async () => {
    const bad = new Response(new Uint8Array([0xff, 0xfe, 0x41]), { status: 200 });
    const { fetch } = fake(bad);
    expect(await client(fetch)(witnessInput(), live())).toEqual({
      status: "cosigned",
      body: new Uint8Array([0xff, 0xfe, 0x41]),
    });
  });

  it("accepts an empty 200 body", async () => {
    const { fetch } = fake(empty(200));
    expect(await client(fetch)(witnessInput(), live())).toEqual({
      status: "cosigned",
      body: new Uint8Array(0),
    });
  });
});

describe("createNotePublisher", () => {
  const DAY = "2026-12-05";
  const publisher = (token: string | null, f: AnchorFetch, extra: Partial<AnchorHttpDeps> = {}) =>
    createNotePublisher({ publishUrl: PUBLISH_URL, publishToken: token }, { fetch: f, ...extra });

  it("puts the note create-only at <publishUrl>/<day>.checkpoint", async () => {
    const { fetch, calls } = fake(empty(201));
    const answer = await publisher("tok-123", fetch)({ day: DAY, note: NOTE }, live());
    expect(answer).toEqual({ status: "published" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${PUBLISH_URL}/${DAY}.checkpoint`);
    expect(calls[0]?.init.method).toBe("PUT");
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.body).toBe(NOTE);
    expect(headersOf(calls[0])["if-none-match"]).toBe("*");
    expect(headersOf(calls[0]).authorization).toBe("Bearer tok-123");
  });

  it("sends no authorization header without a token", async () => {
    const { fetch, calls } = fake(empty(201));
    await publisher(null, fetch)({ day: DAY, note: NOTE }, live());
    expect(Object.keys(headersOf(calls[0]))).not.toContain("authorization");
    expect(headersOf(calls[0])["if-none-match"]).toBe("*");
  });

  it.each([200, 201, 204])("answers published for %i", async (status) => {
    const { fetch } = fake(empty(status));
    expect(await publisher(null, fetch)({ day: DAY, note: NOTE }, live())).toEqual({
      status: "published",
    });
  });

  it.each([401, 403])("answers publisher_unauthorized for %i", async (status) => {
    const { fetch } = fake(empty(status));
    expect(await publisher("t", fetch)({ day: DAY, note: NOTE }, live())).toEqual({
      status: "failed",
      code: "publisher_unauthorized",
    });
  });

  it.each([400, 404, 500, 503, 301])("answers publisher_http_error for %i", async (status) => {
    const { fetch } = fake(empty(status));
    expect(await publisher("t", fetch)({ day: DAY, note: NOTE }, live())).toEqual({
      status: "failed",
      code: "publisher_http_error",
    });
  });

  it("reads back the held note after a 412", async () => {
    const held = "held note\n";
    const { fetch, calls } = fake(empty(412), text(held));
    const answer = await publisher("tok", fetch)({ day: DAY, note: NOTE }, live());
    expect(answer).toEqual({ status: "existing", note: utf8(held) });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe(`${PUBLISH_URL}/${DAY}.checkpoint`);
    expect(calls[1]?.init.method).toBe("GET");
    expect(calls[1]?.init.redirect).toBe("error");
    expect(headersOf(calls[1]).authorization).toBe("Bearer tok");
    expect(calls[1]?.init.body).toBeUndefined();
  });

  it("does not send authorization on the read-back without a token", async () => {
    const { fetch, calls } = fake(empty(412), text("held"));
    await publisher(null, fetch)({ day: DAY, note: NOTE }, live());
    expect(Object.keys(headersOf(calls[1]))).not.toContain("authorization");
  });

  it("answers publisher_read_failed when the read-back is 404", async () => {
    const { fetch } = fake(empty(412), empty(404));
    expect(await publisher(null, fetch)({ day: DAY, note: NOTE }, live())).toEqual({
      status: "failed",
      code: "publisher_read_failed",
    });
  });

  it("answers publisher_read_failed when the held note is too large", async () => {
    const { fetch } = fake(empty(412), text("x".repeat(64 * 1024 + 1)));
    expect(await publisher(null, fetch)({ day: DAY, note: NOTE }, live())).toEqual({
      status: "failed",
      code: "publisher_read_failed",
    });
  });

  it("answers the failure code when the read-back is unreachable", async () => {
    const { fetch } = fake(empty(412), new Error("down"));
    expect(await publisher(null, fetch)({ day: DAY, note: NOTE }, live())).toEqual({
      status: "failed",
      code: "publisher_unreachable",
    });
  });

  const days = [
    "",
    "2026-1-05",
    "2026-12-05\n",
    "../2026-12-05",
    "2026-12-05/x",
    "20261205",
    "abcd-ef-gh",
  ];
  it.each(days)("refuses the day %j without a request", async (day) => {
    const { fetch, calls } = fake(empty(201));
    expect(await publisher(null, fetch)({ day, note: NOTE }, live())).toEqual({
      status: "failed",
      code: "publisher_request_invalid",
    });
    expect(calls).toHaveLength(0);
  });

  it("answers publisher_unreachable when fetch throws, without leaking the message", async () => {
    const { fetch } = fake(new Error("boom tok-secret"));
    const answer = await publisher("tok-secret", fetch)({ day: DAY, note: NOTE }, live());
    expect(answer).toEqual({ status: "failed", code: "publisher_unreachable" });
    expect(JSON.stringify(answer)).not.toContain("tok-secret");
  });

  it("answers publisher_timeout when the limit fires", async () => {
    const rejecting: AnchorFetch = (_url, init) =>
      init.signal?.aborted ? Promise.reject(new Error("aborted")) : Promise.resolve(empty(201));
    const answer = await publisher(null, rejecting, { timeout: () => AbortSignal.abort() })(
      { day: DAY, note: NOTE },
      live(),
    );
    expect(answer).toEqual({ status: "failed", code: "publisher_timeout" });
  });

  it("answers aborted for an aborted job signal, without fetch", async () => {
    const { fetch, calls } = fake(empty(201));
    const answer = await publisher(null, fetch)({ day: DAY, note: NOTE }, AbortSignal.abort());
    expect(answer).toEqual({ status: "failed", code: "aborted" });
    expect(calls).toHaveLength(0);
  });
});

describe("decimalSize", () => {
  it("reads ASCII decimal digits with an optional final LF", () => {
    expect(decimalSize(utf8("0"))).toBe(0);
    expect(decimalSize(utf8("12\n"))).toBe(12);
    expect(decimalSize(utf8("9007199254740991"))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("refuses anything else", () => {
    for (const bad of [
      "",
      "\n",
      "01",
      "1 ",
      " 1",
      "-1",
      "1\n\n",
      "1e3",
      "12345678901234567",
      "9007199254740992",
    ])
      expect(decimalSize(utf8(bad)), JSON.stringify(bad)).toBeNull();
  });
});
