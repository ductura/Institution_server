// FUN-KOPIJA-SRV: the port of copying a course's assignments over a fake withActor. The input is
// checked before the database, the answer is confirmed inside the transaction, and ZD401, ZD403,
// ZD409 and ZD422 are outcomes. Every id below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createCourseCopy } from "./course-copy.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const FROM = "00000000-0000-4000-8000-0000000000b1";
const TO = "00000000-0000-4000-8000-0000000000b2";
const K = "00000000-0000-4000-8000-000000220001";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const C1 = "00000000-0000-4000-8000-000000220011";
const C2 = "00000000-0000-4000-8000-000000220012";
const input = { sourceCourseId: FROM, targetCourseId: TO, requestKey: K, shiftDays: 364 };

function port(answer: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  let committed = false;
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    const result = await fn(tx);
    committed = true;
    return result;
  }) as WithActor;
  return { port: createCourseCopy(withActor), seen, committed: () => committed };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

describe("copy", () => {
  it("copies through the RPC and answers the pairs in the database's order", async () => {
    const { port: p, seen } = port([
      { sourceId: A2, id: C2 },
      { sourceId: A1, id: C1 },
    ]);
    expect(await p.copy(TOKEN, input)).toEqual({
      status: "copied",
      copies: [
        { sourceId: A2, id: C2 },
        { sourceId: A1, id: C1 },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.text).toContain("institution.copy_course_assignments(");
    expect(seen[0]?.text).toContain("ORDER BY c.n");
    expect(seen[0]?.values).toEqual([FROM, TO, K, 364]);
  });

  it("answers a course with no assignments as no copies", async () => {
    const { port: p } = port([]);
    expect(await p.copy(TOKEN, { ...input, shiftDays: 0 })).toEqual({
      status: "copied",
      copies: [],
    });
  });

  it("answers a malformed course as not found, before the database", async () => {
    for (const bad of [
      { ...input, sourceCourseId: "nije-uuid" },
      { ...input, targetCourseId: TO.toUpperCase() },
    ]) {
      const { port: p, seen } = port([]);
      expect(await p.copy(TOKEN, bad)).toEqual({ status: "not_found" });
      expect(seen).toHaveLength(0);
    }
  });

  it("refuses a malformed key or shift before the database", async () => {
    for (const bad of [
      { ...input, requestKey: "nije-uuid" },
      { ...input, shiftDays: -1 },
      { ...input, shiftDays: 732 },
      { ...input, shiftDays: 1.5 },
      { ...input, shiftDays: Number.NaN },
    ]) {
      const { port: p, seen } = port([]);
      expect(await p.copy(TOKEN, bad)).toEqual({ status: "invalid_input" });
      expect(seen).toHaveLength(0);
    }
  });

  it("maps the refusals of the RPC to outcomes", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD409", "conflict"],
      ["ZD422", "invalid_input"],
    ] as const) {
      const { port: p } = port(sqlError(code));
      expect(await p.copy(TOKEN, input)).toEqual({ status });
    }
  });

  it("throws any other error", async () => {
    const { port: p } = port(sqlError("40001"));
    await expect(p.copy(TOKEN, input)).rejects.toThrow("izmisljena greska");
  });

  it("refuses inside the transaction an answer that is not distinct pairs of ids", async () => {
    for (const rows of [
      [{ sourceId: A1, id: "nije-uuid" }],
      [{ sourceId: A1.toUpperCase(), id: C1 }],
      [{ sourceId: A1 }],
      [
        { sourceId: A1, id: C1 },
        { sourceId: A1, id: C2 },
      ],
      [
        { sourceId: A1, id: C1 },
        { sourceId: A2, id: C1 },
      ],
      Array.from({ length: 101 }, (_, i) => ({
        sourceId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
      })),
    ]) {
      const { port: p, committed } = port(rows);
      await expect(p.copy(TOKEN, input)).rejects.toThrow("unconfirmed course copy");
      expect(committed()).toBe(false);
    }
  });
});
