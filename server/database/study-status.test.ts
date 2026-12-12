import { describe, expect, test, vi } from "vitest";

import type { OpenSession, OpenSessionInput } from "./open-session.ts";
import { createRecordLoginStudyStatus, withStudyStatus } from "./study-status.ts";

// SRV-MENTOR-PRAVO: the study status follows the session of the same login.
const input: OpenSessionInput = {
  issuer: "https://issuer.test",
  subject: "sub-izmisljeni",
  uniqueId: "izmisljeni@primjer.invalid",
  homeOrg: "primjer.invalid",
  teacherEligible: false,
  studentEligible: true,
  tokenHash: Buffer.alloc(32, 7),
};
const status = { level: "graduate", yearOfStudy: 1, programYears: 2 } as const;

describe("createRecordLoginStudyStatus", () => {
  test("sends the hash and the three values, NULL for each without a status", async () => {
    const query = vi.fn(async () => ({ rows: [{ recorded: true }] }));
    const record = createRecordLoginStudyStatus({ query } as never);
    await expect(record({ tokenHash: input.tokenHash, studyStatus: status })).resolves.toBe(true);
    expect(query.mock.calls[0]).toEqual([
      expect.stringContaining("identity.record_login_study_status($1, $2, $3, $4)"),
      [input.tokenHash, "graduate", 1, 2],
    ]);
    await record({ tokenHash: input.tokenHash });
    expect((query.mock.calls[1] as unknown[])[1]).toEqual([input.tokenHash, null, null, null]);
  });

  test("checks the ductus_auth login in the same statement and throws on another", async () => {
    const query = vi.fn(async () => ({ rows: [{ recorded: null }] }));
    const record = createRecordLoginStudyStatus({ query } as never);
    await expect(record({ tokenHash: input.tokenHash })).rejects.toThrow(/not a ductus_auth login/);
    expect(String((query.mock.calls[0] as unknown[])[0])).toContain("'ductus_auth'");
  });
});

describe("withStudyStatus", () => {
  const opened = { ok: true as const, expires: new Date("2026-12-12T18:00:00Z") };

  test("records the login's status once the session is open, and answers as openSession", async () => {
    const open = vi.fn<OpenSession>(async () => opened);
    const record = vi.fn(async () => true);
    const onError = vi.fn();
    const answer = await withStudyStatus(open, record, onError)({ ...input, studyStatus: status });
    expect(answer).toBe(opened);
    expect(record).toHaveBeenCalledWith({ tokenHash: input.tokenHash, studyStatus: status });
    expect(onError).not.toHaveBeenCalled();
  });

  test("a login without a status removes the aai row (no status sent)", async () => {
    const record = vi.fn(async () => false);
    await withStudyStatus(async () => opened, record, vi.fn())(input);
    expect(record).toHaveBeenCalledWith({ tokenHash: input.tokenHash });
  });

  test("a refused login records nothing", async () => {
    const record = vi.fn(async () => true);
    const refused = { ok: false as const, reason: "refused" as const };
    await expect(
      withStudyStatus(async () => refused, record, vi.fn())({ ...input, studyStatus: status }),
    ).resolves.toBe(refused);
    expect(record).not.toHaveBeenCalled();
  });

  test("a failed record never costs the login", async () => {
    const failure = Object.assign(new Error("x"), { code: "ZD422" });
    const onError = vi.fn();
    const answer = await withStudyStatus(
      async () => opened,
      async () => {
        throw failure;
      },
      onError,
    )({ ...input, studyStatus: status });
    expect(answer).toBe(opened);
    expect(onError).toHaveBeenCalledWith(failure);
  });

  test("a failed openSession is thrown on and records nothing", async () => {
    const record = vi.fn(async () => true);
    await expect(
      withStudyStatus(
        async () => {
          throw new Error("down");
        },
        record,
        vi.fn(),
      )(input),
    ).rejects.toThrow("down");
    expect(record).not.toHaveBeenCalled();
  });
});
