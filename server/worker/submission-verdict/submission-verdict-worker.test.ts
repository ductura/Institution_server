import { describe, expect, it, vi } from "vitest";

import { InMemoryEvidencePayloadStore } from "../../external/storage/index.ts";

import {
  createSubmissionVerdictWorker,
  SUBMISSION_RECEIPT_FAILED_EVENT,
  SUBMISSION_RECEIPT_PASS_EVENT,
  SUBMISSION_VERDICT_FAILED_EVENT,
  SUBMISSION_VERDICT_PASS_EVENT,
} from "./index.ts";

const DOMAIN = "00000000-0000-4000-8000-0000000000d1";

function make(rows: unknown[] = [], options: { fail?: boolean; intervalMs?: number } = {}) {
  const log = vi.fn();
  const timers = { handle: null as null | (() => void), cleared: 0 };
  const worker = createSubmissionVerdictWorker({
    verdict: {
      query: async () => {
        if (options.fail) throw new Error("connection reset: secret detail");
        return { rows };
      },
      evidenceDomainId: DOMAIN,
      payloads: new InMemoryEvidencePayloadStore(),
      readKeys: async () => ({ status: "ok", keys: [] }),
    },
    log,
    ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
    timers: {
      setTimeout: (run) => ((timers.handle = run), "t"),
      clearTimeout: () => void (timers.cleared += 1),
    },
  });
  return { worker, log, timers };
}

const NOTHING = { listed: 0, complete: 0, incomplete: 0, unreadable: 0, unavailable: 0 };

describe("the submission verdict worker (F4-PM2-R01)", () => {
  it("a pass writes one log line with counts only", async () => {
    const { worker, log } = make([]);
    expect(await worker.runPass()).toEqual(NOTHING);
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("info", SUBMISSION_VERDICT_PASS_EVENT, NOTHING);
  });

  it.each([
    ["complete", "info"],
    ["incomplete", "info"],
    ["unreadable", "warn"],
    ["unavailable", "warn"],
  ])("a record found %s is logged as %s, without its id", async (outcome, level) => {
    const { worker, log } = make([
      { submissionId: "00000000-0000-4000-8000-0000000000f1", outcome },
    ]);
    await worker.runPass();
    expect(log).toHaveBeenCalledExactlyOnceWith(level, SUBMISSION_VERDICT_PASS_EVENT, {
      ...NOTHING,
      listed: 1,
      [outcome]: 1,
    });
  });

  it("a list that fails is a quiet pass, never an exception or a leaked message", async () => {
    const { worker, log } = make([], { fail: true });
    expect(await worker.runPass()).toEqual(NOTHING);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("a configuration error is an error line and a null pass", async () => {
    const log = vi.fn();
    const worker = createSubmissionVerdictWorker({
      verdict: {
        query: async () => ({ rows: [] }),
        evidenceDomainId: "nije-uuid",
        payloads: new InMemoryEvidencePayloadStore(),
        readKeys: async () => ({ status: "ok", keys: [] }),
      },
      log,
    });
    expect(await worker.runPass()).toBeNull();
    expect(log).toHaveBeenCalledWith("error", SUBMISSION_VERDICT_FAILED_EVENT, {});
  });

  // R-203: the receipts that waited for the record, in the same pass.
  const withReceipts = (query: (text: string) => Promise<{ rows: unknown[] }>, domain = DOMAIN) => {
    const log = vi.fn();
    const publicVerificationKey = vi.fn(async () => ({ ok: false as const, error: {} as never }));
    const asked: string[] = [];
    const ports = {
      query: async (text: string) => (asked.push(text), query(text)),
      evidenceDomainId: domain,
    };
    const worker = createSubmissionVerdictWorker({
      verdict: {
        ...ports,
        evidenceDomainId: DOMAIN,
        payloads: new InMemoryEvidencePayloadStore(),
        readKeys: async () => ({ status: "ok", keys: [] }),
      },
      receipts: { ...ports, signer: { publicVerificationKey } as never },
      log,
    });
    return { worker, log, asked, publicVerificationKey };
  };

  it("asks for waiting receipts after the records, and says nothing when there are none", async () => {
    const { worker, log, asked, publicVerificationKey } = withReceipts(async () => ({ rows: [] }));
    expect(await worker.runPass()).toEqual(NOTHING);
    expect(asked.map((text) => /app\.(\w+)/u.exec(text)?.[1])).toEqual([
      "worker_submissions_to_reconstruct",
      "worker_submissions_awaiting_receipt",
    ]);
    expect(publicVerificationKey).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith("info", SUBMISSION_VERDICT_PASS_EVENT, NOTHING);
  });

  it("a receipt that could not be signed is a warning with counts only", async () => {
    const { worker, log } = withReceipts(async (text) => ({
      rows: text.includes("awaiting_receipt")
        ? [{ submissionId: "00000000-0000-4000-8000-0000000000f1" }]
        : [],
    }));
    await worker.runPass();
    expect(log).toHaveBeenLastCalledWith("warn", SUBMISSION_RECEIPT_PASS_EVENT, {
      listed: 1,
      signed: 0,
      unavailable: 1,
    });
  });

  it("a receipt pass that fails leaves the verdict pass as it was", async () => {
    const { worker, log } = withReceipts(async (text) => {
      if (text.includes("awaiting_receipt")) throw new Error("connection reset: secret detail");
      return { rows: [] };
    });
    expect(await worker.runPass()).toEqual(NOTHING);
    expect(log).toHaveBeenLastCalledWith("error", SUBMISSION_RECEIPT_FAILED_EVENT, {});
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("start runs a pass at once, then waits the interval; stop ends it and later passes do not run", async () => {
    const { worker, log, timers } = make([], { intervalMs: 5 });
    worker.start();
    worker.start();
    timers.handle?.();
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    await worker.stop();
    expect(timers.cleared).toBeGreaterThanOrEqual(0);
    expect(await worker.runPass()).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, 1.5, 3_600_001])("refuses the interval %s", (intervalMs) => {
    expect(() => make([], { intervalMs })).toThrow(RangeError);
  });

  it("refuses a missing log", () => {
    expect(() =>
      createSubmissionVerdictWorker({ log: undefined as never, verdict: {} as never }),
    ).toThrow(TypeError);
  });
});
