// SRV-1903: the port of submission withdrawal over a fake withActor. Ids and
// keys are checked before the database, every outcome of the RPCs is closed,
// a row that is not what the RPC promises is thrown, and ZD401, ZD403 and
// ZD422 are outcomes. Every id, key and date below is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createSubmissionWithdrawals } from "./submission-withdrawal.ts";

const TOKEN = "izmisljeni-token-00000000000000000000000000";
const A = "00000000-0000-4000-8000-0000000000a1";
const S = "00000000-0000-4000-8000-0000000000e1";
const W = "6c1d4f3b-8e25-4a7c-8b9f-2d3e4f5a6b02";
const X = "5b0c3e2a-7d14-4f6b-9a8e-1c2d3e4f5a01";
const KEY = { keyId: "izmisljeni-kljuc", keyVersion: "1" };
const DIGEST = "a1".repeat(32);
const SIG = { algorithm: "Ed25519", keyId: "izmisljeni-kljuc" };
const AT = new Date("2026-12-20T21:40:00.654Z");

const LABEL = "00000000-0000-4000-8000-0000000000f1";
const SUBMISSION_LABEL = "00000000-0000-4000-8000-0000000000f2";

/** Answers each query in turn with the next of `answers`; the names are not withheld. */
const port = (...answers: unknown[]) => portWith({}, false, answers);

function portWith(labels: Record<string, string>, withheld: boolean, answers: unknown[]) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createSubmissionWithdrawals(withRefs(withActor, labels, withheld)), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const frozen = (over: Record<string, unknown> = {}) => ({
  outcome: "withdrawn",
  withdrawalId: W,
  receiptPayload: "{}",
  payloadDigestSha256: DIGEST,
  signature: null,
  ...over,
});
const member = (over: Record<string, unknown> = {}) => ({
  submissionId: X,
  givenName: "Izmisljena",
  familyName: "Osoba",
  submitted: false,
  confirmedAt: AT,
  ...over,
});
const event = (over: Record<string, unknown> = {}) => ({
  kind: "submission",
  eventId: X,
  attempt: 1,
  submissionId: X,
  revision: "7",
  at: AT,
  afterDeadline: false,
  receiptPayload: "{}",
  payloadDigestSha256: DIGEST,
  signature: SIG,
  ...over,
});

describe("withdraw", () => {
  it("checks the id and the key before the database", async () => {
    const { port: p, seen } = port();
    expect(await p.withdraw(TOKEN, "A1", KEY)).toEqual({ status: "not_found" });
    expect(await p.withdraw(TOKEN, A, { keyId: "", keyVersion: "1" })).toEqual({
      status: "invalid",
    });
    expect(await p.withdraw(TOKEN, A, { keyId: "k".repeat(257), keyVersion: "1" })).toEqual({
      status: "invalid",
    });
    expect(seen).toEqual([]);
  });

  it("passes the assignment and the key, and returns the frozen receipt", async () => {
    const { port: p, seen } = port([frozen()]);
    expect(await p.withdraw(TOKEN, A, KEY)).toEqual({
      status: "withdrawn",
      withdrawalId: W,
      receiptPayload: "{}",
      payloadDigestSha256: DIGEST,
      signature: null,
    });
    expect(seen[0]?.values).toEqual([A, "izmisljeni-kljuc", "1"]);
    expect(seen[0]?.text).toContain("app.withdraw_submission($1::uuid, $2, $3)");
  });

  it("returns an earlier withdrawal with its signature", async () => {
    const { port: p } = port([frozen({ outcome: "existing", signature: SIG })]);
    expect(await p.withdraw(TOKEN, A, KEY)).toMatchObject({ status: "existing", signature: SIG });
  });

  it.each([
    "unauthorized",
    "not_found",
    "none",
    "pending",
    "returned",
    "disabled",
    "limit",
    "after_deadline",
    "key_unavailable",
  ])("refusal %s is an outcome", async (outcome) => {
    const { port: p } = port([{ outcome }]);
    expect(await p.withdraw(TOKEN, A, KEY)).toEqual({ status: outcome });
  });

  it("throws for an unknown outcome, a malformed row or a signed new withdrawal", async () => {
    for (const rows of [
      [{ outcome: "deleted" }],
      [],
      [frozen(), frozen()],
      [frozen({ withdrawalId: "nije-id" })],
      [frozen({ payloadDigestSha256: "abc" })],
      [frozen({ signature: SIG })],
      [frozen({ signature: [SIG] })],
    ]) {
      await expect(port(rows).port.withdraw(TOKEN, A, KEY)).rejects.toThrow();
    }
  });
});

describe("attach", () => {
  it("checks the id and the digest before the database", async () => {
    const { port: p, seen } = port();
    expect(await p.attach(TOKEN, "x", DIGEST, SIG)).toEqual({ status: "invalid" });
    expect(await p.attach(TOKEN, W, "ABC", SIG)).toEqual({ status: "invalid" });
    expect(seen).toEqual([]);
  });

  it("sends the signature as JSON and returns what was bound", async () => {
    const bound = { receiptPayload: "{}", payloadDigestSha256: DIGEST, signature: SIG };
    const { port: p, seen } = port([{ outcome: "attached", ...bound }]);
    expect(await p.attach(TOKEN, W, DIGEST, SIG)).toEqual({ status: "attached", ...bound });
    expect(seen[0]?.values).toEqual([W, DIGEST, JSON.stringify(SIG)]);
  });

  it.each([
    "unauthorized",
    "invalid",
    "not_found",
    "digest_mismatch",
    "key_mismatch",
    "key_revoked",
    "key_not_valid",
  ])("refusal %s is an outcome", async (outcome) => {
    expect(await port([{ outcome }]).port.attach(TOKEN, W, DIGEST, SIG)).toEqual({
      status: outcome,
    });
  });

  it("a bound answer without a signature is thrown", async () => {
    await expect(
      port([
        { outcome: "existing", receiptPayload: "{}", payloadDigestSha256: DIGEST, signature: null },
      ]).port.attach(TOKEN, W, DIGEST, SIG),
    ).rejects.toThrow();
  });
});

describe("histories", () => {
  it("the student's: terms, then the events with numbers and instants", async () => {
    const { port: p, seen } = port(
      [{ outcome: "found", allowed: true, dueAt: new Date("2026-12-20T22:59:00.000Z") }],
      [
        event({ teamConfirmedAt: null }),
        event({
          kind: "withdrawal",
          eventId: W,
          afterDeadline: null,
          signature: null,
          teamConfirmedAt: null,
        }),
      ],
      [],
    );
    expect(await p.studentHistory(TOKEN, A)).toEqual({
      status: "read",
      withdrawalAllowed: true,
      dueAt: "2026-12-20T22:59:00.000Z",
      events: [
        {
          kind: "submission",
          id: X,
          attempt: 1,
          submissionId: X,
          revision: 7,
          at: AT.toISOString(),
          afterDeadline: false,
          receiptPayload: "{}",
          payloadDigestSha256: DIGEST,
          signature: SIG,
          teamConfirmedAt: null,
        },
        {
          kind: "withdrawal",
          id: W,
          attempt: 1,
          submissionId: X,
          revision: 7,
          at: AT.toISOString(),
          afterDeadline: null,
          receiptPayload: "{}",
          payloadDigestSha256: DIGEST,
          signature: null,
        },
      ],
    });
    expect(seen.map((s) => s.values)).toEqual([[A], [A], [A]]);
  });

  it("GR-23-SRV: a team's submission carries its members, one's own work and a withdrawal do not have the field", async () => {
    const { port: p, seen } = port(
      [{ outcome: "found", allowed: true, dueAt: AT }],
      [
        event({ teamConfirmedAt: AT }),
        event({ kind: "withdrawal", eventId: W, afterDeadline: null, teamConfirmedAt: null }),
        event({ eventId: W, submissionId: W, attempt: 2, teamConfirmedAt: null }),
      ],
      [
        member({ givenName: "Izmisljena", familyName: "Prva" }),
        member({ givenName: null, familyName: null, submitted: true }),
      ],
    );
    const read = await p.studentHistory(TOKEN, A);
    const confirmedAt = AT.toISOString();
    expect(read.status === "read" && read.events.map((e) => e.teamMembers)).toEqual([
      [
        { givenName: "Izmisljena", familyName: "Prva", submitted: false, confirmedAt },
        { givenName: null, familyName: null, submitted: true, confirmedAt },
      ],
      undefined,
      undefined,
    ]);
    // A client that does not know the field yet never meets it on one's own work.
    expect(read.status === "read" && read.events.map((e) => "teamMembers" in e)).toEqual([
      true,
      false,
      false,
    ]);
    expect(seen[2]?.text).toContain("app.my_team_submission_members($1::uuid)");
  });

  it.each([
    ["an id that is not one", [member({ submissionId: "x", submitted: true })]],
    ["a given name that is not text", [member({ givenName: 1, submitted: true })]],
    ["a family name that is not text", [member({ familyName: undefined, submitted: true })]],
    ["a flag that is not one", [member({ submitted: "t" })]],
    ["a time that is not an instant", [member({ confirmedAt: "2026-12-20", submitted: true })]],
    ["nobody who submitted", [member()]],
    ["two who submitted", [member({ submitted: true }), member({ submitted: true })]],
  ])("GR-23-SRV: members with %s are thrown", async (_name, members) => {
    await expect(
      port(
        [{ outcome: "found", allowed: true, dueAt: AT }],
        [event({ teamConfirmedAt: AT })],
        members,
      ).port.studentHistory(TOKEN, A),
    ).rejects.toThrow();
  });

  it("NF-S-TIM-DOK-SRV-3: a team's submission carries the caller's confirmation time", async () => {
    const confirmed = new Date("2026-12-20T21:41:00.123Z");
    const { port: p, seen } = port(
      [{ outcome: "found", allowed: true, dueAt: new Date("2026-12-20T22:59:00.000Z") }],
      [event({ teamConfirmedAt: confirmed })],
      [],
    );
    const read = await p.studentHistory(TOKEN, A);
    expect(read.status === "read" && read.events.map((e) => e.teamConfirmedAt)).toEqual([
      confirmed.toISOString(),
    ]);
    expect(seen[1]?.text).toContain("app.my_team_submission_confirmations($1::uuid)");
    expect(seen[1]?.text).toContain("ORDER BY h.n");
  });

  it("NF-S-TIM-DOK-SRV-3: a confirmation on a withdrawal, or not an instant, is thrown", async () => {
    for (const row of [
      event({ kind: "withdrawal", afterDeadline: null, teamConfirmedAt: AT }),
      event({ teamConfirmedAt: "2026-12-20" }),
    ]) {
      await expect(
        port([{ outcome: "found", allowed: true, dueAt: AT }], [row], []).port.studentHistory(
          TOKEN,
          A,
        ),
      ).rejects.toThrow();
    }
  });

  it("the teacher's history carries no team confirmation", async () => {
    const { port: p, seen } = port([event()]);
    const read = await p.teacherHistory(TOKEN, A, S);
    expect(read.status === "read" && "teamConfirmedAt" in read.events[0]!).toBe(false);
    expect(read.status === "read" && "teamMembers" in read.events[0]!).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.text).not.toContain("my_team_submission_confirmations");
    expect(read).toMatchObject({ withheld: false });
  });

  it("the teacher's history reads the student a label names, and says so", async () => {
    const { port: p, seen } = portWith({ [LABEL]: S }, true, [[event()]]);
    expect(await p.teacherHistory(TOKEN, A, LABEL)).toMatchObject({
      status: "read",
      withheld: true,
    });
    expect(seen.map(({ values }) => values)).toEqual([[A, S]]);
  });

  it("while the names are hidden an event names its submission by the label", async () => {
    const { port: p } = portWith({ [LABEL]: S, [SUBMISSION_LABEL]: X }, true, [
      [event(), event({ kind: "withdrawal", afterDeadline: null })],
    ]);
    const read = await p.teacherHistory(TOKEN, A, LABEL);
    if (read.status !== "read") throw new Error(read.status);
    expect(read.events.map(({ submissionId }) => submissionId)).toEqual([
      SUBMISSION_LABEL,
      SUBMISSION_LABEL,
    ]);
    // Open names: the id itself, although a label exists.
    const open = await portWith({ [SUBMISSION_LABEL]: X }, false, [[event()]]).port.teacherHistory(
      TOKEN,
      A,
      S,
    );
    expect(open).toMatchObject({ withheld: false, events: [{ submissionId: X }] });
  });

  it("a submission without a label is thrown, not left out and not shown by its id", async () => {
    const withActor = (async (_token, fn) => {
      const tx: ActorTransaction = {
        query: async (text) => ({
          rows: (text.includes("shown_submission_refs") ? [] : [event()]) as never[],
          rowCount: 0,
        }),
      };
      const refs = withRefs(async (_t, run) => run(tx), {}, true);
      return refs("", (inner) =>
        fn({
          query: ((text: string, values?: readonly unknown[]) =>
            (text.includes("shown_submission_refs") ? tx : inner).query(
              text,
              values,
            )) as ActorTransaction["query"],
        }),
      );
    }) as WithActor;
    await expect(
      createSubmissionWithdrawals(withActor).teacherHistory(TOKEN, A, S),
    ).rejects.toThrow("has no label");
  });

  it("not a student of the assignment is not_found, without reading the events", async () => {
    const { port: p, seen } = port([{ outcome: "not_found", allowed: null, dueAt: null }]);
    expect(await p.studentHistory(TOKEN, A)).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(1);
  });

  it("the teacher's: ZD403 and ZD401 are outcomes, a malformed id never reaches the database", async () => {
    expect(await port(sqlError("ZD403")).port.teacherHistory(TOKEN, A, S)).toEqual({
      status: "not_found",
    });
    expect(await port(sqlError("ZD401")).port.teacherHistory(TOKEN, A, S)).toEqual({
      status: "unauthorized",
    });
    const { port: p, seen } = port();
    expect(await p.teacherHistory(TOKEN, A, "S")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
    await expect(port(sqlError("XX000")).port.teacherHistory(TOKEN, A, S)).rejects.toThrow();
  });

  it("a row the history does not promise is thrown", async () => {
    for (const row of [
      event({ kind: "deletion" }),
      event({ revision: "0" }),
      event({ attempt: 0 }),
      event({ afterDeadline: null }),
      event({ kind: "withdrawal", afterDeadline: true }),
      event({ receiptPayload: null }),
      event({ at: "2026-12-20" }),
    ]) {
      await expect(port([row]).port.teacherHistory(TOKEN, A, S)).rejects.toThrow();
    }
  });
});

describe("the switch", () => {
  it("reads it, null when never set", async () => {
    expect(await port([{ allowed: true, changedAt: null }]).port.setting(TOKEN, A)).toEqual({
      status: "read",
      allowed: true,
      changedAt: null,
    });
  });

  it("sets it and confirms the answer inside the transaction", async () => {
    const { port: p, seen } = port([{ allowed: false, changedAt: AT }]);
    expect(await p.setSetting(TOKEN, A, false)).toEqual({
      status: "read",
      allowed: false,
      changedAt: AT.toISOString(),
    });
    expect(seen[0]?.values).toEqual([A, false]);
    await expect(
      port([{ allowed: true, changedAt: AT }]).port.setSetting(TOKEN, A, false),
    ).rejects.toThrow();
  });

  it("maps ZD403, ZD401 and ZD422", async () => {
    expect(await port(sqlError("ZD403")).port.setSetting(TOKEN, A, true)).toEqual({
      status: "not_found",
    });
    expect(await port(sqlError("ZD401")).port.setting(TOKEN, A)).toEqual({
      status: "unauthorized",
    });
    expect(await port(sqlError("ZD422")).port.setSetting(TOKEN, A, true)).toEqual({
      status: "invalid_input",
    });
  });
});
