// R-203: the receipt of the own submission whose record was not confirmed. Who asks
// comes only from the token inside withActor; another's assignment is not_found; a text
// that is not the canonical payload of its digest is ROW_MALFORMED. Every token and id
// below is invented; the receipt is the published example.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../domain/index.ts";

import {
  MY_SUBMISSION_STATE_DATABASE_ERROR,
  MY_SUBMISSION_STATE_NOT_FOUND,
  MY_SUBMISSION_STATE_ROW_MALFORMED,
  MY_SUBMISSION_STATE_UNAUTHENTICATED,
} from "./my-submission-state.ts";
import { createMyUnconfirmedSubmissionReceiptReader } from "./my-unconfirmed-submission-receipt.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token-potvrde-v4-".padEnd(43, "0");
const A = "00000000-0000-4000-8000-0000000000a1";
const receipt = JSON.parse(
  readFileSync(
    new URL(
      "../contracts/vectors/student.submission-unconfirmed-receipt.get.json",
      import.meta.url,
    ),
    "utf8",
  ),
).vectors[0].response.body.receipt;
const text = canonicalizeJcs(receipt.payload);

const columns = (
  outcome: unknown,
  payload: unknown = null,
  digest: unknown = null,
  signature: unknown = null,
) =>
  Object.fromEntries([
    ["outcome", outcome],
    ["receipt_payload", payload],
    ["payload_digest_sha256", digest],
    ["signature", signature],
  ]);
const row = (payload: unknown = text, digest: unknown = receipt.payloadDigestSha256) =>
  columns("found", payload, digest, receipt.signature);

function reader(answer: unknown) {
  const asked: unknown[][] = [];
  const withActor = (async (token, fn) => {
    const tx: ActorTransaction = {
      async query(_sql, values) {
        asked.push([token, values]);
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createMyUnconfirmedSubmissionReceiptReader(withActor), asked };
}
const refused = (error: unknown) => ({ ok: false, error });

describe("createMyUnconfirmedSubmissionReceiptReader", () => {
  it("refuses a missing or malformed token and a malformed id without a query", async () => {
    const { port, asked } = reader([row()]);
    expect(await port.read(undefined, A)).toEqual(refused(MY_SUBMISSION_STATE_UNAUTHENTICATED));
    expect(await port.read("kratak", A)).toEqual(refused(MY_SUBMISSION_STATE_UNAUTHENTICATED));
    expect(await port.read(TOKEN, "nije-uuid")).toEqual(refused(MY_SUBMISSION_STATE_NOT_FOUND));
    expect(asked).toEqual([]);
  });

  it("gives the receipt, or null when there is none of this kind", async () => {
    const { port, asked } = reader([row()]);
    expect(await port.read(TOKEN, A)).toEqual({ ok: true, value: receipt });
    expect(asked).toEqual([[TOKEN, [A]]]);
    expect(await reader([columns("found")]).port.read(TOKEN, A)).toEqual({ ok: true, value: null });
  });

  it("maps not_found, a session error and any other error", async () => {
    expect(await reader([columns("not_found")]).port.read(TOKEN, A)).toEqual(
      refused(MY_SUBMISSION_STATE_NOT_FOUND),
    );
    const failing = (code: string) => reader(Object.assign(new Error("x"), { code })).port;
    expect(await failing("ZD401").read(TOKEN, A)).toEqual(
      refused(MY_SUBMISSION_STATE_UNAUTHENTICATED),
    );
    expect(await failing("ZD403").read(TOKEN, A)).toEqual(
      refused(MY_SUBMISSION_STATE_DATABASE_ERROR),
    );
  });

  it.each([
    ["no row", []],
    ["two rows", [row(), row()]],
    ["an unknown outcome", [columns("other")]],
    ["a receipt on not_found", [{ ...row(), outcome: "not_found" }]],
    ["a missing column", [{ outcome: "found" }]],
    ["a receipt without its signature", [columns("found", text, receipt.payloadDigestSha256)]],
    ["a text that is not JSON", [row("{")]],
    ["another digest", [row(text, "0".repeat(64))]],
    ["a text that is not canonical", [row(` ${text}`)]],
    ["another revision under the same digest", [row(text.replace('"revision":7', '"revision":8'))]],
    ["a receipt of another kind", [row(text.replace("receipt-v4", "receipt-v2"))]],
  ])("is ROW_MALFORMED for %s", async (_name, rows) => {
    expect(await reader(rows).port.read(TOKEN, A)).toEqual(
      refused(MY_SUBMISSION_STATE_ROW_MALFORMED),
    );
  });
});
