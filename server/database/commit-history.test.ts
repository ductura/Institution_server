import { describe, expect, it } from "vitest";

import { createEvidenceCommitHistory } from "./commit-history.ts";
import type { WithActor } from "./with-actor.ts";

// F4S-08, F4S-09: the history reads over withActor. A fault, a row of another
// form or more than one row is null, never a guess; only the session's token
// reaches the database.
describe("createEvidenceCommitHistory", () => {
  const reader = (rows: unknown[] | Error) => {
    const calls: { token: unknown; text: string; values: readonly unknown[] }[] = [];
    const withActor: WithActor = async (token, fn) =>
      fn({
        async query(text, values = []) {
          calls.push({ token, text, values });
          if (rows instanceof Error) throw rows;
          return { rows: rows as never[], rowCount: rows.length };
        },
      });
    return { history: createEvidenceCommitHistory(withActor), calls };
  };
  const QUERY = { documentId: "dok-1", fromRevision: 1, toRevision: 3, sessionId: "sesija-1" };

  it("reads the kept body of one hash of the session's own work", async () => {
    const { history, calls } = reader([{ body: "{}" }]);
    expect(await history.documentAt("t", "dok-1", "a".repeat(64))).toBe("{}");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.token).toBe("t");
    expect(calls[0]!.text).toContain("app.read_replay_checkpoints");
    expect(calls[0]!.values).toEqual(["dok-1", "a".repeat(64)]);
  });

  it("answers null for no row, two rows, a body of another type and a fault", async () => {
    for (const rows of [[], [{ body: "{}" }, { body: "{}" }], [{ body: 1 }], new Error("x")]) {
      expect(await reader(rows).history.documentAt("t", "dok-1", "a".repeat(64))).toBeNull();
    }
  });

  it("asks for a revision in (M, N] of another session and takes only a boolean", async () => {
    const { history, calls } = reader([{ other: false }]);
    expect(await history.otherSessionBetween("t", QUERY)).toBe(false);
    expect(calls[0]!.values).toEqual(["dok-1", 1, 3, "sesija-1"]);
    expect(calls[0]!.text).toContain("g.session_id <> $4");
    expect(await reader([{ other: true }]).history.otherSessionBetween("t", QUERY)).toBe(true);
    for (const rows of [[], [{ other: "true" }], new Error("x")]) {
      expect(await reader(rows).history.otherSessionBetween("t", QUERY)).toBeNull();
    }
  });
});
