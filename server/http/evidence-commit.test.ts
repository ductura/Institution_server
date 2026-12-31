// Ductus src/server/evidence/commit-route.test.ts, the cases that Ductura's
// integration test (evidence-commit.integration.test.ts, by vectors) did not
// hold one by one: the whole closed mapping of 4.13 t. 4 and the request
// limit derived from D-96. Every value here is invented.
import { describe, expect, it } from "vitest";

import {
  MAX_COMMIT_REQUEST_BYTES,
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  MAX_EVIDENCE_SEGMENT_BYTES,
} from "../domain/index.ts";
import type { EvidenceCommitRequestOutcome } from "../evidence/index.ts";

import { commitAnswer, parseCommitEnvelope } from "./evidence-commit.ts";

const RECEIPT = {
  payload: { receiptId: "potvrda-izmisljena" },
  payloadDigestSha256: "d",
  signature: { keyId: "kljuc-izmisljeni" },
} as never;
const STATE = {
  currentRevision: 4,
  documentHash: "e".repeat(64),
  headSegmentHash: "f".repeat(64),
  lastSequenceTo: 8,
};
const unavailable = (stage: string) => ({
  status: 503,
  body: { status: "unavailable", stage },
  headers: { "retry-after": "5" },
});
const refusal = (status: number, code: string) => ({ status, body: { status: code } });

describe("commitAnswer: the closed mapping of 4.13 t. 4", () => {
  it.each<[EvidenceCommitRequestOutcome, unknown]>([
    [
      { status: "committed", revision: 5, signedReceipt: RECEIPT },
      {
        status: 200,
        body: {
          status: "committed",
          revision: 5,
          receipt: { status: "signed", signedReceipt: RECEIPT },
        },
      },
    ],
    [
      { status: "duplicate", revision: 5, signedReceipt: RECEIPT },
      {
        status: 200,
        body: {
          status: "duplicate",
          duplicate: true,
          revision: 5,
          receipt: { status: "signed", signedReceipt: RECEIPT },
        },
      },
    ],
    [
      { status: "committed_pending", revision: 5 },
      {
        status: 202,
        body: { status: "committed", revision: 5, receipt: { status: "pending_signature" } },
      },
    ],
    [
      { status: "duplicate_pending", revision: 5 },
      {
        status: 202,
        body: {
          status: "duplicate",
          duplicate: true,
          revision: 5,
          receipt: { status: "pending_signature" },
        },
      },
    ],
    [
      { status: "stale_base", state: STATE },
      { status: 409, body: { status: "stale_base", ...STATE } },
    ],
    [
      { status: "chain_conflict", state: STATE },
      { status: 409, body: { status: "chain_conflict", ...STATE } },
    ],
    [
      { status: "not_continuous", state: STATE },
      { status: 409, body: { status: "not_continuous", ...STATE } },
    ],
    [{ status: "txid_reused" }, refusal(409, "txid_reused")],
    [{ status: "not_accepting" }, refusal(409, "not_accepting")],
    [{ status: "invalid" }, refusal(422, "invalid")],
    [{ status: "document_mismatch" }, refusal(422, "document_mismatch")],
    [{ status: "too_large" }, refusal(413, "too_large")],
    [{ status: "not_found" }, refusal(404, "not_found")],
    [{ status: "unauthenticated" }, refusal(401, "unauthenticated")],
    [
      { status: "unavailable", stage: "signing", code: "signing_failed" } as never,
      unavailable("signing"),
    ],
    [{ status: "unavailable", stage: "storage", code: "storage_conflict" }, unavailable("storage")],
    [
      { status: "unavailable", stage: "repository", code: "commit_failed" } as never,
      unavailable("repository"),
    ],
    [{ status: "unavailable", stage: "context", code: "context_failed" }, unavailable("context")],
    // An outcome outside the closed set is never a success.
    [{ status: "pending_signature" } as never, unavailable("repository")],
  ])("maps %j", (outcome, answer) => {
    expect(commitAnswer(outcome)).toStrictEqual(answer);
  });
});

// F4-EDI-R05-SRV: a resolving commit is an ordinary envelope. The server takes
// the actor, institution and revision from the session and the database, so a
// body that names them is not an envelope, and the route answers 422 invalid.
describe("parseCommitEnvelope: a resolving commit names nothing but the envelope", () => {
  const envelope = {
    documentId: "rad-izmisljeni-1",
    clientTransactionId: "tx-razrjesenje-1",
    baseRevision: 7,
    segments: [Buffer.from("{}").toString("base64")],
    document: Buffer.from("{}").toString("base64"),
  };
  const bytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));

  it("reads the envelope of five keys", () => {
    expect(parseCommitEnvelope(bytes(envelope))).toMatchObject({
      documentId: "rad-izmisljeni-1",
      clientTransactionId: "tx-razrjesenje-1",
      baseRevision: 7,
    });
  });

  it.each([
    ["actor", { actor: "student@primjer.invalid" }],
    ["actorId", { actorId: "00000000-0000-4000-8000-0000000000b1" }],
    ["institutionId", { institutionId: "00000000-0000-4000-8000-0000000000a1" }],
    ["revision", { revision: 8 }],
    ["evidencePackageId", { evidencePackageId: "paket-izmisljeni-1" }],
    ["state", { state: { currentRevision: 7 } }],
    ["resolution", { resolution: "keep-local" }],
  ])("is no envelope with %s in the body (422 invalid)", (_, extra) => {
    expect(parseCommitEnvelope(bytes({ ...envelope, ...extra }))).toBeNull();
  });
});

describe("the request limit (D-96)", () => {
  it("is the segment and the snapshot limits in base64, and 4 KiB of envelope", () => {
    const base64 = (n: number) => 4 * Math.ceil(n / 3);
    expect(MAX_COMMIT_REQUEST_BYTES).toBe(
      base64(MAX_EVIDENCE_SEGMENT_BYTES) + base64(MAX_DOCUMENT_SNAPSHOT_BYTES) + 4096,
    );
  });
});

// F4-EDI-R05-SRV (B3): a commit that keeps the local text over a conflict
// says so with {kind: "keep_local", conflictBaseRevision: M}, M below baseRevision.
describe("parseCommitEnvelope with the resolution of a conflict (F4-EDI-R05-SRV B3)", () => {
  const envelope = {
    documentId: "rad-izmisljeni-2",
    clientTransactionId: "tx-razrjesenje-2",
    baseRevision: 7,
    segments: [Buffer.from("{}").toString("base64")],
    document: Buffer.from("{}").toString("base64"),
  };
  const text = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));
  const raw = (resolution: string) =>
    new TextEncoder().encode(
      JSON.stringify(envelope).replace(/}$/, `,"resolution":${resolution}}`),
    );

  it("reads a keep_local resolution below baseRevision, and none without it", () => {
    for (const base of [0, 3, 6]) {
      const read = parseCommitEnvelope(
        text({ ...envelope, resolution: { kind: "keep_local", conflictBaseRevision: base } }),
      );
      expect(read?.resolution).toStrictEqual({ kind: "keep_local", conflictBaseRevision: base });
      expect(read).toMatchObject({ documentId: "rad-izmisljeni-2", baseRevision: 7 });
    }
    expect(parseCommitEnvelope(text(envelope))?.resolution).toBeUndefined();
    expect(
      parseCommitEnvelope(raw(`{"conflictBaseRevision":2,"kind":"keep_local"}`))?.resolution,
    ).toStrictEqual({ kind: "keep_local", conflictBaseRevision: 2 });
  });

  it.each([
    ["null", "null"],
    ["a string", `"keep_local"`],
    ["an array", `[{"kind":"keep_local","conflictBaseRevision":1}]`],
    ["another kind", `{"kind":"keep_remote","conflictBaseRevision":1}`],
    ["the kind in capitals", `{"kind":"KEEP_LOCAL","conflictBaseRevision":1}`],
    ["no kind", `{"conflictBaseRevision":1}`],
    ["no base", `{"kind":"keep_local"}`],
    ["a third key", `{"kind":"keep_local","conflictBaseRevision":1,"note":"x"}`],
    ["the base as a string", `{"kind":"keep_local","conflictBaseRevision":"1"}`],
    ["a null base", `{"kind":"keep_local","conflictBaseRevision":null}`],
    ["a fractional base", `{"kind":"keep_local","conflictBaseRevision":1.5}`],
    ["a negative base", `{"kind":"keep_local","conflictBaseRevision":-1}`],
    ["the base equal to baseRevision", `{"kind":"keep_local","conflictBaseRevision":7}`],
    ["the base above baseRevision", `{"kind":"keep_local","conflictBaseRevision":8}`],
    ["an unsafe base", `{"kind":"keep_local","conflictBaseRevision":9007199254740993}`],
    [
      "the base written twice",
      `{"kind":"keep_local","conflictBaseRevision":9,"conflictBaseRevision":1}`,
    ],
    [
      "the kind written twice",
      `{"kind":"keep_remote","kind":"keep_local","conflictBaseRevision":1}`,
    ],
    [
      "the resolution written twice",
      `{"kind":"keep_local","conflictBaseRevision":1},"resolution":null`,
    ],
  ])("is no envelope with %s as the resolution (422 invalid)", (_, resolution) => {
    expect(parseCommitEnvelope(raw(resolution))).toBeNull();
  });

  it("is no envelope with a resolution on the first revision (no conflict to resolve)", () => {
    const first = { ...envelope, baseRevision: 0 };
    expect(
      parseCommitEnvelope(
        text({ ...first, resolution: { kind: "keep_local", conflictBaseRevision: 0 } }),
      ),
    ).toBeNull();
  });
});

// OPORAVAK-SLANJA: the client states that earlier steps from its device were
// not received before this commit; the only written value is true.
describe("parseCommitEnvelope with the mark of steps not received (OPORAVAK-SLANJA)", () => {
  const envelope = {
    documentId: "rad-izmisljeni-3",
    clientTransactionId: "tx-oporavak-3",
    baseRevision: 7,
    segments: [Buffer.from("{}").toString("base64")],
    document: Buffer.from("{}").toString("base64"),
  };
  const resolution = { kind: "keep_local", conflictBaseRevision: 2 };
  const text = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));
  const raw = (tail: string) =>
    new TextEncoder().encode(JSON.stringify(envelope).replace(/}$/, `,${tail}}`));

  it("reads the mark alone and beside a resolution, and no key without it", () => {
    const alone = parseCommitEnvelope(text({ ...envelope, stepsNotReceived: true }));
    expect(alone).toMatchObject({ documentId: "rad-izmisljeni-3", stepsNotReceived: true });
    expect(alone).not.toHaveProperty("resolution");
    expect(
      parseCommitEnvelope(text({ ...envelope, resolution, stepsNotReceived: true })),
    ).toMatchObject({ baseRevision: 7, resolution, stepsNotReceived: true });
    for (const body of [envelope, { ...envelope, resolution }]) {
      expect(parseCommitEnvelope(text(body))).not.toBeNull();
      expect(parseCommitEnvelope(text(body))).not.toHaveProperty("stepsNotReceived");
    }
  });

  it.each([
    ["false", `"stepsNotReceived":false`],
    ["null", `"stepsNotReceived":null`],
    ["a number", `"stepsNotReceived":1`],
    ["a text", `"stepsNotReceived":"true"`],
    ["an object", `"stepsNotReceived":{"count":3}`],
    ["the mark written twice", `"stepsNotReceived":false,"stepsNotReceived":true`],
    ["a reason beside it", `"stepsNotReceived":true,"reason":"x"`],
    [
      "false beside a resolution",
      `"resolution":{"kind":"keep_local","conflictBaseRevision":2},"stepsNotReceived":false`,
    ],
    [
      "a resolution whose base is written twice",
      `"resolution":{"kind":"keep_local","conflictBaseRevision":9,"conflictBaseRevision":2},"stepsNotReceived":true`,
    ],
  ])("is no envelope with %s (422 invalid)", (_, tail) => {
    expect(parseCommitEnvelope(raw(tail))).toBeNull();
  });
});

describe("parseCommitEnvelope with the UTC offset of the device (R-169)", () => {
  const envelope = {
    documentId: "rad-izmisljeni-4",
    clientTransactionId: "tx-izmisljena-4",
    baseRevision: 7,
    segments: [Buffer.from("{}").toString("base64")],
    document: Buffer.from("{}").toString("base64"),
  };
  const resolution = { kind: "keep_local", conflictBaseRevision: 2 };
  const text = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));
  const raw = (tail: string) =>
    new TextEncoder().encode(JSON.stringify(envelope).replace(/}$/, `,${tail}}`));

  it("reads the offset alone and beside the other two, and no key without it", () => {
    for (const deviceUtcOffsetMinutes of [0, 120, -210, 345, 840, -720]) {
      const alone = parseCommitEnvelope(text({ ...envelope, deviceUtcOffsetMinutes }));
      expect(alone).toMatchObject({ documentId: "rad-izmisljeni-4", deviceUtcOffsetMinutes });
      expect(alone).not.toHaveProperty("resolution");
      expect(alone).not.toHaveProperty("stepsNotReceived");
    }
    expect(
      parseCommitEnvelope(
        text({ ...envelope, resolution, stepsNotReceived: true, deviceUtcOffsetMinutes: 60 }),
      ),
    ).toMatchObject({ resolution, stepsNotReceived: true, deviceUtcOffsetMinutes: 60 });
    expect(
      parseCommitEnvelope(text({ ...envelope, resolution, deviceUtcOffsetMinutes: 60 })),
    ).toMatchObject({ resolution, deviceUtcOffsetMinutes: 60 });
    expect(parseCommitEnvelope(text({ ...envelope, stepsNotReceived: true }))).not.toHaveProperty(
      "deviceUtcOffsetMinutes",
    );
  });

  it.each([
    ["null", `"deviceUtcOffsetMinutes":null`],
    ["a text", `"deviceUtcOffsetMinutes":"120"`],
    ["the name of a zone", `"deviceUtcOffsetMinutes":"Europe/Zagreb"`],
    ["no whole quarter of an hour", `"deviceUtcOffsetMinutes":61`],
    ["a fraction", `"deviceUtcOffsetMinutes":7.5`],
    ["more than +14:00", `"deviceUtcOffsetMinutes":855`],
    ["less than -12:00", `"deviceUtcOffsetMinutes":-735`],
    ["the offset written twice", `"deviceUtcOffsetMinutes":60,"deviceUtcOffsetMinutes":120`],
    ["a zone beside it", `"deviceUtcOffsetMinutes":60,"timeZone":"Europe/Zagreb"`],
    [
      "a resolution whose base is written twice",
      `"resolution":{"kind":"keep_local","conflictBaseRevision":9,"conflictBaseRevision":2},"deviceUtcOffsetMinutes":60`,
    ],
  ])("is no envelope with %s (422 invalid)", (_, tail) => {
    expect(parseCommitEnvelope(raw(tail))).toBeNull();
  });
});
