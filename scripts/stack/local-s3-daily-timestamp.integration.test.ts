// ISTR-2 step 3 over the production storage adapter (decision (a) of
// c.7288707324, ISTR-2-K3-POHRANA): the daily job stores the checkpoint, its
// RFC 3161 stamps and its gap records day-addressed through
// S3EvidencePayloadStore, on the local S3 of the VS-1 stack over a real
// loopback socket, and a later run of the slot reads them back. The stamper
// is a fake of the port; external/tsa tests the real one with the fake TSA.
// Invented institution, key and records only.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  checkpointNoteDigest,
  DAILY_ROOT_OBJECT_GROUP,
  dailyCheckpointObjectHash,
  dailyRootJob,
  dailyTimeStampGapObjectHash,
  dailyTimeStampObjectHash,
  decodeDailyCheckpoint,
  decodeDailyTimeStamp,
  decodeDailyTimeStampGap,
  type DailyRootSigner,
  type DailyTimeStampAlarm,
  type DailyTimeStampOutcome,
} from "../../server/evidence/daily-root/index.ts";
import {
  S3EvidencePayloadStore,
  S3SecretCredentials,
} from "../../server/external/storage/index.ts";

import { localS3Server } from "./local-s3.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000000000a";
const BUCKET = "ductus-evidence-demo-fakultet";
const REGION = "us-east-1";
const KEY_ID = `vs1${Math.random().toString(36).slice(2, 12)}`;
const SECRET = `s${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const signal = new AbortController().signal;
const SLOT = new Date("2026-11-21T00:00:00.000Z");
const DAY = "2026-11-20";
const ORIGIN = "ductus.example/log";

function createFakeSigner(): DailyRootSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const envelope = { algorithm: "Ed25519", keyId: "dnevni-test", keyVersion: "v1" } as const;
  return {
    sign: async (message) => ({
      ok: true,
      value: {
        ...envelope,
        signatureEncoding: "raw",
        signatureBase64Url: sign(null, message, privateKey).toString("base64url"),
      },
    }),
    publicVerificationKey: async () => ({
      ok: true,
      value: {
        ...envelope,
        encoding: "spki-der",
        keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
      },
    }),
  };
}

const entries = () =>
  [0, 1, 2].map((n) => ({
    receiptId: `receipt-${n}`,
    acceptedAt: new Date(Date.parse(`${DAY}T00:00:00.000Z`) + n * 60_000).toISOString(),
    digest: createHash("sha256").update(`izmisljena potvrda ${n}`).digest("hex"),
  }));

const bytes = (...values: number[]) => new Uint8Array(values);
const stamp = (tsaId: string, seed: number): DailyTimeStampOutcome => ({
  tsaId,
  attempts: 1,
  ok: true,
  tsr: bytes(0x30, seed, 0x00, 0xff),
  certificates: [bytes(0x30, seed + 1), bytes(0x30, seed + 2)],
  crls: [bytes(0x30, seed + 3)],
  revocationProblem: null,
});

let root: string;
let endpoint: string;
let close: () => Promise<void>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vs1-s3-stamp-"));
  const server = localS3Server({
    root,
    bucket: BUCKET,
    region: REGION,
    accessKeyId: KEY_ID,
    secretAccessKey: SECRET,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((resolve) => server.close(() => resolve()));
});

afterEach(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
});

function store() {
  return new S3EvidencePayloadStore({
    endpoint,
    region: REGION,
    bucket: BUCKET,
    storageDomain: "local-demo-fakultet",
    credentials: new S3SecretCredentials({ accessKeyId: KEY_ID, secretAccessKey: SECRET }),
    capability: {
      provider: "vs1-local-s3",
      endpoint,
      conditionalWrite: "verified",
      checksumEcho: "verified",
      verifiedOn: "2026-11-16",
      contractTest: "scripts-stack-local-s3.integration",
    },
    requestTimeoutMs: 5000,
    allowPlainHttpOnLoopback: true,
    warn: vi.fn(),
  });
}

const at = (dayKey: string) => ({
  institutionId: INSTITUTION,
  group: DAILY_ROOT_OBJECT_GROUP as typeof DAILY_ROOT_OBJECT_GROUP,
  dayKey,
});

async function readBack(dayKey: string): Promise<Uint8Array | null> {
  const result = await store().readDayAddressed(at(dayKey));
  if (result.status === "unavailable") throw new Error(result.reason);
  return result.status === "found" ? result.bytes : null;
}

describe("daily time stamps stored through the production S3 adapter", () => {
  it("stores stamps and gap day-addressed, and a later run reads them back and closes the gap", async () => {
    const alarms: DailyTimeStampAlarm[] = [];
    const calls: Uint8Array[] = [];
    const answers = [
      [stamp("digicert", 10), { tsaId: "sectigo", attempts: 4, ok: false, code: "TSA_TIMEOUT" }],
      [stamp("digicert", 30), stamp("sectigo", 40)],
    ] as const;
    const job = dailyRootJob({
      institutionId: INSTITUTION,
      origin: ORIGIN,
      readEntries: async () => entries(),
      signer: createFakeSigner(),
      store: store(),
      timeStamps: {
        stamper: async (digest) => {
          calls.push(new Uint8Array(digest));
          return answers[calls.length - 1] as readonly DailyTimeStampOutcome[];
        },
        tsaIds: ["digicert", "sectigo"],
        alarm: (event) => void alarms.push(event),
      },
    });

    await expect(job.execute(SLOT, signal)).resolves.toBe(3);
    const checkpoint = decodeDailyCheckpoint((await readBack(dailyCheckpointObjectHash(DAY)))!)!;
    const noteSha256 = Buffer.from(checkpointNoteDigest(checkpoint.note)).toString("hex");
    const digicert = decodeDailyTimeStamp(
      (await readBack(dailyTimeStampObjectHash(DAY, "digicert")))!,
    )!;
    expect(digicert).toMatchObject({ day: DAY, tsaId: "digicert", noteSha256 });
    expect(await readBack(dailyTimeStampObjectHash(DAY, "sectigo"))).toBeNull();
    expect(
      decodeDailyTimeStampGap((await readBack(dailyTimeStampGapObjectHash(DAY, 0)))!),
    ).toMatchObject({ run: 0, missing: [{ tsaId: "sectigo", code: "TSA_TIMEOUT" }] });
    expect(alarms.map((a) => a.kind)).toEqual(["time_stamp_missing"]);

    // The second run of the slot: the earlier digicert stamp is read back and
    // kept, sectigo is stored, and a closing gap record follows.
    await expect(job.execute(SLOT, signal)).resolves.toBe(3);
    expect(
      decodeDailyTimeStamp((await readBack(dailyTimeStampObjectHash(DAY, "digicert")))!)!.tsr,
    ).toBe(digicert.tsr);
    expect(
      decodeDailyTimeStamp((await readBack(dailyTimeStampObjectHash(DAY, "sectigo")))!),
    ).toMatchObject({ tsaId: "sectigo", noteSha256 });
    expect(
      decodeDailyTimeStampGap((await readBack(dailyTimeStampGapObjectHash(DAY, 1)))!),
    ).toMatchObject({ run: 1, missing: [] });
    expect(alarms).toHaveLength(1);

    // Fully stamped: a third run calls no TSA and writes nothing new.
    await job.execute(SLOT, signal);
    expect(calls).toHaveLength(2);
    expect(await readBack(dailyTimeStampGapObjectHash(DAY, 2))).toBeNull();
  });

  it("was refused by the content-addressed write the branch used before (the fault in review)", async () => {
    expect(
      await store().putImmutable({
        institutionId: INSTITUTION,
        evidencePackageId: DAILY_ROOT_OBJECT_GROUP,
        segmentHash: dailyTimeStampObjectHash(DAY, "digicert"),
        canonicalPayload: JSON.stringify({ day: DAY }),
      }),
    ).toEqual({ status: "invalid" });
  });
});
