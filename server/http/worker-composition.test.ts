// The composition of the worker process (F4-PM2-R01B): one pool, three
// workers, each of which registers and takes up one record of its own queue.
// The database is a fake that answers by the RPC a statement names; nothing
// here is a real person, document or key.
import { createHash, generateKeyPairSync, sign as signEd25519 } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  createPackageCheckpointRecorder,
  witnessVerifierKey,
  type ReconstructionCheckpointStore,
} from "../evidence/index.ts";
import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";
import type { LogLevel } from "../log/index.ts";
import { buildV2Work, type V2Work } from "../../test-support/v2-work/index.ts";
import { buildV4Work, type V4Work } from "../../test-support/v4-work/index.ts";

import {
  checkpointReplayerFor,
  createWorkerProcess,
  WORKER_ANCHOR_PUBLISH_TOKEN_VARIABLE,
  WORKER_ANCHOR_PUBLISH_URL_VARIABLE,
  WORKER_ANCHOR_WITNESSES_VARIABLE,
  WORKER_DAILY_ROOT_ORIGIN_VARIABLE,
  RETENTION_DATABASE_VARIABLE,
  WORKER_EVIDENCE_DOMAIN_VARIABLE,
  workerEnvironmentProblems,
} from "./worker-composition.ts";
import { createPushSend, PUSH_SEND_TIMEOUT_MS } from "./push/index.ts";

const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const INSTITUTION = "00000000-0000-4000-8000-0000000000a1";
const RECEIPT = "00000000-0000-4000-8000-0000000000b1";
const SUBMISSION = "00000000-0000-4000-8000-0000000000c1";
const EXPORT = "00000000-0000-4000-8000-0000000000e1";
const ENV = {
  WORKER_DATABASE_URL: "postgres://worker:izmisljeno@localhost:5432/ductura",
  [WORKER_EVIDENCE_DOMAIN_VARIABLE]: DOMAIN,
};

/** A row under the database's own column names, which the lint keeps out of code written as properties. */
const columns = (...entries: [string, string][]): Record<string, string> =>
  Object.fromEntries(entries);

type Statement = { text: string; values: unknown[] };

/** A database with one record in each worker's queue and nothing behind it. */
function fakeDatabase() {
  const statements: Statement[] = [];
  const database = {
    query: vi.fn(async (text: string, values: unknown[] = []) => {
      statements.push({ text, values });
      const rows = (): unknown[] => {
        if (text.includes("worker_pending_backlog"))
          return [
            columns(
              ["evidence_domain_id", DOMAIN],
              ["pending_count", "1"],
              ["oldest_created_at", "2026-11-27T10:00:00.000Z"],
            ),
          ];
        if (text.includes("worker_pending_receipts"))
          return [columns(["receipt_id", RECEIPT], ["receipt_payload", "izmisljena-potvrda"])];
        if (text.includes("worker_packages_due_checkpoints"))
          return [{ evidencePackageId: "pkg-a", institutionId: INSTITUTION, segmentCount: "50" }];
        if (text.includes("worker_submissions_to_reconstruct"))
          return [{ submissionId: SUBMISSION }];
        if (text.includes("worker_record_chain_check")) return [{ problems: "0" }];
        // PRAVO-IZVOZ-STUDENT: one approved export of an invented person, with nothing in it.
        if (text.includes("worker_student_data_exports_to_prepare"))
          return [{ exportId: EXPORT, jobRef: "izmisljena-referenca" }];
        if (text.includes("worker_mark_student_data_export_ready"))
          return [{ expiresAt: new Date("2026-12-12T10:00:00.000Z") }];
        if (text.includes("worker_expire_student_data_exports")) return [{ expired: 0 }];
        return [];
      };
      return { rows: rows() };
    }),
  };
  return { database, statements };
}

function build(extra: { closeDatabase?: () => Promise<void> } = {}) {
  const { database, statements } = fakeDatabase();
  const lines: { level: LogLevel; event: string; fields: Record<string, unknown> | undefined }[] =
    [];
  const sign = vi.fn();
  const process = createWorkerProcess(ENV, "/nonexistent", {
    database: database as never,
    evidence: {
      signer: { sign } as never,
      payloads: Object.assign(new InMemoryEvidencePayloadStore(), {
        headImmutable: async () => ({ status: "unavailable", reason: "test" }) as const,
      }) as never,
    },
    log: (level, event, fields) => lines.push({ level, event, fields }),
    closeDatabase: extra.closeDatabase ?? (async () => undefined),
  });
  return { process, database, statements, lines };
}

describe("workerEnvironmentProblems", () => {
  it("is empty for a good configuration", () => {
    expect(workerEnvironmentProblems(ENV)).toEqual([]);
  });

  it.each([
    [{}, 2],
    [{ ...ENV, WORKER_DATABASE_URL: "  " }, 1],
    [{ ...ENV, [WORKER_EVIDENCE_DOMAIN_VARIABLE]: "nije-uuid" }, 1],
    [{ ...ENV, [WORKER_DAILY_ROOT_ORIGIN_VARIABLE]: "" }, 1],
    [{ ...ENV, [WORKER_DAILY_ROOT_ORIGIN_VARIABLE]: "nije+uuid\nizmisljeno" }, 1],
  ])("names the variable and never its value (%#)", (env, count) => {
    const problems = workerEnvironmentProblems(env);
    expect(problems).toHaveLength(count);
    expect(JSON.stringify(problems)).not.toContain("izmisljeno");
    expect(JSON.stringify(problems)).not.toContain("nije-uuid");
  });

  it("names an anchor configuration problem without its value (EVID-JAVNO-SIDRO)", () => {
    const cases: Record<string, string>[] = [
      { [WORKER_ANCHOR_PUBLISH_URL_VARIABLE]: "http://anchor.invalid/izmisljeno" },
      { [WORKER_ANCHOR_WITNESSES_VARIABLE]: "[]" },
      { [WORKER_ANCHOR_PUBLISH_TOKEN_VARIABLE]: "izmisljeno" },
      {
        [WORKER_ANCHOR_PUBLISH_URL_VARIABLE]: "https://anchor.invalid/log",
        [WORKER_ANCHOR_WITNESSES_VARIABLE]: JSON.stringify([
          { vkey: "witness.invalid/izmisljeno+00000000+AAAA", url: "https://witness.invalid" },
        ]),
      },
    ];
    for (const extra of cases) {
      const problems = workerEnvironmentProblems({ ...ENV, ...extra });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^anchor configuration: [a-z_]+$/u);
      expect(JSON.stringify(problems)).not.toContain("izmisljeno");
    }
    expect(
      workerEnvironmentProblems({
        ...ENV,
        [WORKER_ANCHOR_PUBLISH_URL_VARIABLE]: "https://anchor.invalid/log",
      }),
    ).toEqual([]);
  });

  it("a bad configuration builds no worker", () => {
    expect(() => createWorkerProcess({}, "/nonexistent")).toThrow("worker configuration invalid");
  });
});

describe("createWorkerProcess", () => {
  it("registers all three workers over the one database and each takes up its record", async () => {
    const { process, statements, lines } = build();
    await Promise.all([
      process.signing.runPass(),
      process.reconstruction.runPass(),
      process.verdict.runPass(),
    ]);
    const asked = (rpc: string) => statements.filter((s) => s.text.includes(rpc));

    // Signing read the one pending receipt of the configured domain.
    expect(asked("worker_pending_receipts")[0]?.values[0]).toBe(DOMAIN);
    expect(lines.find((l) => l.event === "worker.receipt_signing.pass")?.fields).toMatchObject({
      pendingReceipts: 1,
    });
    // Reconstruction listed the due package and went on to read its chain.
    expect(asked("worker_package_chain")[0]?.values).toEqual([DOMAIN, "pkg-a"]);
    expect(
      lines.find((l) => l.event === "worker.reconstruction_checkpoints.pass")?.fields,
    ).toMatchObject({ packages: 1 });
    // The receipts that waited for a confirmed record are asked for in the same pass (R-203).
    expect(asked("worker_submissions_awaiting_receipt")[0]?.values).toEqual([DOMAIN, 100, null]);
    // The verdict worker listed the submission and went on to read its record.
    expect(asked("worker_submission_record")[0]?.values).toEqual([DOMAIN, SUBMISSION]);
    expect(lines.find((l) => l.event === "worker.submission_verdict.pass")?.fields).toMatchObject({
      listed: 1,
    });
  });

  it("the signing worker sees only the backlog of its own domain", async () => {
    const other = "00000000-0000-4000-8000-0000000000d2";
    const { database, statements } = fakeDatabase();
    const base = database.query.getMockImplementation()!;
    database.query.mockImplementation(async (text: string, values?: unknown[]) => {
      const answer = await base(text, values);
      if (!text.includes("worker_pending_backlog")) return answer;
      return {
        rows: [
          ...answer.rows,
          columns(
            ["evidence_domain_id", other],
            ["pending_count", "3"],
            ["oldest_created_at", "2026-11-27T09:00:00.000Z"],
          ),
        ],
      };
    });
    const lines: { event: string; fields: Record<string, unknown> | undefined }[] = [];
    const process = createWorkerProcess(ENV, "/nonexistent", {
      database: database as never,
      evidence: {
        signer: { sign: vi.fn() } as never,
        payloads: Object.assign(new InMemoryEvidencePayloadStore(), {
          headImmutable: async () => ({ status: "unavailable", reason: "test" }) as const,
        }) as never,
      },
      log: (_level, event, fields) => lines.push({ event, fields }),
      closeDatabase: async () => undefined,
    });
    await process.signing.runPass();
    const pending = statements.filter((s) => s.text.includes("worker_pending_receipts"));
    expect(pending.map((s) => s.values[0])).toEqual([DOMAIN]);
    expect(lines.find((l) => l.event === "worker.receipt_signing.pass")?.fields).toMatchObject({
      pendingReceipts: 1,
    });
  });

  it("start runs a pass of every worker at once and stop ends them and closes the database once", async () => {
    const closeDatabase = vi.fn(async () => undefined);
    const { process, lines } = build({ closeDatabase });
    process.start();
    await vi.waitFor(() => {
      for (const event of [
        "worker.receipt_signing.pass",
        "worker.reconstruction_checkpoints.pass",
        "worker.submission_verdict.pass",
        // PRAVO-IZVOZ-STUDENT: the student data export worker is mounted and started.
        "worker.student_data_export.not_configured",
      ])
        expect(lines.some((l) => l.event === event)).toBe(true);
    });
    await Promise.all([process.stop(), process.stop()]);
    expect(closeDatabase).toHaveBeenCalledOnce();
    // After stop no pass starts.
    expect(await process.signing.runPass()).toBeNull();
    expect(await process.reconstruction.runPass()).toBeNull();
    expect(await process.verdict.runPass()).toBeNull();
    expect(await process.studentDataExport.runPass()).toBeNull();
  });

  it("writes no id, text or key into a log line", async () => {
    const { process, lines } = build();
    await process.signing.runPass();
    await process.reconstruction.runPass();
    await process.verdict.runPass();
    const written = JSON.stringify(lines);
    for (const secret of [RECEIPT, SUBMISSION, INSTITUTION, "izmisljena-potvrda", "pkg-a"])
      expect(written).not.toContain(secret);
  });
});

describe("the nightly chain check of the worker process (EVID-ULOGE-BAZE)", () => {
  const LOGS_READER = "LOGS_READER_DATABASE_URL";
  const logsCheck = () => ({
    check: vi.fn(async () => ({ status: "checked" as const, chain: 0, separation: 1 })),
  });

  function buildWith(
    env: Record<string, string>,
    logsChainCheck?: ReturnType<typeof logsCheck> | null,
  ) {
    const { database, statements } = fakeDatabase();
    const lines: { level: LogLevel; event: string; fields: Record<string, unknown> | undefined }[] =
      [];
    const process = createWorkerProcess(env, "/nonexistent", {
      database: database as never,
      evidence: {
        signer: { sign: vi.fn() } as never,
        payloads: new InMemoryEvidencePayloadStore() as never,
      },
      log: (level, event, fields) => lines.push({ level, event, fields }),
      closeDatabase: async () => undefined,
      ...(logsChainCheck === undefined ? {} : { logsChainCheck }),
    });
    return { process, statements, lines };
  }

  it("is mounted and asks the worker's own database for today's slot", async () => {
    const { process, statements, lines } = buildWith(ENV);
    const summary = await process.chainCheck.runPass();
    const call = statements.find((s) => s.text.includes("worker_record_chain_check"));
    expect(call?.values).toEqual([summary?.slot]);
    expect(summary).toMatchObject({ evidence: 0, logsConfigured: false });
    expect(lines.find((l) => l.event === "worker.chain_check.pass")?.level).toBe("info");
  });

  it("without LOGS_READER_DATABASE_URL checks the main database only", async () => {
    const { process } = buildWith({ ...ENV, [LOGS_READER]: "  " });
    expect(await process.chainCheck.runPass()).toMatchObject({
      logsConfigured: false,
      logChain: null,
    });
  });

  it("with LOGS_READER_DATABASE_URL also checks the logs database", async () => {
    vi.stubEnv(LOGS_READER, "");
    try {
      // The registry's reader pool reads the process environment, here empty,
      // so the check answers without dialling anything.
      const { process, lines } = buildWith({
        ...ENV,
        [LOGS_READER]: "postgres://reader:izmisljeno@localhost:5432/ductus_logs",
      });
      expect(await process.chainCheck.runPass()).toMatchObject({
        logsConfigured: true,
        logChain: null,
      });
      expect(lines.some((l) => l.event === "worker.chain_check.unavailable")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("raises the alarm with the logs check it is given", async () => {
    const logs = logsCheck();
    const { process, lines } = buildWith(ENV, logs);
    expect(await process.chainCheck.runPass()).toMatchObject({
      logsConfigured: true,
      logSeparation: 1,
    });
    expect(logs.check).toHaveBeenCalledOnce();
    expect(lines.find((l) => l.event === "worker.chain_check.alarm")?.level).toBe("error");
  });

  it("start runs it with the others and stop ends it", async () => {
    const { process, lines } = buildWith(ENV);
    process.start();
    await vi.waitFor(() =>
      expect(lines.some((l) => l.event === "worker.chain_check.pass")).toBe(true),
    );
    await process.stop();
    expect(await process.chainCheck.runPass()).toBeNull();
  });
});

// SRV-33B-POTROSACI: the checkpoint recorder of the worker over a real record
// of a work of document v2, which records ductus-edit-steps-v1 (v4 §9 t. 9).
// Before, schema 2 had no replayer and every such package was left alone.
describe("the reconstruction checkpoints of a work of document v2", () => {
  const V2_ZERO =
    '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":2,"sources":[]}';
  const PACKAGE = "paket-izmisljeni-v2-radnik";

  async function recordV2(work: V2Work) {
    const store = new InMemoryEvidencePayloadStore();
    for (const [index, canonicalPayload] of work.segments.entries()) {
      await store.putImmutable({
        institutionId: INSTITUTION,
        evidencePackageId: PACKAGE,
        segmentHash: work.hashes[index]!,
        canonicalPayload,
      });
    }
    const rows: { revision: number; contentHash: string; body: string }[] = [];
    const checkpoints: ReconstructionCheckpointStore = {
      readAtOrBefore: async () => ({ status: "none" }),
      async record({ checkpoint }) {
        rows.push(checkpoint);
        return { status: "recorded" };
      },
    };
    const recorder = createPackageCheckpointRecorder<unknown>({
      source: {
        readChain: async () => ({
          status: "found",
          chain: {
            headSegmentHash: work.head.segmentHash,
            segmentHashes: [...work.hashes],
            initialDocument: V2_ZERO,
          },
        }),
      },
      payloads: store,
      store: checkpoints,
      replayerFor: checkpointReplayerFor,
      interval: 1,
    });
    const outcome = await recorder.recordPackage({
      evidencePackageId: PACKAGE,
      institutionId: INSTITUTION,
    });
    return { outcome, rows };
  }

  it("writes the checkpoint of every revision, each the document the record reproduces", async () => {
    const work = await buildV2Work();
    const { outcome, rows } = await recordV2(work);
    expect(outcome).toStrictEqual({ status: "recorded", written: 3 });
    expect(rows.map(({ revision, body }) => [revision, body])).toStrictEqual([
      [1, work.documents[1]],
      [2, work.documents[2]],
      [3, work.documents[3]],
    ]);
  });

  it("leaves a v2 package alone whose later segment names another format", async () => {
    const work = await buildV2Work({
      formats: ["ductus-edit-steps-v1", "ductus-edit-steps-v3"],
    });
    const { outcome, rows } = await recordV2(work);
    expect(outcome).toStrictEqual({ status: "skipped", reason: "not_reproducible" });
    expect(rows).toStrictEqual([]);
  });

  it("replays schema 1 (or none) with v1 steps over v1, schema 2 with v1 steps over v2, 3 to 5 with their own steps, and no other", () => {
    const v1 =
      '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":1}';
    for (const version of [null, 1, 2]) {
      expect(checkpointReplayerFor(version)?.transactionFormat).toBe("ductus-edit-steps-v1");
    }
    expect(() => checkpointReplayerFor(1)!.load(JSON.parse(v1))).not.toThrow();
    expect(() => checkpointReplayerFor(2)!.load(JSON.parse(V2_ZERO))).not.toThrow();
    expect(() => checkpointReplayerFor(2)!.load(JSON.parse(v1))).toThrow();
    expect(() => checkpointReplayerFor(1)!.load(JSON.parse(V2_ZERO))).toThrow();
    expect(checkpointReplayerFor(3)?.transactionFormat).toBe("ductus-edit-steps-v3");
    expect(checkpointReplayerFor(4)?.transactionFormat).toBe("ductus-edit-steps-v4");
    expect(checkpointReplayerFor(5)?.transactionFormat).toBe("ductus-edit-steps-v5");
    for (const version of [0, 6]) expect(checkpointReplayerFor(version)).toBeNull();
  });
});

// KR-V4-SRV (codex P2 on SRV#1147): student.work.open opens every new text work
// at revision 0 of document v4 (20261221230000_open_work_v4.sql). Before, the
// worker had no replayer for schema 4 and left every such package alone
// (`unsupported_document`), so a new work never had a checkpoint.
describe("the reconstruction checkpoints of a work of document v4", () => {
  const V4_ZERO =
    '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}';
  const PACKAGE = "paket-izmisljeni-v4-radnik";

  async function recordV4(work: V4Work) {
    const store = new InMemoryEvidencePayloadStore();
    for (const [index, canonicalPayload] of work.segments.entries()) {
      await store.putImmutable({
        institutionId: INSTITUTION,
        evidencePackageId: PACKAGE,
        segmentHash: work.hashes[index]!,
        canonicalPayload,
      });
    }
    const rows: { revision: number; contentHash: string; body: string }[] = [];
    const checkpoints: ReconstructionCheckpointStore = {
      readAtOrBefore: async () => ({ status: "none" }),
      async record({ checkpoint }) {
        rows.push(checkpoint);
        return { status: "recorded" };
      },
    };
    const recorder = createPackageCheckpointRecorder<unknown>({
      source: {
        readChain: async () => ({
          status: "found",
          chain: {
            headSegmentHash: work.head.segmentHash,
            segmentHashes: [...work.hashes],
            initialDocument: V4_ZERO,
          },
        }),
      },
      payloads: store,
      store: checkpoints,
      replayerFor: checkpointReplayerFor,
      interval: 1,
    });
    const outcome = await recorder.recordPackage({
      evidencePackageId: PACKAGE,
      institutionId: INSTITUTION,
    });
    return { outcome, rows };
  }

  it("writes the checkpoint of every revision of a new v4 work, each the document the record reproduces", async () => {
    const work = await buildV4Work();
    expect(work.documents[0]).toBe(V4_ZERO);
    const { outcome, rows } = await recordV4(work);
    expect(outcome).toStrictEqual({ status: "recorded", written: 3 });
    expect(rows.map(({ revision, body }) => [revision, body])).toStrictEqual([
      [1, work.documents[1]],
      [2, work.documents[2]],
      [3, work.documents[3]],
    ]);
    expect(JSON.parse(rows[2]!.body)).toMatchObject({ schemaVersion: 4 });
  });

  it("leaves a v4 package alone whose later segment names another format", async () => {
    const work = await buildV4Work({
      formats: ["ductus-edit-steps-v4", "ductus-edit-steps-v1"],
    });
    const { outcome, rows } = await recordV4(work);
    expect(outcome).toStrictEqual({ status: "skipped", reason: "not_reproducible" });
    expect(rows).toStrictEqual([]);
  });
});

// EVID-DNEVNI-ZIG: the daily checkpoint worker is built with the others; its
// TSAs are reached only through the injected fetch, and only once an origin
// is configured.
describe("daily checkpoint worker of the process", () => {
  const CHECKPOINT_ENV = { ...ENV, [WORKER_DAILY_ROOT_ORIGIN_VARIABLE]: "ductus.example/log" };

  function signer() {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const envelope = { algorithm: "Ed25519", keyId: "izmisljeni-kljuc", keyVersion: "v1" } as const;
    return {
      sign: async (message: Uint8Array) => ({
        ok: true as const,
        value: {
          ...envelope,
          signatureEncoding: "raw" as const,
          signatureBase64Url: signEd25519(null, message, privateKey).toString("base64url"),
        },
      }),
      publicVerificationKey: async () => ({
        ok: true as const,
        value: {
          ...envelope,
          encoding: "spki-der" as const,
          keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
        },
      }),
    };
  }

  function buildDaily(env: Record<string, string>, anchorFetch?: typeof fetch) {
    const { database, statements } = fakeDatabase();
    const base = database.query.getMockImplementation()!;
    database.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes("worker_evidence")) statements.push({ text, values });
      if (text.includes("worker_evidence_domain_institution"))
        return { rows: [{ institutionId: INSTITUTION }] };
      if (text.includes("worker_evidence_log_entries"))
        return {
          rows: [
            {
              receiptId: SUBMISSION,
              acceptedAt: "2026-11-20T08:00:00.000001Z",
              digest: "a".repeat(64),
            },
          ],
        };
      return base(text, values);
    });
    const lines: { level: LogLevel; event: string; fields: Record<string, unknown> | undefined }[] =
      [];
    // Every TSA answers 503: no stamp, so the gap and the alarm are written.
    const tsaFetch = vi.fn(async () => new Response(null, { status: 503 }));
    const payloads = Object.assign(new InMemoryEvidencePayloadStore(), {
      headImmutable: async () => ({ status: "unavailable", reason: "test" }) as const,
    });
    const process = createWorkerProcess(env, "/nonexistent", {
      database: database as never,
      evidence: { signer: signer() as never, payloads: payloads as never },
      log: (level, event, fields) => lines.push({ level, event, fields }),
      closeDatabase: async () => undefined,
      tsaClient: { fetch: tsaFetch, sleep: async () => undefined },
      ...(anchorFetch ? { anchorFetch } : {}),
    });
    return { process, statements, lines, tsaFetch };
  }

  it("reads the log of its own domain, stores the checkpoint and calls the TSAs through the injected fetch", async () => {
    const { process, statements, lines, tsaFetch } = buildDaily(CHECKPOINT_ENV);
    const summary = await process.dailyRoot.runPass();
    expect(summary).toMatchObject({ job: "ran", treeSize: 1, stamped: false });
    const read = statements.find((s) => s.text.includes("worker_evidence_log_entries"));
    expect(read?.values[0]).toBe(DOMAIN);
    expect(tsaFetch).toHaveBeenCalled();
    expect(lines.some((l) => l.event === "worker.daily_root.time_stamp_alarm")).toBe(true);
    await process.stop();
  });

  it("without an origin runs no job and no TSA, and says what is missing", async () => {
    const { process, statements, lines, tsaFetch } = buildDaily({ ...ENV });
    expect((await process.dailyRoot.runPass())?.job).toBe("not_configured");
    expect(statements.some((s) => s.text.includes("worker_evidence_log_entries"))).toBe(false);
    expect(tsaFetch).not.toHaveBeenCalled();
    expect(lines.find((l) => l.event === "worker.daily_root.not_configured")?.fields).toMatchObject(
      {
        missing: ["origin"],
      },
    );
    await process.stop();
  });

  // EVID-JAVNO-SIDRO: the destination and witnesses come only from the operator's variables.
  it("with a destination publishes the day's note and asks the witness through the injected fetch", async () => {
    const { publicKey } = generateKeyPairSync("ed25519");
    const vkey = witnessVerifierKey({
      name: "witness.invalid/w1",
      publicKey: new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(12)),
    });
    const calls: { url: string; method: string; body: string }[] = [];
    const anchorFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "", body: String(init?.body ?? "") });
      // The witness is down; the destination takes the note.
      return new Response(null, { status: init?.method === "PUT" ? 201 : 503 });
    });
    const { process, lines } = buildDaily(
      {
        ...CHECKPOINT_ENV,
        [WORKER_ANCHOR_PUBLISH_URL_VARIABLE]: "https://anchor.invalid/log/",
        [WORKER_ANCHOR_WITNESSES_VARIABLE]: JSON.stringify([
          { vkey, url: "https://witness.invalid/w1" },
        ]),
      },
      anchorFetch as typeof fetch,
    );
    await process.dailyRoot.runPass();
    expect(calls.map((c) => [c.method, c.url.replace(/\d{4}-\d{2}-\d{2}/u, "DAY")])).toEqual([
      ["POST", "https://witness.invalid/w1/add-checkpoint"],
      ["PUT", "https://anchor.invalid/log/DAY.checkpoint"],
    ]);
    expect(calls[0]!.body.startsWith("old 0\n\nductus.example/log\n1\n")).toBe(true);
    expect(calls[1]!.body.startsWith("ductus.example/log\n1\n")).toBe(true);
    const alarm = lines.find((l) => l.event === "worker.daily_root.anchor_alarm");
    expect(alarm?.fields).toMatchObject({ kind: "witness_missing", codes: ["witness_http_error"] });
    await process.stop();
  });

  it("without a destination never reaches the anchor's network", async () => {
    const anchorFetch = vi.fn(async () => new Response(null, { status: 201 }));
    const { process } = buildDaily(CHECKPOINT_ENV, anchorFetch as typeof fetch);
    await process.dailyRoot.runPass();
    expect(anchorFetch).not.toHaveBeenCalled();
    await process.stop();
  });
});

describe("the student data export of the worker process (PRAVO-IZVOZ-STUDENT)", () => {
  const exportStatements = (statements: Statement[]) =>
    statements.filter((s) => s.text.includes("student_data_export")).map((s) => s.text);

  it("prepares nothing without a delivery channel, an origin and a package directory, and names them", async () => {
    const { process, statements, lines } = build();
    expect(await process.studentDataExport.runPass()).toMatchObject({
      status: "not_configured",
      ready: 0,
      missing: ["delivery", "origin", "storage"],
    });
    const asked = exportStatements(statements);
    expect(asked.some((text) => text.includes("worker_expire_student_data_exports"))).toBe(true);
    expect(asked.some((text) => text.includes("to_prepare"))).toBe(false);
    expect(asked.some((text) => text.includes("mark_student_data_export_ready"))).toBe(false);
    expect(lines.at(-1)).toMatchObject({
      level: "warn",
      event: "worker.student_data_export.not_configured",
    });
  });

  it("with all three, stores the package in the configured directory and delivers the link once", async () => {
    const directory = await mkdtemp(join(tmpdir(), "izvoz-radnik-"));
    try {
      const { database, statements } = fakeDatabase();
      const lines: string[] = [];
      const deliver = vi.fn(async () => undefined);
      const process = createWorkerProcess(
        { ...ENV, ...columns(["DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY", directory]) },
        "/nonexistent",
        {
          database: database as never,
          evidence: {
            signer: { sign: vi.fn() } as never,
            payloads: new InMemoryEvidencePayloadStore() as never,
          },
          log: (level, event, fields) => lines.push(JSON.stringify({ level, event, fields })),
          closeDatabase: async () => undefined,
          appOrigin: "https://ustanova.invalid",
          deliverStudentDataExportLink: deliver,
        },
      );
      expect(await process.studentDataExport.runPass()).toMatchObject({
        status: "ran",
        ready: 1,
        failures: [],
        missing: [],
      });
      expect(await readdir(directory)).toEqual([`${EXPORT}.zip`]);
      expect(deliver).toHaveBeenCalledOnce();
      const [link] = deliver.mock.calls[0] as unknown as [{ exportId: string; token: string }];
      expect(link.exportId).toBe(EXPORT);
      expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      // Only the token's SHA-256 reaches the database, never the token.
      const marked = statements.find((s) => s.text.includes("mark_student_data_export_ready"))!;
      expect(marked.values[0]).toBe(EXPORT);
      expect(Buffer.from(marked.values[1] as Buffer).toString("hex")).toBe(
        createHash("sha256").update(link.token, "utf8").digest("hex"),
      );
      expect(JSON.stringify(statements)).not.toContain(link.token);
      const written = lines.join("\n");
      for (const secret of [EXPORT, link.token, "izmisljena-referenca"])
        expect(written).not.toContain(secret);
      await process.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

// PIL-PRIJAVA-PROBLEMA-SRV (Codex P1 on #1479): the problem reports' purge is
// registered in the real worker process, over the retention login, and runs
// once a day for the slot that starts at midnight UTC.
describe("the retention worker of the process (PIL-PRIJAVA-PROBLEMA-SRV)", () => {
  function buildRetention(retentionDatabase: unknown, env: Record<string, string> = ENV) {
    const { database, statements: workerStatements } = fakeDatabase();
    const lines: { level: LogLevel; event: string; fields: Record<string, unknown> | undefined }[] =
      [];
    const process = createWorkerProcess(env, "/nonexistent", {
      database: database as never,
      evidence: {
        signer: { sign: vi.fn() } as never,
        payloads: new InMemoryEvidencePayloadStore() as never,
      },
      log: (level, event, fields) => lines.push({ level, event, fields }),
      closeDatabase: async () => undefined,
      ...(retentionDatabase === undefined ? {} : { retentionDatabase: retentionDatabase as never }),
    });
    return { process, lines, workerStatements };
  }

  function fakeRetention() {
    // What the pool runs by itself is committed; a borrowed connection serves only the dry run.
    const statements: Statement[] = [];
    const borrowed: Statement[] = [];
    const answer = (into: Statement[]) =>
      vi.fn(async (text: string, values: unknown[] = []) => {
        into.push({ text, values });
        return { rows: [{ deleted: 2 }] };
      });
    const pool = {
      query: answer(statements),
      connect: vi.fn(async () => ({ query: answer(borrowed), release: vi.fn() })),
    };
    return { pool, statements, borrowed };
  }

  it("registers both jobs over the retention login, purges the reports and only counts the keys", async () => {
    const { pool, statements, borrowed } = fakeRetention();
    const { process, lines, workerStatements } = buildRetention(pool);
    expect(process.retention.jobs).toEqual(["purge_problem_reports", "purge_request_keys"]);
    const runs = await process.retention.runPass();
    expect(runs).toHaveLength(2);
    const slot = new Date(runs![0]!.slot);
    expect(slot.getTime() % 86_400_000).toBe(0);
    expect(runs![0]).toMatchObject({ job: "purge_problem_reports", mode: "execute", count: 2 });
    // The cut is the slot minus the 180 days of identity.problem_report_retention().
    const cut = new Date(slot.getTime() - 180 * 86_400_000).toISOString();
    // ARH-C1: once an hour, keys older than 24 hours; counted and rolled back.
    const hour = new Date(runs![1]!.slot);
    expect(hour.getTime() % 3_600_000).toBe(0);
    expect(runs![1]).toMatchObject({ job: "purge_request_keys", mode: "dry-run", count: 2 });
    const keysCut = new Date(hour.getTime() - 24 * 3_600_000).toISOString();
    expect(statements).toEqual([
      { text: "SELECT identity.purge_problem_reports($1::timestamptz) AS deleted", values: [cut] },
    ]);
    expect(borrowed).toEqual([
      { text: "BEGIN", values: [] },
      { text: "SELECT app.purge_request_keys($1::timestamptz) AS deleted", values: [keysCut] },
      { text: "ROLLBACK", values: [] },
    ]);
    expect(
      workerStatements.some((s) => /purge_(?:problem_reports|request_keys)/u.test(s.text)),
    ).toBe(false);
    expect(lines.find((l) => l.event === "worker.retention.run")).toMatchObject({
      level: "info",
      fields: { job: "purge_problem_reports", count: 2 },
    });
    // A second pass of the same slot purges nothing more.
    await process.retention.runPass();
    expect(statements).toHaveLength(1);
    await process.stop();
  });

  it("start runs the purge with the other workers and stop ends it", async () => {
    const { pool, statements } = fakeRetention();
    const { process } = buildRetention(pool);
    process.start();
    await vi.waitFor(() => expect(statements).toHaveLength(1));
    await process.stop();
    expect(await process.retention.runPass()).toBeNull();
  });

  it("without the retention login registers nothing, purges nothing and says so on start", async () => {
    const { process, lines, workerStatements } = buildRetention(undefined, ENV);
    expect(process.retention.jobs).toEqual([]);
    // SRV-PUSH: built and off while its switch is off.
    expect(process.push.enabled).toBe(false);
    process.start();
    await process.stop();
    expect(lines.find((l) => l.event === "worker.retention.not_configured")).toEqual({
      level: "warn",
      event: "worker.retention.not_configured",
      fields: { jobs: ["purge_problem_reports", "purge_request_keys"] },
    });
    expect(
      workerStatements.some((s) => /purge_(?:problem_reports|request_keys)/u.test(s.text)),
    ).toBe(false);
  });

  it("with RETENTION_DATABASE_URL set registers the job over the registry's retention pool", () => {
    const { process } = buildRetention(undefined, {
      ...ENV,
      [RETENTION_DATABASE_VARIABLE]: "postgres://retention:izmisljeno@localhost:5432/ductura",
    });
    expect(RETENTION_DATABASE_VARIABLE).toBe("RETENTION_DATABASE_URL");
    expect(process.retention.jobs).toEqual(["purge_problem_reports", "purge_request_keys"]);
  });
});

// SRV-DNEVNIK-WORKER-PRAVA: the nightly check of the writing record is
// mounted in the real worker process, over the worker's own login and its
// functions for parts of a work (IP-17), and runs once a day for the slot from midnight UTC.
describe("the nightly chain check of the process (SRV-DNEVNIK-WORKER-PRAVA)", () => {
  function buildNightly() {
    const { database, statements } = fakeDatabase();
    const lines: { level: LogLevel; event: string; fields: Record<string, unknown> | undefined }[] =
      [];
    const process = createWorkerProcess(ENV, "/nonexistent", {
      database: database as never,
      evidence: {
        signer: { sign: vi.fn() } as never,
        payloads: new InMemoryEvidencePayloadStore() as never,
      },
      log: (level, event, fields) => lines.push({ level, event, fields }),
      closeDatabase: async () => undefined,
      retentionDatabase: null,
    });
    return { process, lines, statements };
  }

  it("registers evidence_nightly_chain_check and asks the worker's domain for the parts that wait", async () => {
    const { process, lines, statements } = buildNightly();
    expect(process.nightlyChainCheck.jobs).toEqual(["evidence_nightly_chain_check"]);
    const runs = await process.nightlyChainCheck.runPass();
    expect(runs).toHaveLength(1);
    expect(runs![0]).toMatchObject({
      job: "evidence_nightly_chain_check",
      mode: "dry-run",
      count: 0,
      code: null,
    });
    const slot = new Date(runs![0]!.slot);
    expect(slot.getTime() % 86_400_000).toBe(0);
    const listed = statements.filter((s) => s.text.includes("app.worker_packages_next_chain_part"));
    expect(listed.length).toBeGreaterThan(0);
    // The domain, the version of the check, the size of a part, from the first work, one page.
    expect(listed[0]!.values).toEqual([
      ENV.WORKER_EVIDENCE_DOMAIN_ID,
      1,
      10_000,
      33_554_432,
      "",
      500,
    ]);
    expect(lines.find((l) => l.event === "evidence.nightly_chain_check.pass")).toMatchObject({
      level: "info",
      fields: { checked: 0, broken: 0, unverified: 0, waitingParts: 0 },
    });
    expect(lines.find((l) => l.event === "worker.nightly_chain_check.run")).toMatchObject({
      fields: { job: "evidence_nightly_chain_check", count: 0 },
    });
    await process.stop();
  });

  it("start runs the check with the other workers and stop ends it", async () => {
    const { process, statements } = buildNightly();
    process.start();
    await vi.waitFor(() =>
      expect(statements.some((s) => s.text.includes("app.worker_packages_next_chain_part"))).toBe(
        true,
      ),
    );
    await process.stop();
    expect(await process.nightlyChainCheck.runPass()).toBeNull();
  });
});

describe("SRV-PUSH in the worker process", () => {
  it("posts once, never follows a redirect, bounds the time and answers the status", async () => {
    const calls: [string, RequestInit][] = [];
    const send = createPushSend((async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response("ignored", { status: 201 });
    }) as typeof fetch);
    const body = new Uint8Array([1, 2, 3]);
    expect(await send("https://fcm.googleapis.com/fcm/send/demo", { ttl: "60" }, body)).toBe(201);
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe("https://fcm.googleapis.com/fcm/send/demo");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.headers).toEqual({ ttl: "60" });
    expect(init.body).toBe(body);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(PUSH_SEND_TIMEOUT_MS).toBe(10_000);
  });

  it("a network error or a redirect refused is no answer, never a throw", async () => {
    const send = createPushSend((async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    expect(await send("https://fcm.googleapis.com/fcm/send/demo", {}, new Uint8Array())).toBe(
      "no_answer",
    );
  });

  it("the switch is off, so the environment's VAPID variables are not even checked", () => {
    expect(
      workerEnvironmentProblems({
        WORKER_DATABASE_URL: "postgres://127.0.0.1/demo",
        [WORKER_EVIDENCE_DOMAIN_VARIABLE]: "00000000-0000-4000-8000-000000000001",
        ["PUSH_VAPID_PRIVATE_KEY"]: "not-a-key",
      }),
    ).toEqual([]);
  });
});
