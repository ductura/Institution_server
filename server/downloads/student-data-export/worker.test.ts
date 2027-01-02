// PRAVO-IZVOZ-STUDENT: the worker that runs the student data export job in
// passes. Without a delivery channel, an origin or a storage it prepares
// nothing (the approved exports wait) but still expires old links and sweeps
// old packages, and names what is missing; with all three it prepares,
// stores and delivers; every pass sweeps packages older than exactly 24
// hours; a log line never carries an export id or a token; start runs a pass
// now and then one every interval, and stop ends the loop. Every value is
// invented (test-support/portable-record).
import { describe, expect, it, vi } from "vitest";

import type { LogLevel } from "../../log/index.ts";
import { LABELS, ORIGIN } from "../../../test-support/portable-record/index.ts";

import {
  createStudentDataExportJobWorker,
  STUDENT_DATA_EXPORT_NOT_CONFIGURED_EVENT,
  STUDENT_DATA_EXPORT_PACKAGE_TTL_MS,
  STUDENT_DATA_EXPORT_PASS_EVENT,
  type OwnStudentDataExportJobPort,
  type StudentDataExportJobPort,
  type StudentDataExportLink,
  type StudentDataExportWorkerDeps,
  type StudentDataExportWorkerStorage,
} from "./index.ts";

const EXPORT_A = "00000000-0000-4000-8000-00000000e0a1";
const NOW = new Date("2026-12-11T10:00:00.000Z");
const EXPIRES = "2026-12-12T10:00:00.000Z";

function exportsPort(overrides: Partial<StudentDataExportJobPort> = {}) {
  const port = {
    toPrepare: vi.fn(async () => ({
      status: "ok" as const,
      jobs: [{ exportId: EXPORT_A, jobRef: "izmisljena-referenca" }],
    })),
    contents: vi.fn(async () => ({
      status: "ok" as const,
      contents: { submissions: [], notes: [], accessLog: [] },
    })),
    markReady: vi.fn(async () => ({ status: "ok" as const, expiresAt: EXPIRES })),
    expire: vi.fn(async () => ({ status: "ok" as const, expired: 2 })),
    ...overrides,
  };
  return port;
}

function memoryStorage(removed = 1) {
  const packages = new Map<string, Uint8Array>();
  const storage = {
    put: vi.fn(async (exportId: string, bytes: Uint8Array) => {
      packages.set(exportId, bytes);
    }),
    removeWrittenBefore: vi.fn(async (_cutoff: Date) => removed),
  } satisfies StudentDataExportWorkerStorage;
  return { storage, packages };
}

type Line = { level: LogLevel; event: string; fields: Record<string, unknown> | undefined };

function build(overrides: Partial<StudentDataExportWorkerDeps> = {}) {
  const lines: Line[] = [];
  const exports = exportsPort();
  const { storage, packages } = memoryStorage();
  const delivered: StudentDataExportLink[] = [];
  const worker = createStudentDataExportJobWorker({
    exports,
    storage,
    deliver: async (link) => {
      delivered.push(link);
    },
    origin: ORIGIN,
    labels: LABELS,
    log: (level, event, fields) => lines.push({ level, event, fields }),
    now: () => NOW,
    randomToken: () => new Uint8Array(32).fill(7),
    ...overrides,
  });
  return { worker, lines, exports, storage, packages, delivered };
}

describe("createStudentDataExportJobWorker", () => {
  it("prepares, stores and delivers each approved export, then sweeps packages older than 24 hours", async () => {
    const { worker, lines, exports, storage, packages, delivered } = build();
    const pass = await worker.runPass();
    expect(pass).toEqual({
      status: "ran",
      ready: 1,
      expired: 2,
      removed: 1,
      failures: [],
      missing: [],
    });
    expect(exports.toPrepare).toHaveBeenCalledOnce();
    expect(packages.get(EXPORT_A)?.byteLength).toBeGreaterThan(0);
    expect(delivered).toEqual([
      { exportId: EXPORT_A, token: Buffer.alloc(32, 7).toString("base64url"), expiresAt: EXPIRES },
    ]);
    // The artefact's own deadline: exactly 24 hours before now (export-recipient-v1 §6, C7).
    expect(storage.removeWrittenBefore).toHaveBeenCalledWith(
      new Date(NOW.getTime() - STUDENT_DATA_EXPORT_PACKAGE_TTL_MS),
    );
    expect(STUDENT_DATA_EXPORT_PACKAGE_TTL_MS).toBe(86_400_000);
    expect(lines).toEqual([
      {
        level: "info",
        event: STUDENT_DATA_EXPORT_PASS_EVENT,
        fields: { ready: 1, expired: 2, removed: 1, failures: [], missing: [] },
      },
    ]);
  });

  it.each([
    [{ deliver: null }, ["delivery"]],
    [{ origin: null }, ["origin"]],
    [{ storage: null }, ["storage"]],
    [{ deliver: null, origin: null, storage: null }, ["delivery", "origin", "storage"]],
  ] as const)(
    "without %o it prepares nothing, still expires old links and names what is missing",
    async (missingDeps, missing) => {
      const { worker, lines, exports, packages, delivered } = build(missingDeps);
      const pass = await worker.runPass();
      expect(pass).toMatchObject({ status: "not_configured", ready: 0, expired: 2, missing });
      // No approved export is touched: a link nobody can be handed would only expire.
      expect(exports.toPrepare).not.toHaveBeenCalled();
      expect(exports.contents).not.toHaveBeenCalled();
      expect(exports.markReady).not.toHaveBeenCalled();
      expect(exports.expire).toHaveBeenCalledOnce();
      expect(packages.size).toBe(0);
      expect(delivered).toEqual([]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: "warn",
        event: STUDENT_DATA_EXPORT_NOT_CONFIGURED_EVENT,
        fields: { missing },
      });
    },
  );

  it("still sweeps old packages when only the delivery channel is missing", async () => {
    const { worker, storage } = build({ deliver: null });
    expect(await worker.runPass()).toMatchObject({ removed: 1 });
    expect(storage.removeWrittenBefore).toHaveBeenCalledOnce();
  });

  it("reports an expiry or a sweep that fails as closed reasons and warns", async () => {
    const { storage } = memoryStorage();
    storage.removeWrittenBefore.mockRejectedValueOnce(new Error("/tajni/put/izmisljeno"));
    const { worker, lines } = build({
      deliver: null,
      storage,
      exports: exportsPort({
        expire: vi.fn(async () => {
          throw new Error("postgres://izmisljeno");
        }),
      }),
    });
    expect(await worker.runPass()).toMatchObject({
      expired: 0,
      removed: 0,
      failures: ["expire_unavailable", "sweep_failed"],
    });
    expect(JSON.stringify(lines)).not.toContain("izmisljeno");
  });

  it("warns on a failed export without its id or token", async () => {
    const { worker, lines } = build({
      deliver: async () => {
        throw new Error(EXPORT_A);
      },
    });
    expect(await worker.runPass()).toMatchObject({ ready: 0, failures: ["delivery_failed"] });
    expect(lines[0]).toMatchObject({ level: "warn", event: STUDENT_DATA_EXPORT_PASS_EVENT });
    const written = JSON.stringify(lines);
    expect(written).not.toContain(EXPORT_A);
    expect(written).not.toContain(Buffer.alloc(32, 7).toString("base64url"));
    expect(written).not.toContain("izmisljena-referenca");
  });

  it("start runs a pass now and then every interval; stop ends the loop and joins the running pass", async () => {
    const scheduled: { run: () => void; ms: number }[] = [];
    const cleared: unknown[] = [];
    const { worker, exports } = build({
      intervalMs: 5_000,
      timers: {
        setTimeout: (run, ms) => {
          scheduled.push({ run, ms });
          return scheduled.length;
        },
        clearTimeout: (handle) => cleared.push(handle),
      },
    });
    worker.start();
    worker.start();
    expect(scheduled.map((s) => s.ms)).toEqual([0]);
    scheduled[0]!.run();
    await vi.waitFor(() => expect(scheduled.map((s) => s.ms)).toEqual([0, 5_000]));
    expect(exports.toPrepare).toHaveBeenCalledOnce();
    await worker.stop();
    expect(cleared).toEqual([2]);
    expect(await worker.runPass()).toBeNull();
    scheduled[1]!.run();
    expect(exports.toPrepare).toHaveBeenCalledOnce();
  });

  it("refuses an interval out of range and a missing port", () => {
    for (const intervalMs of [0, -1, 1.5, 3_600_001])
      expect(() => build({ intervalMs })).toThrow(RangeError);
    expect(() => build({ log: undefined as never })).toThrow(TypeError);
    expect(() => build({ exports: {} as never })).toThrow(TypeError);
  });
});

// NF-S-IZVOZ-SVE-SRV: the exports a person asked for themselves need no delivery
// channel: the person already holds the link, so they are prepared without one.
describe("createStudentDataExportJobWorker with own exports", () => {
  const EXPORT_OWN = "00000000-0000-4000-8000-00000000e0b1";
  function ownPort(overrides: Partial<OwnStudentDataExportJobPort> = {}) {
    return {
      contents: vi.fn(async () => ({
        status: "ok" as const,
        contents: { submissions: [], notes: [], accessLog: [] },
      })),
      ownToPrepare: vi.fn(async () => ({ status: "ok" as const, exportIds: [EXPORT_OWN] })),
      ownReads: vi.fn(async () => ({
        status: "ok" as const,
        reads: {
          ...{ works: [], submissionDocuments: [], declarations: [], keys: [] },
          ...NOTHING_ELSE,
        },
      })),
      markOwnReady: vi.fn(async () => ({ status: "ok" as const, expiresAt: EXPIRES })),
      ...overrides,
    };
  }
  const options = {
    docxLabels: {} as never,
    convertPdf: null,
    readme: "Izmišljena obavijest.",
    notPrinted: "Izmišljena oznaka.",
    files: null,
  };
  const NOTHING_ELSE = { pictures: [], drawings: [], researchAttachments: [], versions: [] };

  it("prepares, stores and marks ready an own export without a delivery channel", async () => {
    const own = ownPort();
    const { worker, packages, exports, lines } = build({
      deliver: null,
      own: { exports: own, options },
    });
    const pass = await worker.runPass();
    expect(pass).toMatchObject({ status: "not_configured", ready: 1, failures: [] });
    expect(pass?.missing).toEqual(["delivery"]);
    // The clerk's exports still wait for their channel.
    expect(exports.markReady).not.toHaveBeenCalled();
    expect(own.markOwnReady).toHaveBeenCalledWith(EXPORT_OWN);
    expect(packages.has(EXPORT_OWN)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain(EXPORT_OWN);
  });

  it("does not mark ready when the package cannot be stored, and names the reason", async () => {
    const own = ownPort();
    const { worker } = build({
      deliver: null,
      own: { exports: own, options },
      storage: {
        put: vi.fn(async () => {
          throw new Error("izmišljeni kvar");
        }),
        removeWrittenBefore: vi.fn(async () => 0),
      },
    });
    const pass = await worker.runPass();
    expect(pass?.failures).toEqual(["own_storage_failed"]);
    expect(own.markOwnReady).not.toHaveBeenCalled();
  });

  it("prepares no own export without an origin or a storage", async () => {
    const own = ownPort();
    const { worker } = build({ origin: null, own: { exports: own, options } });
    await worker.runPass();
    expect(own.ownToPrepare).not.toHaveBeenCalled();
  });

  it("leaves out a submission the self reads do not count as the person's", async () => {
    const own = ownPort({
      contents: vi.fn(async () => ({
        status: "ok" as const,
        contents: {
          submissions: [
            {
              submissionId: "00000000-0000-4000-8000-00000000e0c1",
              assignmentId: "00000000-0000-4000-8000-00000000e0c2",
              revision: 1,
              requestedAt: "2026-12-10T10:00:00.000Z",
              body: "Izmišljeni tekst.",
              receipt: null,
              confirmationCode: null,
              elements: null,
              titles: null,
            },
          ],
          notes: [],
          accessLog: [],
        },
      })),
    });
    const { worker, packages } = build({ deliver: null, own: { exports: own, options } });
    const pass = await worker.runPass();
    expect(pass).toMatchObject({ ready: 1, failures: [] });
    expect(Buffer.from(packages.get(EXPORT_OWN)!).toString("utf8")).not.toContain(
      "Izmišljeni tekst.",
    );
  });

  it("refuses a submission of the self reads the clerk's read does not give", async () => {
    const own = ownPort({
      ownReads: vi.fn(async () => ({
        status: "ok" as const,
        reads: {
          works: [],
          submissionDocuments: [
            {
              submissionId: "00000000-0000-4000-8000-00000000e0c1",
              documentId: "izmisljeni-rad",
              artifactSha256: "a".repeat(64),
              print: {
                citationStyle: "fpzg" as const,
                printVersion: 1,
                fields: { title: "Demo", mentor: null },
              },
            },
          ],
          declarations: [],
          keys: [],
          ...NOTHING_ELSE,
        },
      })),
    });
    const { worker } = build({ deliver: null, own: { exports: own, options } });
    const pass = await worker.runPass();
    expect(pass?.failures).toEqual(["own_submission_unmatched"]);
    expect(own.markOwnReady).not.toHaveBeenCalled();
  });
});
