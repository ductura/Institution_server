// PROC-DRIVE-SRV: the port keeps every cloud version or none. A refusal of any version leaves
// the transaction by a throw, so the real withActor rolls back the versions already prepared;
// a database message never reaches the answer. All values are invented.
import { describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createMilestoneCloudSources, type CloudMilestoneVersionInput } from "./index.ts";

const AT = new Date("2026-11-21T09:00:00.000Z");
const version = (n: number): CloudMilestoneVersionInput => ({
  versionId: `0b6f3c4d-1e2a-4b5c-8d9e-0f1a2b3c4d5${n}`,
  fileFormat: "docx",
  rawByteLength: 1024,
  content: "{}",
  contentSha256: "a".repeat(64),
  providerSavedAt: "2026-11-20T10:15:00.000Z",
});
const input = (count: number) => ({
  documentId: "izmisljeni-rad",
  milestoneId: "5d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e",
  provider: "google" as const,
  versions: Array.from({ length: count }, (_, i) => version(i)),
});

/** A withActor that records whether the transaction ended by a throw (a rollback). */
function scripted(answers: Array<Record<string, unknown>[] | Error>) {
  const query = vi.fn<ActorTransaction["query"]>();
  for (const answer of answers) {
    if (answer instanceof Error) query.mockRejectedValueOnce(answer);
    else query.mockResolvedValueOnce({ rows: answer, rowCount: answer.length } as never);
  }
  const ends: Array<"commit" | "rollback"> = [];
  const withActor: WithActor = async (_token, run) => {
    try {
      const result = await run({ query: query as ActorTransaction["query"] });
      ends.push("commit");
      return result;
    } catch (thrown) {
      ends.push("rollback");
      throw thrown;
    }
  };
  return { query, ends, port: createMilestoneCloudSources(withActor) };
}

describe("prepareAll", () => {
  it("keeps every version in one transaction, each with its own prepare time", async () => {
    // Each prepare is its own statement, so PostgreSQL's statement_timestamp() differs.
    const { query, ends, port } = scripted([
      [{ outcome: "prepared", preparedAt: AT }],
      [{ outcome: "prepared", preparedAt: new Date("2026-11-21T09:00:00.321Z") }],
    ]);
    expect(await port.prepareAll("t", input(2))).toEqual({
      status: "prepared",
      preparedAt: ["2026-11-21T09:00:00.000Z", "2026-11-21T09:00:00.321Z"],
    });
    expect(ends).toEqual(["commit"]);
    expect(query.mock.calls[1]![1]).toEqual([
      "izmisljeni-rad",
      "5d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e",
      version(1).versionId,
      "docx",
      1024,
      "{}",
      "a".repeat(64),
      "google",
      "2026-11-20T10:15:00.000Z",
    ]);
  });

  const NEXT = "0b6f3c4d-1e2a-4b5c-8d9e-0f1a2b3c4d59";
  const once = (count: number) => ({ ...input(count), once: { nextVersionId: NEXT } });
  const answer = (replayed: boolean) => [{ outcome: "prepared", preparedAt: AT, replayed }];

  it("ARH-S9b: with a request key asks for a replay, and the last version names the next id", async () => {
    for (const replayed of [false, true]) {
      const { query, ends, port } = scripted([answer(replayed), answer(replayed)]);
      expect(await port.prepareAll("t", once(2))).toMatchObject({ status: "prepared" });
      expect(ends).toEqual(["commit"]);
      for (const [sql] of query.mock.calls)
        expect(sql).toContain("prepare_cloud_milestone_version_once(");
      expect(query.mock.calls.map(([, values]) => values![9])).toEqual([null, NEXT]);
    }
  });

  it("ARH-S9b: a list kept only in part under the key is other content and keeps nothing", async () => {
    const { ends, port } = scripted([answer(true), answer(false)]);
    expect(await port.prepareAll("t", once(2))).toEqual({ status: "invalid" });
    expect(ends).toEqual(["rollback"]);
  });

  it("rolls back the versions already prepared when a later one is not allowed", async () => {
    const { ends, port } = scripted([
      [{ outcome: "prepared", preparedAt: AT }],
      [{ outcome: "not_allowed" }],
    ]);
    expect(await port.prepareAll("t", input(2))).toEqual({ status: "not_allowed" });
    expect(ends).toEqual(["rollback"]);
  });

  it("rolls back on a refusal of the database and gives a closed status", async () => {
    const zd = (code: string) => Object.assign(new Error("izmisljena poruka baze"), { code });
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "not_found"],
      ["ZD422", "invalid"],
      ["ZD409", "invalid"],
      ["XX000", "unavailable"],
    ] as const) {
      const { ends, port } = scripted([[{ outcome: "prepared", preparedAt: AT }], zd(code)]);
      expect(await port.prepareAll("t", input(2))).toEqual({ status });
      expect(ends).toEqual(["rollback"]);
    }
  });

  it("rolls back a row of an unexpected shape", async () => {
    for (const second of [
      [{ outcome: "prepared", preparedAt: "2026-11-21" }],
      [{ outcome: "izmisljeno", preparedAt: AT }],
      [],
    ]) {
      const { ends, port } = scripted([[{ outcome: "prepared", preparedAt: AT }], second]);
      expect(await port.prepareAll("t", input(2))).toEqual({ status: "unavailable" });
      expect(ends).toEqual(["rollback"]);
    }
  });

  it("asks nothing for no version", async () => {
    const { query, port } = scripted([]);
    expect(await port.prepareAll("t", input(0))).toEqual({ status: "invalid" });
    expect(query).not.toHaveBeenCalled();
  });
});

describe("read", () => {
  it("gives the source, none for a version not from a cloud drive, and refuses an odd provider", async () => {
    const saved = new Date("2026-11-20T10:15:00.000Z");
    expect(
      await scripted([[{ provider: "google", providerSavedAt: saved }]]).port.read("t", "r", "v"),
    ).toEqual({
      status: "read",
      source: { provider: "google", providerSavedAt: "2026-11-20T10:15:00.000Z" },
    });
    expect(await scripted([[]]).port.read("t", "r", "v")).toEqual({ status: "read", source: null });
    expect(
      await scripted([[{ provider: "dropbox", providerSavedAt: saved }]]).port.read("t", "r", "v"),
    ).toEqual({ status: "unavailable" });
  });
});
