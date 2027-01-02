import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { canonicalizeJcs, type JcsJsonValue, type SignatureEnvelope } from "../domain/index.ts";

import {
  runSubmissionReceiptPass,
  type SubmissionReceiptPassDeps,
} from "./submission-receipt-pass.ts";

// R-203: invented ids; the database is a script of rows by function name.
const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const INSTITUTION = "00000000-0000-4000-8000-0000000000a1";
const SUB1 = "00000000-0000-4000-8000-0000000000f1";
const SUB2 = "00000000-0000-4000-8000-0000000000f2";
const ISSUANCE = "00000000-0000-4000-8000-0000000000b1";
const PRINCIPAL = "00000000-0000-4000-8000-0000000000e1";
const RECORD = {
  outcome: "found",
  institutionId: INSTITUTION,
  evidencePackageId: "pkg-1",
  evidenceDomainId: DOMAIN,
  documentId: "doc-1",
  principalId: PRINCIPAL,
  revision: "2",
  contentHash: "d".repeat(64),
  headSegmentHash: "c".repeat(64),
  segmentCount: 1,
  segments: [{ segmentHash: "c".repeat(64), receiptPayload: "{}", signature: null }],
  documentKind: "text",
};
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const receiptText = (submissionId: string, over: Record<string, unknown> = {}) =>
  canonicalizeJcs({
    submissionId,
    evidenceDomainId: DOMAIN,
    principalId: PRINCIPAL,
    assignmentId: "3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91",
    assignmentVersion: 1,
    documentId: "doc-1",
    evidencePackageId: "pkg-1",
    revision: 2,
    artifactSha256: "d".repeat(64),
    evidenceHeadSegmentHash: "c".repeat(64),
    requestedAt: "2026-11-02T10:59:30.123456Z",
    dueAt: "2026-11-02T11:00:00.000000Z",
    afterDeadline: false,
    evidenceRecord: "continuous",
    receiptSchema: "ductus-submission-receipt-v2",
    signedAt: "2026-11-02T10:59:31.000001Z",
    ...over,
  } as JcsJsonValue);

/** R-203: the text of a submission whose record is not confirmed. */
const unconfirmedText = (submissionId: string, over: Record<string, unknown> = {}) => {
  const shared = JSON.parse(receiptText(submissionId));
  delete shared.evidenceHeadSegmentHash;
  return canonicalizeJcs({
    ...shared,
    evidenceRecord: "continuity_not_confirmed",
    receiptSchema: "ductus-submission-receipt-v4",
    ...over,
  } as JcsJsonValue);
};

/** A row under the database's own column names, which the lint keeps out of code written as properties. */
const columns = (...entries: [string, unknown][]) => Object.fromEntries(entries);

const pair = generateKeyPairSync("ed25519");
const key = { algorithm: "Ed25519", keyId: "submission-test-key", keyVersion: "v1" } as const;
const newSigner = (): SubmissionReceiptPassDeps["signer"] => ({
  sign: async (message) => ({
    ok: true,
    value: {
      ...key,
      signatureEncoding: "raw",
      signatureBase64Url: sign(null, message, pair.privateKey).toString("base64url"),
    },
  }),
  verify: async (message, signature: SignatureEnvelope) => ({
    ok: true,
    value: verify(
      null,
      message,
      pair.publicKey,
      Buffer.from(signature.signatureBase64Url, "base64url"),
    ),
  }),
  publicVerificationKey: async () => ({ ok: true, value: { ...key } as never }),
});

type Kind = "list" | "record" | "prepare" | "attach";
type Options = {
  ids?: string[];
  text?: (submissionId: string) => string;
  answer?: Partial<Record<Kind, (values: readonly unknown[]) => unknown[]>>;
  failOn?: Kind;
};

function setup(options: Options = {}) {
  const calls: { kind: Kind; values: readonly unknown[] }[] = [];
  const text = options.text ?? ((id: string) => receiptText(id));
  let current = "";
  const query = async (sql: string, values: readonly unknown[]) => {
    const kind: Kind = sql.includes("awaiting_receipt")
      ? "list"
      : sql.includes("worker_submission_record")
        ? "record"
        : sql.includes("prepare_")
          ? "prepare"
          : "attach";
    calls.push({ kind, values });
    if (options.failOn === kind) throw new Error("connection reset: secret detail");
    const own = options.answer?.[kind];
    if (own) return { rows: own(values) };
    if (kind === "list")
      return { rows: (options.ids ?? [SUB1]).map((submissionId) => ({ submissionId })) };
    if (kind === "record") return { rows: [RECORD] };
    if (kind === "prepare") {
      current = text(String(values[1]));
      return {
        rows: [
          columns(
            ["outcome", "prepared"],
            ["issuance_id", ISSUANCE],
            ["receipt_payload", current],
            ["payload_digest_sha256", sha(current)],
          ),
        ],
      };
    }
    return {
      rows: [
        columns(
          ["outcome", "attached"],
          ["receipt_payload", current],
          ["payload_digest_sha256", sha(current)],
          ["signature", JSON.parse(String(values[3]))],
        ),
      ],
    };
  };
  const signer = newSigner();
  const schedule = vi.fn();
  const run = (extra: Record<string, unknown> = {}, after: string | null = null) =>
    runSubmissionReceiptPass(
      { query, evidenceDomainId: DOMAIN, signer, timeStamping: { schedule }, ...extra },
      after,
    );
  return { run, calls, signer, schedule };
}
const kinds = (calls: { kind: Kind }[]) => calls.map((call) => call.kind);

describe("the receipts that waited for the record (R-203)", () => {
  it("signs the frozen text, binds it and asks for its time stamps", async () => {
    const { run, calls, schedule } = setup();
    expect(await run()).toEqual({ pass: { listed: 1, signed: 1, unavailable: 0 }, next: null });
    expect(kinds(calls)).toEqual(["list", "prepare", "record", "attach"]);
    expect(calls[0]!.values).toEqual([DOMAIN, 100, null]);
    expect(calls[1]!.values).toEqual([DOMAIN, SUB1, "submission-test-key", "v1"]);
    const digest = sha(receiptText(SUB1));
    expect(calls[3]!.values.slice(0, 3)).toEqual([DOMAIN, ISSUANCE, digest]);
    const signature = JSON.parse(String(calls[3]!.values[3]));
    expect(signature).toMatchObject({ algorithm: "Ed25519", keyId: "submission-test-key" });
    expect(schedule).toHaveBeenCalledExactlyOnceWith({
      institutionId: INSTITUTION,
      submissionId: SUB1,
      receiptSha256: digest,
    });
  });

  it("does not ask for a key when nothing waits", async () => {
    const { run, signer, calls } = setup({ ids: [] });
    const key = vi.spyOn(signer, "publicVerificationKey");
    expect(await run()).toEqual({ pass: { listed: 0, signed: 0, unavailable: 0 }, next: null });
    expect(key).not.toHaveBeenCalled();
    expect(kinds(calls)).toEqual(["list"]);
  });

  it("a receipt the web process bound in the meantime counts as signed", async () => {
    const { run } = setup({
      answer: {
        attach: (values) => [
          columns(
            ["outcome", "existing"],
            ["receipt_payload", receiptText(SUB1)],
            ["payload_digest_sha256", values[2]],
            ["signature", JSON.parse(String(values[3]))],
          ),
        ],
      },
    });
    expect((await run()).pass).toEqual({ listed: 1, signed: 1, unavailable: 0 });
  });

  it.each<[string, Record<string, unknown>]>([
    ["another submission", { submissionId: SUB2 }],
    ["another student", { principalId: "00000000-0000-4000-8000-0000000000e2" }],
    ["another work", { documentId: "doc-2" }],
    ["another revision", { revision: 3 }],
    ["another text", { artifactSha256: "e".repeat(64) }],
    ["another record", { evidenceHeadSegmentHash: "e".repeat(64) }],
  ])("never signs a text that names %s", async (_name, over) => {
    const { run, calls, signer, schedule } = setup({ text: (id) => receiptText(id, over) });
    const sign = vi.spyOn(signer, "sign");
    expect((await run()).pass).toEqual({ listed: 1, signed: 0, unavailable: 1 });
    expect(sign).not.toHaveBeenCalled();
    expect(kinds(calls)).not.toContain("attach");
    expect(schedule).not.toHaveBeenCalled();
  });

  it.each(["not_found", "unavailable", "key_unavailable", "invalid"])(
    "a text the database does not freeze (%s) is left for later and the next one is signed",
    async (outcome) => {
      const { run } = setup({
        ids: [SUB1, SUB2],
        answer: {
          prepare: (values) =>
            values[1] === SUB1
              ? [{ outcome }]
              : [
                  columns(
                    ["outcome", "prepared"],
                    ["issuance_id", ISSUANCE],
                    ["receipt_payload", receiptText(SUB2)],
                    ["payload_digest_sha256", sha(receiptText(SUB2))],
                  ),
                ],
          attach: (values) => [
            columns(
              ["outcome", "attached"],
              ["receipt_payload", receiptText(SUB2)],
              ["payload_digest_sha256", values[2]],
              ["signature", JSON.parse(String(values[3]))],
            ),
          ],
        },
      });
      expect((await run()).pass).toEqual({ listed: 2, signed: 1, unavailable: 1 });
    },
  );

  it.each(["key_revoked", "key_mismatch", "digest_mismatch", "not_found"])(
    "a signature the database refuses (%s) is not counted as signed",
    async (outcome) => {
      const { run, schedule } = setup({ answer: { attach: () => [{ outcome }] } });
      expect((await run()).pass).toEqual({ listed: 1, signed: 0, unavailable: 1 });
      expect(schedule).not.toHaveBeenCalled();
    },
  );

  it.each<["sign" | "verify" | "publicVerificationKey", unknown, Kind[]]>([
    ["sign", { ok: false, error: {} }, ["list", "prepare", "record"]],
    ["verify", { ok: true, value: false }, ["list", "prepare", "record"]],
    ["publicVerificationKey", { ok: false, error: {} }, ["list"]],
  ])(
    "a signer that fails at %s ends the pass and keeps the place",
    async (method, value, asked) => {
      const { run, calls, signer } = setup({ ids: [SUB1, SUB2] });
      vi.spyOn(signer, method).mockResolvedValue(value as never);
      expect(await run({}, SUB1)).toEqual({
        pass: { listed: 2, signed: 0, unavailable: 2 },
        next: SUB1,
      });
      expect(kinds(calls)).toEqual(asked);
    },
  );

  it.each<Kind>(["record", "prepare", "attach"])(
    "a database that fails at %s leaves the submission for later",
    async (failOn) => {
      const { run } = setup({ failOn });
      expect((await run()).pass).toEqual({ listed: 1, signed: 0, unavailable: 1 });
    },
  );

  it("signs the receipt of an unconfirmed record without reading the record", async () => {
    const { run, calls, schedule } = setup({ text: unconfirmedText });
    expect((await run()).pass).toEqual({ listed: 1, signed: 1, unavailable: 0 });
    expect(kinds(calls)).toEqual(["list", "prepare", "attach"]);
    const digest = sha(unconfirmedText(SUB1));
    expect(calls[2]!.values.slice(0, 3)).toEqual([DOMAIN, ISSUANCE, digest]);
    const signed = Buffer.concat([
      Buffer.from("ductus-submission-receipt-v4\n"),
      Buffer.from(digest, "hex"),
    ]);
    const { signatureBase64Url } = JSON.parse(String(calls[2]!.values[3]));
    expect(verify(null, signed, pair.publicKey, Buffer.from(signatureBase64Url, "base64url"))).toBe(
      true,
    );
    expect(schedule).not.toHaveBeenCalled();
  });

  it.each<[string, string]>([
    ["another submission", unconfirmedText(SUB2)],
    ["another domain", unconfirmedText(SUB1, { evidenceDomainId: INSTITUTION })],
    ["a gap nobody established", unconfirmedText(SUB1, { evidenceRecord: "with_gaps" })],
    ["a head of the record", unconfirmedText(SUB1, { evidenceHeadSegmentHash: "c".repeat(64) })],
    ["the same fields in another order", ` ${unconfirmedText(SUB1)}`],
    ["no JSON", "{"],
  ])("never signs an unconfirmed receipt with %s", async (_name, text) => {
    const { run, calls, signer } = setup({ text: () => text });
    const sign = vi.spyOn(signer, "sign");
    expect((await run()).pass).toEqual({ listed: 1, signed: 0, unavailable: 1 });
    expect(sign).not.toHaveBeenCalled();
    expect(kinds(calls)).not.toContain("attach");
  });

  it.each<[string, string, unknown]>([
    ["a receipt of another kind", receiptText(SUB1), undefined],
    ["the receipt of another submission", unconfirmedText(SUB2), undefined],
    ["no signature", unconfirmedText(SUB1), {}],
  ])("does not count %s found bound in the meantime", async (_name, text, signature) => {
    const { run } = setup({
      text: unconfirmedText,
      answer: {
        attach: (values) => [
          columns(
            ["outcome", "existing"],
            ["receipt_payload", text],
            ["payload_digest_sha256", sha(text)],
            ["signature", signature ?? JSON.parse(String(values[3]))],
          ),
        ],
      },
    });
    expect((await run()).pass).toEqual({ listed: 1, signed: 0, unavailable: 1 });
  });

  it("a full page goes on after its last submission", async () => {
    const { run } = setup({ ids: [SUB1, SUB2] });
    expect((await run({ batchLimit: 2 })).next).toBe(SUB2);
    expect((await run({ batchLimit: 3 })).next).toBeNull();
  });

  it("a time stamp that cannot be asked for does not take the receipt away", async () => {
    const schedule = () => {
      throw new Error("queue full");
    };
    expect((await setup().run({ timeStamping: { schedule } })).pass.signed).toBe(1);
    expect((await setup().run({ timeStamping: undefined })).pass.signed).toBe(1);
  });

  it("refuses a wrong configuration and a malformed list", async () => {
    const { run } = setup();
    await expect(run({ evidenceDomainId: "nije-uuid" })).rejects.toThrow(RangeError);
    for (const batchLimit of [0, 1001, 1.5])
      await expect(run({ batchLimit })).rejects.toThrow(RangeError);
    await expect(setup({ ids: ["nije-uuid"] }).run()).rejects.toThrow(TypeError);
  });
});
