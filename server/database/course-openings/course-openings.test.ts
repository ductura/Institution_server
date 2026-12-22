// NAS-KOLEGIJ-SRV: the port of a teacher opening a course and of the administrator's list and
// resolution, over a fake withActor. Answers are confirmed inside the transaction (a malformed
// one throws, so the opening rolls back), refusals are outcomes by SQLSTATE, and a resolution
// that cannot be right never reaches the database. Every id and name below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createCourseOpenings } from "./course-openings.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const C1 = "00000000-0000-4000-8000-000000281001";
const C2 = "00000000-0000-4000-8000-000000281002";
const T1 = "00000000-0000-4000-8000-000000281011";
const INPUT = { name: "Izmišljeni kolegij", academicYear: "2026/2027", aiPolicy: "encouraged" };
const UNTIL = new Date("2026-12-30T10:00:00.000Z");

function port(answer: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createCourseOpenings(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const created = {
  outcome: "created",
  courseId: C1,
  courseName: INPUT.name,
  academicYear: INPUT.academicYear,
  isMember: true,
  enrollmentCode: "A1B2-C3D4-E5F6-0718",
  codeValidUntil: UNTIL,
};
const existing = {
  outcome: "existing",
  courseId: C2,
  courseName: "Izmišljeni Kolegij",
  academicYear: "2026/2027",
  isMember: false,
  enrollmentCode: null,
  codeValidUntil: null,
};

describe("open", () => {
  it("opens through the RPC and answers the code once", async () => {
    const { port: p, seen } = port([created]);
    expect(await p.open(TOKEN, INPUT)).toEqual({
      status: "created",
      courseId: C1,
      name: INPUT.name,
      academicYear: INPUT.academicYear,
      enrollmentCode: "A1B2-C3D4-E5F6-0718",
      enrollmentCodeValidUntil: "2026-12-30T10:00:00.000Z",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.text).toContain(
      "institution.teacher_open_course($1::text, $2::text, $3::text, $4::text)",
    );
    expect(seen[0]!.values).toEqual([INPUT.name, INPUT.academicYear, INPUT.aiPolicy, null]);
  });

  it("AI-RAZINE-KOLEGIJ-SRV: passes the level the teacher chose", async () => {
    const p = port([created]);
    await p.port.open(TOKEN, { ...INPUT, aiLevelKey: "jezik-uz-izjavu" });
    expect(p.seen[0]!.values).toEqual([...Object.values(INPUT), "jezik-uz-izjavu"]);
  });

  it("answers an existing course without a code", async () => {
    expect(await port([existing]).port.open(TOKEN, INPUT)).toEqual({
      status: "existing",
      courseId: C2,
      name: "Izmišljeni Kolegij",
      academicYear: "2026/2027",
      isMember: false,
    });
  });

  it.each([
    ["no row", []],
    ["two rows", [created, created]],
    ["a code that is not one", [{ ...created, enrollmentCode: "nije-kod" }]],
    ["an existing course with a code", [{ ...existing, enrollmentCode: "A1B2-C3D4-E5F6-0718" }]],
    ["a created course the caller is not in", [{ ...created, isMember: false }]],
    ["an id in upper case", [{ ...created, courseId: "00000000-0000-4000-8000-0000002810AB" }]],
    ["no expiry", [{ ...created, codeValidUntil: null }]],
    ["another outcome", [{ ...created, outcome: "maybe" }]],
  ])("throws for %s, so the opening rolls back", async (_what, rows) => {
    await expect(port(rows).port.open(TOKEN, INPUT)).rejects.toThrow("unconfirmed");
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    expect(await port(sqlError(code)).port.open(TOKEN, INPUT)).toEqual({ status });
  });

  it("throws any other database error", async () => {
    await expect(port(sqlError("40001")).port.open(TOKEN, INPUT)).rejects.toThrow("izmisljena");
  });
});

const row = (over: Record<string, unknown> = {}) => ({
  courseId: C1,
  courseName: INPUT.name,
  academicYear: "2026/2027",
  aiPolicy: "encouraged",
  openedBy: T1,
  openedAt: new Date("2026-11-30T09:00:00.000Z"),
  state: "pending",
  resolvedAt: null,
  mergedInto: null,
  similarCourseId: C2,
  ...over,
});

describe("list", () => {
  it("reads one more than the page and says whether more exist", async () => {
    const { port: p, seen } = port([row(), row({ courseId: C2, similarCourseId: null })]);
    const got = await p.list(TOKEN, 1);
    expect(got).toEqual({
      status: "ok",
      truncated: true,
      courses: [
        {
          courseId: C1,
          name: INPUT.name,
          academicYear: "2026/2027",
          aiPolicy: "encouraged",
          openedBy: T1,
          openedAt: "2026-11-30T09:00:00.000Z",
          state: "pending",
          resolvedAt: null,
          mergedInto: null,
          similarCourseId: C2,
        },
      ],
    });
    expect(seen[0]!.values).toEqual([2]);
  });

  it("reads a merged course", async () => {
    const got = await port([
      row({
        state: "merged",
        resolvedAt: "2026-11-30T11:00:00Z",
        mergedInto: C2,
        similarCourseId: null,
      }),
    ]).port.list(TOKEN, 500);
    expect(got).toMatchObject({ status: "ok", truncated: false, courses: [{ mergedInto: C2 }] });
  });

  it.each([
    ["an unknown state", row({ state: "dropped" })],
    ["a pending course with a resolution time", row({ resolvedAt: new Date() })],
    ["a merged course without a target", row({ state: "merged", resolvedAt: new Date() })],
    ["a kept course with a target", row({ state: "kept", resolvedAt: new Date(), mergedInto: C2 })],
    ["an AI policy outside the three", row({ aiPolicy: "allowed" })],
    ["an opener that is no id", row({ openedBy: "nije-id" })],
    ["no opening time", row({ openedAt: null })],
  ])("throws for %s", async (_what, bad) => {
    await expect(port([bad]).port.list(TOKEN, 500)).rejects.toThrow("unconfirmed");
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
  ])("%s is %s", async (code, status) => {
    expect(await port(sqlError(code)).port.list(TOKEN, 500)).toEqual({ status });
  });
});

describe("resolve", () => {
  it("merges through the RPC", async () => {
    const { port: p, seen } = port([{ resolution: "merged" }]);
    expect(await p.resolve(TOKEN, C1, "merged", C2)).toEqual({
      status: "resolved",
      resolution: "merged",
    });
    expect(seen[0]!.values).toEqual([C1, "merged", C2]);
  });

  it("keeps with no target", async () => {
    const { port: p, seen } = port([{ resolution: "kept" }]);
    expect(await p.resolve(TOKEN, C1, "kept", null)).toEqual({
      status: "resolved",
      resolution: "kept",
    });
    expect(seen[0]!.values).toEqual([C1, "kept", null]);
  });

  it("refuses a pairing that cannot be right before the database", async () => {
    const { port: p, seen } = port([{ resolution: "kept" }]);
    expect(await p.resolve(TOKEN, C1, "kept", C2)).toEqual({ status: "invalid_input" });
    expect(await p.resolve(TOKEN, C1, "merged", null)).toEqual({ status: "invalid_input" });
    expect(await p.resolve(TOKEN, C1, "merged", "nije-id")).toEqual({ status: "invalid_input" });
    expect(await p.resolve(TOKEN, "nije-id", "kept", null)).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("throws when the database answers another resolution", async () => {
    await expect(
      port([{ resolution: "kept" }]).port.resolve(TOKEN, C1, "merged", C2),
    ).rejects.toThrow("unconfirmed");
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    expect(await port(sqlError(code)).port.resolve(TOKEN, C1, "merged", C2)).toEqual({ status });
  });
});

// ARH-D4: the administrator's handover of a course. The actor is asked first in the same
// transaction, so a 403 (not an administrator) and a 422 (to oneself) are told apart from the
// ZD403 that hand_over_course raises for a course outside the institution, which reads as 404.
const H1 = "00000000-0000-4000-8000-000000281021";
const H0 = "00000000-0000-4000-8000-000000281020";

function handoverPort(actor: unknown, handover: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        const answer = seen.length === 1 ? actor : handover;
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createCourseOpenings(withActor), seen };
}
const ADMIN = [{ authenticated: true, admin: true, self: false }];

describe("handOver", () => {
  it("hands over through the RPC", async () => {
    const { port: p, seen } = handoverPort(ADMIN, [{ handover: C2 }]);
    expect(await p.handOver(TOKEN, C1, H1, H0)).toEqual({ status: "handed_over" });
    expect(seen.map((s) => s.values)).toEqual([[H1], [C1, H1, H0]]);
    expect(seen[1]!.text).toContain("institution.hand_over_course");
  });

  it("answers a holder who already holds the course", async () => {
    const { port: p } = handoverPort(ADMIN, [{ handover: null }]);
    expect(await p.handOver(TOKEN, C1, H1, H0)).toEqual({ status: "already_holder" });
  });

  it("refuses ids that cannot be right before the database", async () => {
    const { port: p, seen } = handoverPort(ADMIN, [{ handover: C2 }]);
    expect(await p.handOver(TOKEN, "nije-id", H1, H0)).toEqual({ status: "not_found" });
    expect(await p.handOver(TOKEN, C1, "nije-id", H0)).toEqual({ status: "invalid_input" });
    expect(await p.handOver(TOKEN, C1, H1, "nije-id")).toEqual({ status: "invalid_input" });
    expect(seen).toEqual([]);
  });

  it("sends a course without a holder as null", async () => {
    const { port: p, seen } = handoverPort(ADMIN, [{ handover: C2 }]);
    expect(await p.handOver(TOKEN, C1, H1, null)).toEqual({ status: "handed_over" });
    expect(seen[1]!.values).toEqual([C1, H1, null]);
  });

  it("is forbidden to a user who is not an administrator, before the RPC", async () => {
    const { port: p, seen } = handoverPort(
      [{ authenticated: true, admin: false, self: false }],
      [{ handover: C2 }],
    );
    expect(await p.handOver(TOKEN, C1, H1, H0)).toEqual({ status: "forbidden" });
    expect(seen).toHaveLength(1);
  });

  it("is unauthorized without a live session, before the RPC", async () => {
    const { port: p, seen } = handoverPort(
      [{ authenticated: false, admin: false, self: null }],
      [{ handover: C2 }],
    );
    expect(await p.handOver(TOKEN, C1, H1, H0)).toEqual({ status: "unauthorized" });
    expect(seen).toHaveLength(1);
  });

  it("refuses a handover to oneself, before the RPC", async () => {
    const { port: p, seen } = handoverPort(
      [{ authenticated: true, admin: true, self: true }],
      [{ handover: C2 }],
    );
    expect(await p.handOver(TOKEN, C1, H1, H0)).toEqual({ status: "invalid_input" });
    expect(seen).toHaveLength(1);
  });

  it("reads a ZD403 from the RPC as a course it cannot find", async () => {
    const { port: p } = handoverPort(ADMIN, sqlError("ZD403"));
    expect(await p.handOver(TOKEN, C1, H1, H0)).toEqual({ status: "not_found" });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    expect(await handoverPort(ADMIN, sqlError(code)).port.handOver(TOKEN, C1, H1, H0)).toEqual({
      status,
    });
  });

  it.each([
    ["no actor row", [], [{ handover: C2 }]],
    ["a role that is not a boolean", [{ admin: "da", self: false }], [{ handover: C2 }]],
    ["no handover row", ADMIN, []],
    ["a handover that is not an id", ADMIN, [{ handover: "nije-id" }]],
  ])("throws for %s, so nothing is committed", async (_what, actor, handover) => {
    await expect(handoverPort(actor, handover).port.handOver(TOKEN, C1, H1, H0)).rejects.toThrow(
      "unconfirmed",
    );
  });

  it("throws any other database error", async () => {
    await expect(
      handoverPort(ADMIN, sqlError("40001")).port.handOver(TOKEN, C1, H1, H0),
    ).rejects.toThrow("izmisljena");
  });
});
