// M3.9-P05: the CLI checks a daily checkpoint of format v2 offline, against
// an origin and key given apart from it: exit 0 for the untouched log, 1 for
// a changed, removed or added entry, another origin or another key. The empty
// day is checked against the known-answer note of docs/backend/evidencija.md
// §4.1 (RFC 8032 public test key), byte for byte.
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../../server/domain/index.ts";
import {
  createDailyCheckpointService,
  DAILY_CHECKPOINT_FORMAT,
  dailyRootOf,
  type DailyRootEntry,
  type DailyRootSigner,
} from "../../server/evidence/daily-root/index.ts";
import { CHECKPOINT_USAGE, parseCheckpointArgs, runCheckpointVerify } from "./checkpoint.ts";
import { readLocalFile } from "./index.ts";

// The public key and signed note of the KAT; no private seed is needed to check it.
const KAT_KEY =
  "302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const KAT_NOTE =
  "ductus.example/log\n0\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\n\n— ductus.example/log 7scYvXSW6q/rV/o/0ckCxybMOta8N6QfqVn0hGOdwz5cJfNVh2QS1pOLdqhhQfHtPm18c4Jsl00ntmBUbVXA+mx1KgY=\n";

// Invented data only: an ephemeral key, receipts `receipt-<n>` and digests of made-up text.
const DAY = "2026-11-20";
const INSTITUTION = "0f0e0d0c-0b0a-4908-8706-050403020100";
// The test origin of the ADR (§3 t. 3); no real host exists yet (O1).
const ORIGIN = "ductus.example/log";

function entry(n: number, minute = n, day = DAY): DailyRootEntry {
  return {
    receiptId: `receipt-${n}`,
    acceptedAt: new Date(Date.parse(`${day}T00:00:00.000Z`) + minute * 60_000).toISOString(),
    digest: createHash("sha256").update(`invented receipt ${n}`).digest("hex"),
  };
}

const entries = (count: number) => Array.from({ length: count }, (_, n) => entry(n));

function createFakeSigner(): DailyRootSigner & { publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const envelope = { algorithm: "Ed25519", keyId: "cli-test-key", keyVersion: "v1" } as const;
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    async sign(message) {
      const signature = sign(null, message, privateKey).toString("base64url");
      return {
        ok: true,
        value: { ...envelope, signatureEncoding: "raw", signatureBase64Url: signature },
      };
    },
    async publicVerificationKey() {
      const der = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
      return { ok: true, value: { ...envelope, encoding: "spki-der", keyBase64Url: der } };
    },
  };
}

const store = {
  async putDayAddressed() {
    return { status: "stored", storageRef: "memory:cli-test" } as const;
  },
};

const CLI = fileURLToPath(new URL("./index.ts", import.meta.url));
const signer = createFakeSigner();
const LOG = [entry(20, 7, "2026-11-18"), ...entries(5)];
const EMPTY_ROOT_HEX = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const UNSIGNED_DAY = `dan ${DAY} iz zapisa nije pod potpisom`;
let dir: string;

const ndjson = (rows: readonly unknown[]) =>
  rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

function write(name: string, text: string | Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

function args(over: { checkpoint?: string; entries?: string; key?: string; origin?: string } = {}) {
  return [
    "--checkpoint",
    over.checkpoint ?? join(dir, "checkpoint.json"),
    "--entries",
    over.entries ?? join(dir, "entries.ndjson"),
    "--public-key",
    over.key ?? join(dir, "key.pem"),
    "--origin",
    over.origin ?? ORIGIN,
  ];
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "evidence-verify-checkpoint-"));
  const service = createDailyCheckpointService({
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async () => LOG,
    signer,
    store,
  });
  const { bytes } = await service.build(DAY, new AbortController().signal);
  write("checkpoint.json", bytes);
  write("entries.ndjson", ndjson([...LOG].reverse()));
  write("key.pem", signer.publicPem);
  write("other.pem", createFakeSigner().publicPem);
  write("empty.ndjson", "");
  write(
    "kat.pem",
    createPublicKey({ key: Buffer.from(KAT_KEY, "hex"), format: "der", type: "spki" })
      .export({ format: "pem", type: "spki" })
      .toString(),
  );
  write("kat.json", canonicalizeJcs({ day: DAY, format: DAILY_CHECKPOINT_FORMAT, note: KAT_NOTE }));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("evidence-verify --checkpoint", () => {
  it("passes the untouched log, with entries in any order", async () => {
    expect(await runCheckpointVerify(args(), readLocalFile)).toEqual({
      exitCode: 0,
      line: `ISPRAVNO: velicina stabla 6, korijen ${await dailyRootOf(LOG)}; ${UNSIGNED_DAY}`,
      problem: null,
    });
  });

  it("names the record's day as not signed: a later day passes the same, an earlier one does not", async () => {
    const record = JSON.parse(readFileSync(args()[1]!, "utf8"));
    const later = write("later.json", canonicalizeJcs({ ...record, day: "2026-12-31" }));
    const outcome = await runCheckpointVerify(args({ checkpoint: later }), readLocalFile);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.line).toBe(
      `ISPRAVNO: velicina stabla 6, korijen ${await dailyRootOf(LOG)}; ` +
        "dan 2026-12-31 iz zapisa nije pod potpisom",
    );
    const earlier = write("earlier.json", canonicalizeJcs({ ...record, day: "2026-11-19" }));
    expect((await runCheckpointVerify(args({ checkpoint: earlier }), readLocalFile)).problem).toBe(
      "entry_outside_day",
    );
  });

  it("passes the known-answer note as an empty day, and refuses one entry against it", async () => {
    const kat = { checkpoint: join(dir, "kat.json"), key: join(dir, "kat.pem") };
    expect(
      await runCheckpointVerify(
        args({ ...kat, entries: join(dir, "empty.ndjson") }),
        readLocalFile,
      ),
    ).toEqual({
      exitCode: 0,
      line: `ISPRAVNO: velicina stabla 0, korijen ${EMPTY_ROOT_HEX}; ${UNSIGNED_DAY}`,
      problem: null,
    });
    const one = write("one.ndjson", ndjson([entry(1)]));
    expect(await runCheckpointVerify(args({ ...kat, entries: one }), readLocalFile)).toMatchObject({
      exitCode: 1,
      problem: "count_mismatch",
    });
  });

  it("reads a record whose note text is the longest allowed (4096 B)", async () => {
    const origin = "a".repeat(4048);
    const { bytes } = await createDailyCheckpointService({
      institutionId: INSTITUTION,
      origin,
      readEntries: async () => [],
      signer,
      store,
    }).build(DAY, new AbortController().signal);
    expect(bytes.byteLength).toBeGreaterThan(8192);
    const path = write("longest.json", bytes);
    expect(
      await runCheckpointVerify(
        args({ checkpoint: path, entries: join(dir, "empty.ndjson"), origin }),
        readLocalFile,
      ),
    ).toEqual({
      exitCode: 0,
      line: `ISPRAVNO: velicina stabla 0, korijen ${EMPTY_ROOT_HEX}; ${UNSIGNED_DAY}`,
      problem: null,
    });
  });

  it("refuses a changed, removed and added entry, another origin and another key", async () => {
    const changed = write(
      "changed.ndjson",
      ndjson(LOG.map((e, i) => (i === 2 ? { ...e, digest: "0".repeat(64) } : e))),
    );
    const removed = write("removed.ndjson", ndjson(LOG.slice(1)));
    const added = write("added.ndjson", ndjson([...LOG, entry(30, 9)]));
    for (const [over, problem] of [
      [{ entries: changed }, "root_mismatch"],
      [{ entries: removed }, "count_mismatch"],
      [{ entries: added }, "count_mismatch"],
      [{ origin: "other.example/log" }, "origin_mismatch"],
      [{ key: join(dir, "other.pem") }, "signature_missing"],
    ] as const) {
      expect(await runCheckpointVerify(args(over), readLocalFile)).toEqual({
        exitCode: 1,
        line: `NEISPRAVNO: ${problem}`,
        problem,
      });
    }
  });

  it("refuses a v1 record, bad usage and unreadable files by code", async () => {
    const v1 = write(
      "v1.json",
      '{"count":0,"day":"2026-11-20","keyId":"k","root":"00","signature":"x"}',
    );
    expect((await runCheckpointVerify(args({ checkpoint: v1 }), readLocalFile)).problem).toBe(
      "record_malformed",
    );
    expect(parseCheckpointArgs(args().slice(0, 6))).toBeNull();
    expect(parseCheckpointArgs([...args(), "--origin", ORIGIN])).toBeNull();
    expect(await runCheckpointVerify(["--checkpoint"], readLocalFile)).toEqual({
      exitCode: 1,
      line: CHECKPOINT_USAGE,
      problem: "usage",
    });
    expect(
      (await runCheckpointVerify(args({ key: join(dir, "missing.pem") }), readLocalFile)).problem,
    ).toBe("file_unreadable");
    expect(
      (await runCheckpointVerify(args({ key: join(dir, "entries.ndjson") }), readLocalFile))
        .problem,
    ).toBe("key_invalid");
  });

  it("runs as a real process with no network: 0 for the log, 1 for another key", () => {
    const run = (argv: string[]) =>
      spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", timeout: 30_000 });
    const ok = run(args());
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(
      /^ISPRAVNO: velicina stabla 6, korijen [0-9a-f]{64}; dan 2026-11-20 iz zapisa nije pod potpisom\n$/,
    );
    const wrong = run(args({ key: join(dir, "other.pem") }));
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("signature_missing");
  });
});
