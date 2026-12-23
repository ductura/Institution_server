// LTI13-SRV: the port of the LTI 1.3 tool over a fake withActor. Refusals are
// outcomes; a row of an unexpected shape is unavailable; the server's refusal
// of a claim throws out of the transaction (so the real withActor rolls it
// back) and comes back as not_found; a score's events commit before anything
// is sent and each outcome goes in its own transaction; no target is
// not_linked; the state and the handle reach the database only as hashes.
// All values are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createLti13Store } from "./index.ts";

const TOKEN = "izmisljeni-token-lti-0000000000000000000001";
const LAUNCH = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1b01";
const ASSIGNMENT = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1ba1";
const STUDENT = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1b51";
const CLAIM = {
  launchId: LAUNCH,
  issuer: "https://lms.example.invalid",
  clientId: "klijent-1",
  institutionSlug: "fak-a",
  messageType: "resource_link",
  ltiRole: "teacher",
  contextTitle: "Kolegij Alfa",
  assignmentId: null,
  suggestedAssignmentId: ASSIGNMENT,
};
const EVENT = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1be1";
const TARGET = {
  eventId: EVENT,
  issuer: "https://lms.example.invalid",
  clientId: "klijent-1",
  lineitemUrl: "https://lms.example.invalid/lineitems/1",
  platformUserId: "korisnik-1",
};

function port(answer: (sql: string, values: readonly unknown[]) => unknown, withheld = false) {
  const seen: { sql: string; values: readonly unknown[] }[] = [];
  const outcomes: ("returned" | "threw")[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ sql: text, values: values ?? [] });
        const rows = answer(text, values ?? []);
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: 0 };
      },
    };
    try {
      const result = await fn(tx);
      outcomes.push("returned");
      return result;
    } catch (error) {
      outcomes.push("threw");
      throw error;
    }
  }) as WithActor;
  return { store: createLti13Store(withRefs(withActor, {}, withheld)), seen, outcomes };
}

const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

describe("the launch without a session", () => {
  it("sends only hashes of the state and the handle", async () => {
    const { store, seen } = port(() => [{ done: "" }]);
    const state = new Uint8Array(32).fill(1);
    const handle = new Uint8Array(32).fill(2);
    await store.recordLaunch(state, handle, {
      messageType: "resource_link",
      deploymentId: "postava-1",
      platformUserId: "korisnik-1",
      platformAaiId: "ana@fak-a.example",
      ltiRole: "student",
      contextId: null,
      contextTitle: null,
      resourceLinkId: "veza-1",
      deepLinkReturnUrl: null,
      deepLinkData: null,
      lineitemUrl: null,
      membershipsUrl: null,
    });
    expect(seen[0]!.sql).toContain("app.lti_launch_record(");
    expect(seen[0]!.values.slice(0, 2)).toEqual([Buffer.from(state), Buffer.from(handle)]);
  });

  it("takes an attempt once: no row is not_found, a malformed row unavailable", async () => {
    expect(await port(() => []).store.takeAttempt(new Uint8Array(32))).toEqual({
      status: "not_found",
    });
    expect(
      await port(() => [
        { nonce: "", issuer: "i", clientId: "c", targetLinkUri: "t", expiresAt: "x" },
      ]).store.takeAttempt(new Uint8Array(32)),
    ).toEqual({ status: "unavailable" });
    expect(
      await port(() => [
        {
          nonce: "n",
          issuer: "i",
          clientId: "c",
          targetLinkUri: "t",
          expiresAt: "2026-12-20T03:00:00Z",
        },
      ]).store.takeAttempt(new Uint8Array(32)),
    ).toEqual({
      status: "ok",
      attempt: {
        nonce: "n",
        issuer: "i",
        clientId: "c",
        targetLinkUri: "t",
        expiresAt: 1_797_735_600,
      },
    });
  });
});

describe("the claim", () => {
  it("answers the claim when the server accepts the registration", async () => {
    const { store, outcomes } = port(() => [{ claim: CLAIM }]);
    expect(await store.claim(TOKEN, new Uint8Array(32), () => true)).toEqual({
      status: "ok",
      claim: {
        launchId: LAUNCH,
        issuer: "https://lms.example.invalid",
        clientId: "klijent-1",
        institutionSlug: "fak-a",
        messageType: "resource_link",
        ltiRole: "teacher",
        contextTitle: "Kolegij Alfa",
        assignmentId: null,
        suggestedAssignmentId: ASSIGNMENT,
      },
    });
    expect(outcomes).toEqual(["returned"]);
  });

  it("throws out of the transaction when the server refuses the registration", async () => {
    const { store, outcomes } = port(() => [{ claim: CLAIM }]);
    expect(await store.claim(TOKEN, new Uint8Array(32), () => false)).toEqual({
      status: "not_found",
    });
    expect(outcomes).toEqual(["threw"]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD404", "not_found"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["57014", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    expect(
      await port(() => sqlError(code)).store.claim(TOKEN, new Uint8Array(32), () => true),
    ).toEqual({
      status,
    });
  });

  it("refuses a claim of an unexpected shape as unavailable", async () => {
    for (const bad of [
      { ...CLAIM, ltiRole: "admin" },
      { ...CLAIM, launchId: "nije-id" },
      { ...CLAIM, messageType: "other" },
      null,
    ]) {
      expect(
        await port(() => [{ claim: bad }]).store.claim(TOKEN, new Uint8Array(32), () => true),
      ).toEqual({
        status: "unavailable",
      });
    }
  });
});

describe("scores", () => {
  it("begins with the pending events, committed before anything is sent", async () => {
    const { store, outcomes, seen } = port(() => [{ targets: [TARGET] }]);
    expect(await store.beginScore(TOKEN, ASSIGNMENT, STUDENT)).toEqual({
      status: "ok",
      targets: [TARGET],
    });
    // The transaction ends here: the caller sends with none open.
    expect(outcomes).toEqual(["returned"]);
    expect(seen[0]!.sql).toContain("app.lti_score_begin(");
  });

  it("records one outcome in its own transaction", async () => {
    const { store, seen } = port(() => [{ done: "" }]);
    expect(await store.recordScoreOutcome(TOKEN, EVENT, "refused")).toEqual({ status: "ok" });
    expect(seen).toEqual([
      { sql: expect.stringContaining("app.lti_score_outcome("), values: [EVENT, "refused"] },
    ]);
    expect(
      await port(() => sqlError("ZD404")).store.recordScoreOutcome(TOKEN, EVENT, "sent"),
    ).toEqual({
      status: "not_found",
    });
  });

  it("answers not_linked when no platform knows the student", async () => {
    expect(
      await port(() => [{ targets: [] }]).store.beginScore(TOKEN, ASSIGNMENT, STUDENT),
    ).toEqual({
      status: "not_linked",
    });
  });

  const KEYED = { requestKey: EVENT, scoreGiven: 7, scoreMaximum: 10, comment: null };
  const keyed = (begun: unknown) =>
    port(() => [{ begun }]).store.beginScore(TOKEN, ASSIGNMENT, STUDENT, KEYED);

  it("begins a keyed sending with everything the key is compared with", async () => {
    const { store, outcomes, seen } = port(() => [
      { begun: { repeated: false, targets: [TARGET] } },
    ]);
    expect(await store.beginScore(TOKEN, ASSIGNMENT, STUDENT, KEYED)).toEqual({
      status: "ok",
      targets: [TARGET],
    });
    expect(outcomes).toEqual(["returned"]);
    expect(seen).toEqual([
      {
        sql: expect.stringContaining("app.lti_score_begin_with_key("),
        values: [ASSIGNMENT, STUDENT, EVENT, 7, 10, null],
      },
    ]);
  });

  it.each([true, false])("answers a repeated key without targets, confirmed %s", async (is) => {
    expect(await keyed({ repeated: true, sent: 2, confirmed: is })).toEqual({
      status: "repeated",
      sent: 2,
      confirmed: is,
    });
  });

  it("sends no score, and records none, while the works go without a name", async () => {
    const plain = port(() => [{ targets: [TARGET] }], true);
    expect(await plain.store.beginScore(TOKEN, ASSIGNMENT, STUDENT)).toEqual({
      status: "not_found",
    });
    expect(plain.outcomes).toEqual(["threw"]);
    const withKey = port(() => [{ begun: { repeated: false, targets: [TARGET] } }], true);
    expect(await withKey.store.beginScore(TOKEN, ASSIGNMENT, STUDENT, KEYED)).toEqual({
      status: "not_found",
    });
    expect(withKey.outcomes).toEqual(["threw"]);
  });

  it("maps the key with other content to conflict and no link to not_found", async () => {
    for (const [code, status] of [
      ["ZD409", "conflict"],
      ["ZD404", "not_found"],
    ] as const) {
      const { store } = port(() => sqlError(code));
      expect(await store.beginScore(TOKEN, ASSIGNMENT, STUDENT, KEYED)).toEqual({ status });
    }
  });

  it.each([
    ["nothing", null],
    ["no word on the repeat", { targets: [TARGET] }],
    ["a new sending without targets", { repeated: false }],
    ["a repeat of no platform", { repeated: true, sent: 0, confirmed: true }],
    ["a repeat of more than 20 platforms", { repeated: true, sent: 21, confirmed: true }],
    ["a repeat without its outcome", { repeated: true, sent: 1 }],
  ])("refuses %s as unavailable", async (_what, begun) => {
    expect(await keyed(begun)).toEqual({ status: "unavailable" });
  });

  it("refuses more than 20 targets, or a target without its event, as unavailable", async () => {
    const targets = Array.from({ length: 21 }, () => TARGET);
    expect(await port(() => [{ targets }]).store.beginScore(TOKEN, ASSIGNMENT, STUDENT)).toEqual({
      status: "unavailable",
    });
    const noEvent: Record<string, unknown> = { ...TARGET };
    delete noEvent.eventId;
    expect(
      await port(() => [{ targets: [noEvent] }]).store.beginScore(TOKEN, ASSIGNMENT, STUDENT),
    ).toEqual({ status: "unavailable" });
  });
});

describe("Deep Linking and members", () => {
  it("builds the answer inside the transaction; a throw there rolls the use back", async () => {
    const target = {
      issuer: "https://lms.example.invalid",
      clientId: "klijent-1",
      deploymentId: "postava-1",
      returnUrl: "https://lms.example.invalid/deep/return",
      data: null,
      title: "Seminar Alfa",
    };
    const ok = port(() => [{ target }]);
    expect(
      await ok.store.deepLinkTarget(TOKEN, LAUNCH, ASSIGNMENT, async () => "a.b.c"),
    ).toMatchObject({
      status: "ok",
      jwt: "a.b.c",
      target: { returnUrl: target.returnUrl, title: "Seminar Alfa" },
    });
    const failed = port(() => [{ target }]);
    expect(
      await failed.store.deepLinkTarget(TOKEN, LAUNCH, ASSIGNMENT, () =>
        Promise.reject(new Error("x")),
      ),
    ).toEqual({ status: "unavailable" });
    expect(failed.outcomes).toEqual(["threw"]);
  });

  it("reads no list as null and a linked list with its students", async () => {
    expect(await port(() => [{ target: null }]).store.membersTarget(TOKEN, ASSIGNMENT)).toEqual({
      status: "ok",
      target: null,
    });
    expect(
      await port(() => [
        {
          target: {
            issuer: "https://lms.example.invalid",
            clientId: "klijent-1",
            membershipsUrl: "https://lms.example.invalid/memberships/1",
            linked: [{ platformUserId: "korisnik-1", studentId: STUDENT }],
          },
        },
      ]).store.membersTarget(TOKEN, ASSIGNMENT),
    ).toEqual({
      status: "ok",
      target: {
        issuer: "https://lms.example.invalid",
        clientId: "klijent-1",
        membershipsUrl: "https://lms.example.invalid/memberships/1",
        linked: [{ platformUserId: "korisnik-1", studentId: STUDENT }],
      },
    });
  });
});
