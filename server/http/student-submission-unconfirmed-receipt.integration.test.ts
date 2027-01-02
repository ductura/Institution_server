// R-203: GET
// /api/v1/student/assignments/{assignmentId}/submission/unconfirmed-receipt over a
// fake port. Identity comes only from the session cookie; another's, an unknown
// or a malformed assignment is the same 404. Every id and token is invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MY_SUBMISSION_STATE_DATABASE_ERROR,
  MY_SUBMISSION_STATE_NOT_FOUND,
  type MyUnconfirmedSubmissionReceiptReader,
} from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { startServer, type Running } from "./start.ts";
import { createStudentUnconfirmedReceiptRoute } from "./student-submission.ts";

type SignedReceipt = Extract<
  Awaited<ReturnType<MyUnconfirmedSubmissionReceiptReader["read"]>>,
  { ok: true }
>["value"];

const A = "00000000-0000-4000-8000-0000000000a1";
const token = "izmisljeni-token-potvrde-v4-".padEnd(43, "0");
const cookie = `__Host-ductus_session=${token}`;
// The published example is the signed receipt of the domain's known answer.
const RECEIPT = JSON.parse(
  readFileSync(
    new URL(
      "../contracts/vectors/student.submission-unconfirmed-receipt.get.json",
      import.meta.url,
    ),
    "utf8",
  ),
).vectors[0].response.body.receipt as SignedReceipt;

let running: Running | undefined;
async function start(read: MyUnconfirmedSubmissionReceiptReader["read"]): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [
      createStudentUnconfirmedReceiptRoute({
        read,
      }),
    ],
  });
  return `http://127.0.0.1:${running.port}/api/v1/student/assignments`;
}
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.restoreAllMocks();
});

describe("GET /api/v1/student/assignments/{id}/submission/unconfirmed-receipt", () => {
  it("answers the receipt and reads with the session token and the lower-case id", async () => {
    const read = vi
      .fn<MyUnconfirmedSubmissionReceiptReader["read"]>()
      .mockResolvedValue({ ok: true, value: RECEIPT });
    const base = await start(read);
    const got = await fetch(`${base}/${A.toUpperCase()}/submission/unconfirmed-receipt`, {
      headers: { cookie },
    });
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual({ receipt: RECEIPT });
    expect(read.mock.calls).toEqual([[token, A]]);
  });

  it("answers null when there is no such receipt", async () => {
    const read = vi
      .fn<MyUnconfirmedSubmissionReceiptReader["read"]>()
      .mockResolvedValue({ ok: true, value: null });
    const got = await fetch(`${await start(read)}/${A}/submission/unconfirmed-receipt`, {
      headers: { cookie },
    });
    expect(await got.json()).toEqual({ receipt: null });
  });

  it("answers 404 for another's assignment and for an id that is not a uuid, without reading the latter", async () => {
    const read = vi
      .fn<MyUnconfirmedSubmissionReceiptReader["read"]>()
      .mockResolvedValue({ ok: false, error: MY_SUBMISSION_STATE_NOT_FOUND });
    const base = await start(read);
    expect(
      (await fetch(`${base}/${A}/submission/unconfirmed-receipt`, { headers: { cookie } })).status,
    ).toBe(404);
    read.mockClear();
    expect(
      (await fetch(`${base}/nije-uuid/submission/unconfirmed-receipt`, { headers: { cookie } }))
        .status,
    ).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });

  it("answers 503 for a database error and for a receipt outside the contract", async () => {
    const read = vi
      .fn<MyUnconfirmedSubmissionReceiptReader["read"]>()
      .mockResolvedValueOnce({ ok: false, error: MY_SUBMISSION_STATE_DATABASE_ERROR })
      .mockResolvedValueOnce({
        ok: true,
        value: { ...RECEIPT, extra: 1 } as unknown as SignedReceipt,
      });
    const base = await start(read);
    const url = `${base}/${A}/submission/unconfirmed-receipt`;
    expect((await fetch(url, { headers: { cookie } })).status).toBe(503);
    expect((await fetch(url, { headers: { cookie } })).status).toBe(503);
  });

  it("rejects a missing session and a cross-site request before reading", async () => {
    const read = vi.fn<MyUnconfirmedSubmissionReceiptReader["read"]>();
    const url = `${await start(read)}/${A}/submission/unconfirmed-receipt`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { cookie, "sec-fetch-site": "cross-site" } })).status).toBe(
      403,
    );
    expect(read).not.toHaveBeenCalled();
  });
});
