import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { createTeacherStudio, isTeacherStudioState } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

function storeFor(rows: unknown[]) {
  const calls: unknown[] = [];
  const withActor: WithActor = (token, work) =>
    work({
      async query(sql: string, values: readonly unknown[]) {
        calls.push({ token, sql, values });
        return { rows, rowCount: rows.length };
      },
    } as ActorTransaction);
  return { store: createTeacherStudio(withRefs(withActor)), calls };
}

describe("teacher Studio", () => {
  it("uses the empty revision returned by the teacher's own read", async () => {
    const { store, calls } = storeFor([{ revision: "0", state: "{}" }]);
    expect(await store.get("session", "work")).toEqual({ status: "ok", revision: 0, state: "{}" });
    expect(calls).toEqual([
      {
        token: "session",
        sql: expect.stringContaining("get_teacher_studio($1)"),
        values: ["work"],
      },
    ]);
  });

  it("binds the expected revision and preserves the exact state", async () => {
    const state = '{ "bilješka" : "čitanje" }';
    const { store, calls } = storeFor([{ revision: "8", state }]);
    expect(await store.save("session", "work", 7, state)).toEqual({
      status: "saved",
      revision: 8,
      state,
    });
    expect(calls).toEqual([
      {
        token: "session",
        sql: expect.stringContaining("save_teacher_studio($1, $2, $3)"),
        values: ["work", 7, state],
      },
    ]);
    expect(await store.save("session", "work", 6, state)).toEqual({ status: "unavailable" });
    expect(await store.save("session", "work", 7, "{}")).toEqual({ status: "unavailable" });
  });

  it("accepts only encoded JSON objects up to 256 KiB of UTF-8", () => {
    const full = JSON.stringify({ a: "č".repeat(131068) });
    expect(isTeacherStudioState(full)).toBe(true);
    for (const bad of [full + " ", "{", "null", "[]", "3", '"x"', {}, null, undefined]) {
      expect(isTeacherStudioState(bad)).toBe(false);
    }
  });

  it("refuses malformed answers, including a nonempty state at revision zero", async () => {
    const row = { revision: "1", state: "{}" };
    for (const rows of [
      [],
      [row, row],
      [null],
      [{ revision: "0", state: '{"x":1}' }],
      [{ ...row, state: "[]" }],
      [{ ...row, revision: "-1" }],
      [{ ...row, revision: "9007199254740992" }],
    ]) {
      expect(await storeFor(rows).store.get("session", "work")).toEqual({ status: "unavailable" });
    }
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("returns a closed status for %s", async (code, status) => {
    const store = createTeacherStudio(async () => {
      throw Object.assign(new Error("private"), { code });
    });
    expect(await store.save("session", "work", 0, "{}")).toEqual({ status });
  });
});
