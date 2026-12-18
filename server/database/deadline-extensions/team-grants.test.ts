// TIM-ROK-IZNIMKA-SRV: the port of a work team's deadline grants over a fake
// withActor. The input is checked before the database, the written row is
// confirmed inside the transaction, and ZD401, ZD403 and ZD422 are outcomes.
// Every id and date below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createTeamDeadlineGrants } from "./team-grants.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const A = "00000000-0000-4000-8000-0000000000a1";
const TEAM = "00000000-0000-4000-8000-0000000000b1";
const T = "00000000-0000-4000-8000-0000000000c1";
const G = "00000000-0000-4000-8000-0000000000f1";
const AT = "2026-12-27T23:00:00.000Z";
const PREVIOUS = "2026-12-20T23:00:00.000Z";
const CREATED = new Date("2026-11-21T09:15:00.000Z");

const row = (over: Record<string, unknown> = {}) => ({
  id: G,
  teamId: TEAM,
  kind: "late_exception",
  previousAt: null,
  at: new Date(AT),
  reasonId: "justified",
  createdBy: T,
  createdAt: CREATED,
  ...over,
});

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
  return { port: createTeamDeadlineGrants(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const input = {
  assignmentId: A,
  teamId: TEAM,
  kind: "late_exception",
  at: AT,
  reasonId: "justified",
};

describe("grantTeamDeadline", () => {
  it("refuses bad input before the database", async () => {
    for (const bad of [
      { ...input, assignmentId: "nije-uuid" },
      { ...input, teamId: "NIJE" },
      { ...input, kind: "pause" },
      { ...input, at: "2026-12-27" },
      { ...input, at: "2026-02-30T00:00:00.000Z" },
      { ...input, reasonId: "drugo" },
      { ...input, reasonId: "all" },
    ]) {
      const { port: p, seen } = port([row()]);
      expect(await p.grantTeamDeadline(TOKEN, bad)).toEqual({ status: "invalid_input" });
      expect(seen).toEqual([]);
    }
  });

  it("records a late exception and reads the row back", async () => {
    const { port: p, seen } = port([row()]);
    expect(await p.grantTeamDeadline(TOKEN, input)).toEqual({
      status: "granted",
      grant: {
        id: G,
        teamId: TEAM,
        kind: "late_exception",
        previousAt: null,
        at: AT,
        reasonId: "justified",
        createdBy: T,
        createdAt: CREATED.toISOString(),
      },
    });
    expect(seen[0]!.text).toContain("institution.grant_team_deadline");
    expect(seen[0]!.values).toEqual([A, TEAM, "late_exception", AT, "justified"]);
  });

  it("records an extension with the deadline it replaced", async () => {
    const { port: p } = port([row({ kind: "extension", previousAt: new Date(PREVIOUS) })]);
    const result = await p.grantTeamDeadline(TOKEN, { ...input, kind: "extension" });
    expect(result).toMatchObject({
      status: "granted",
      grant: { kind: "extension", previousAt: PREVIOUS },
    });
  });

  it("an answer that is not this grant throws, so the write rolls back", async () => {
    for (const answer of [
      [],
      [row(), row()],
      [row({ teamId: "00000000-0000-4000-8000-0000000000b2" })],
      [row({ kind: "extension", previousAt: new Date(PREVIOUS) })],
      [row({ reasonId: "technical" })],
      [row({ at: new Date("2026-12-28T23:00:00.000Z") })],
      [row({ previousAt: new Date(PREVIOUS) })],
    ]) {
      await expect(port(answer).port.grantTeamDeadline(TOKEN, input)).rejects.toThrow();
    }
  });

  it("maps ZD401, ZD403 and ZD422 to outcomes and throws anything else", async () => {
    expect(await port(sqlError("ZD401")).port.grantTeamDeadline(TOKEN, input)).toEqual({
      status: "unauthorized",
    });
    expect(await port(sqlError("ZD403")).port.grantTeamDeadline(TOKEN, input)).toEqual({
      status: "not_found",
    });
    expect(await port(sqlError("ZD422")).port.grantTeamDeadline(TOKEN, input)).toEqual({
      status: "invalid_input",
    });
    await expect(port(sqlError("XX000")).port.grantTeamDeadline(TOKEN, input)).rejects.toThrow();
  });
});

describe("listTeamDeadlineGrants", () => {
  it("a malformed assignment id is not_found before the database", async () => {
    const { port: p, seen } = port([]);
    expect(await p.listTeamDeadlineGrants(TOKEN, "nije-uuid")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it("reads the grants, the reason null on another teacher's", async () => {
    const { port: p, seen } = port([
      row(),
      row({ kind: "extension", previousAt: new Date(PREVIOUS), reasonId: null }),
    ]);
    const result = await p.listTeamDeadlineGrants(TOKEN, A);
    expect(result).toMatchObject({
      status: "read",
      grants: [
        { kind: "late_exception", reasonId: "justified" },
        { kind: "extension", reasonId: null },
      ],
    });
    expect(seen[0]!.text).toContain("institution.team_deadline_grants");
    expect(seen[0]!.values).toEqual([A]);
  });

  it("a row outside the shape throws", async () => {
    await expect(
      port([row({ kind: "pause" })]).port.listTeamDeadlineGrants(TOKEN, A),
    ).rejects.toThrow();
  });

  it("maps ZD401 and ZD403 to outcomes", async () => {
    expect(await port(sqlError("ZD401")).port.listTeamDeadlineGrants(TOKEN, A)).toEqual({
      status: "unauthorized",
    });
    expect(await port(sqlError("ZD403")).port.listTeamDeadlineGrants(TOKEN, A)).toEqual({
      status: "not_found",
    });
  });
});
