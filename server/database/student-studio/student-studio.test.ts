import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { createStudentStudio, isStudentStudioState } from "./index.ts";

function storeFor(rows: unknown[]) {
  const calls: unknown[] = [];
  const withActor: WithActor = (token, work) =>
    work({
      async query(sql: string, values: readonly unknown[]) {
        calls.push({ token, sql, values });
        return { rows, rowCount: rows.length };
      },
    } as ActorTransaction);
  return { store: createStudentStudio(withActor), calls };
}

describe("student Studio", () => {
  it("uses the empty revision returned by the student's own read", async () => {
    const { store, calls } = storeFor([{ revision: "0", state: "{}" }]);
    expect(await store.get("session", "work")).toEqual({ status: "ok", revision: 0, state: "{}" });
    expect(calls).toEqual([
      {
        token: "session",
        sql: expect.stringContaining("get_student_studio($1)"),
        values: ["work"],
      },
    ]);
  });

  it("binds the expected revision and preserves the exact state", async () => {
    const state = '{ "dnevnik" : ["Suziti temu"] }';
    const { store, calls } = storeFor([{ revision: "8", state }]);
    expect(await store.save("session", "work", 7, state)).toEqual({
      status: "saved",
      revision: 8,
      state,
    });
    expect(calls).toEqual([
      {
        token: "session",
        sql: expect.stringContaining("save_student_studio($1, $2, $3)"),
        values: ["work", 7, state],
      },
    ]);
    expect(await store.save("session", "work", 6, state)).toEqual({ status: "unavailable" });
    expect(await store.save("session", "work", 7, "{}")).toEqual({ status: "unavailable" });
  });

  it("accepts only encoded JSON objects up to 256 KiB of UTF-8", () => {
    const full = JSON.stringify({ a: "č".repeat(131068) });
    expect(isStudentStudioState(full)).toBe(true);
    for (const bad of [full + " ", "{", "null", "[]", "3", '"x"', {}, null, undefined]) {
      expect(isStudentStudioState(bad)).toBe(false);
    }
  });

  it("refuses a base64 data: URL anywhere, however it is written", () => {
    for (const bad of [
      '{"voice":[{"clip":"data:audio/webm;base64,GkXf"}]}',
      '{"data:audio/webm;base64,GkXf":1}',
      '{"slika":"DATA:image/png;BASE64,iVBO"}',
      '{"zvuk":"data\\u003aaudio/webm\\u003bbase64,GkXf"}',
      '{"a":["prije",{"b":"data:application/pdf;base64,JVBE"}]}',
    ]) {
      expect(isStudentStudioState(bad)).toBe(false);
    }
    expect(isStudentStudioState('{"izvor":"data: tablica 2","kodiranje":"base64"}')).toBe(true);
    expect(isStudentStudioState('{"a":";base64, prije data:"}')).toBe(true);
  });

  it("refuses what the database cannot read as jsonb, but not the same text written out", () => {
    for (const bad of [
      '{"a":"\\u0000"}',
      '{"a\\u0000":1}',
      '{"a":"\\ud800"}',
      '{"a":"\\\\\\u0000"}',
    ]) {
      expect(isStudentStudioState(bad)).toBe(false);
    }
    for (const good of ['{"a":"\\\\u0000"}', '{"a":"\\ud83d\\ude00"}', '{"a":"\\\\ud800"}']) {
      expect(isStudentStudioState(good)).toBe(true);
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
      [{ ...row, state: '{"a":"data:audio/webm;base64,AAAA"}' }],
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
    const store = createStudentStudio(async () => {
      throw Object.assign(new Error("private"), { code });
    });
    expect(await store.save("session", "work", 0, "{}")).toEqual({ status });
  });
});
