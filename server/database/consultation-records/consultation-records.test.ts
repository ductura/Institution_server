// The consultation records port over a fake withActor: the statements and
// their parameters, the refusals as outcomes, every row checked. Every value is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import {
  createConsultationRecords,
  heldAtMinute,
  isCalendarDate,
  recordsOf,
  withConfirmations,
} from "./consultation-records.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const R1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const R2 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c12";
const A1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c21";
const MINUTE = new Date("2026-11-19T09:30:00.000Z");
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

/** `answer` for every statement but the read of the answers, which gets `confirmations`. */
function fake(answer: unknown[] | Error, confirmations: unknown[] = []) {
  const seen: { token: unknown; sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        const rows = sql.includes("list_consultation_confirmations") ? confirmations : answer;
        return { rows, rowCount: rows.length };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return { port: createConsultationRecords(withRefs(withActor)), seen };
}

const row = (recordId: string, additionId: string | null = null) => ({
  recordId,
  heldOn: "2026-11-18",
  revision: "3",
  topic: "Izmišljena tema",
  agreement: "",
  additionId,
  additionBody: additionId === null ? null : "Dopuna.",
  additionMinute: additionId === null ? null : MINUTE,
});

describe("list", () => {
  it("groups the additions under their record, in the order of the rows", async () => {
    const { port, seen } = fake([
      row(R1, A1),
      row(R1, "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c22"),
      row(R2),
    ]);
    const answer = await port.list(TOKEN, DOCUMENT);
    expect(seen[1]?.sql).toContain("FROM collaboration.list_consultation_records($1)");
    expect(seen[1]?.values).toEqual([DOCUMENT]);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.records.map((r) => [r.id, r.additions.length])).toEqual([
      [R1, 2],
      [R2, 0],
    ]);
    expect(answer.records[0]?.additions[0]).toEqual({
      id: A1,
      text: "Dopuna.",
      createdAt: "2026-11-19T09:30:00.000Z",
    });
    expect(answer.records[0]?.revision).toBe(3);
    expect(answer.records[0]?.heldAt).toBeNull();
    expect(answer.records[0]?.confirmation).toBeNull();
  });

  it("reads the answers in the same transaction and sets them on their records (D17)", async () => {
    const { port, seen } = fake(
      [row(R1, A1), row(R2)],
      [
        { recordId: R1, state: "confirmed", objection: null, answeredAt: MINUTE },
        { recordId: R2, state: "objected", objection: "Ne slažem se.", answeredAt: MINUTE },
      ],
    );
    const answer = await port.list(TOKEN, DOCUMENT);
    expect(seen.map((s) => s.token)).toEqual([TOKEN, TOKEN]);
    // The answers before the records: a record answered between the two reads is still listed.
    expect(seen[0]?.sql).toContain("FROM collaboration.list_consultation_confirmations($1)");
    expect(seen[0]?.values).toEqual([DOCUMENT]);
    expect(answer.status === "ok" && answer.records.map((r) => r.confirmation)).toEqual([
      { state: "confirmed", objection: null, answeredAt: "2026-11-19T09:30:00.000Z" },
      { state: "objected", objection: "Ne slažem se.", answeredAt: "2026-11-19T09:30:00.000Z" },
    ]);
  });

  it("is unavailable when an answer row is not what the function returns", async () => {
    const good = { recordId: R1, state: "confirmed", objection: null, answeredAt: MINUTE };
    for (const bad of [
      { ...good, state: "accepted" },
      { ...good, objection: "tekst" },
      { ...good, state: "objected" },
      { ...good, answeredAt: new Date("2026-11-19T09:30:05.000Z") },
      { ...good, recordId: R2 },
    ]) {
      expect((await fake([row(R1)], [bad]).port.list(TOKEN, DOCUMENT)).status).toBe("unavailable");
    }
    expect(withConfirmations([], [good, good])).toBeNull();
  });

  it("reads the time of a meeting as its whole minute (F4 wave 2 #2)", async () => {
    const answer = await fake([
      { ...row(R1), heldAt: new Date("2026-11-18T10:15:00.000Z") },
    ]).port.list(TOKEN, DOCUMENT);
    expect(answer.status === "ok" && answer.records[0]?.heldAt).toBe("2026-11-18T10:15:00.000Z");
  });

  it("answers an empty list for a work with no record", async () => {
    expect(await fake([]).port.list(TOKEN, DOCUMENT)).toEqual({ status: "ok", records: [] });
  });

  it("turns the database refusals into outcomes and rethrows the rest", async () => {
    expect(await fake(coded("ZD401")).port.list(TOKEN, DOCUMENT)).toEqual({
      status: "unauthenticated",
    });
    expect(await fake(coded("ZD403")).port.list(TOKEN, DOCUMENT)).toEqual({ status: "not_found" });
    await expect(fake(coded("08006")).port.list(TOKEN, DOCUMENT)).rejects.toThrow();
  });

  it("vouches for no row it cannot check", () => {
    expect(recordsOf([{ ...row(R1), revision: "0" }])).toBeNull();
    expect(recordsOf([{ ...row(R1), heldOn: "2026-02-30" }])).toBeNull();
    expect(recordsOf([{ ...row(R1), recordId: "x" }])).toBeNull();
    expect(
      recordsOf([{ ...row(R1, A1), additionMinute: new Date("2026-11-19T09:30:01.000Z") }]),
    ).toBeNull();
    expect(recordsOf([{ ...row(R1), heldAt: new Date("2026-11-18T10:15:30.000Z") }])).toBeNull();
    expect(recordsOf([{ ...row(R1), heldAt: "2026-11-18T10:15:00.000Z" }])).toBeNull();
  });
});

const REQUEST_KEY = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c99";

describe("create", () => {
  const input = { heldOn: "2026-11-18", revision: 3, topic: "Tema", agreement: "Dogovor." };

  it("asks create_consultation_record_v2 once and answers the record without additions", async () => {
    const { port, seen } = fake([{ id: R1 }]);
    expect(await port.create(TOKEN, DOCUMENT, input)).toEqual({
      status: "ok",
      record: { id: R1, ...input, additions: [], heldAt: null, confirmation: null },
    });
    expect(seen[0]?.sql).toContain("collaboration.create_consultation_record_v2(");
    expect(seen[0]?.values).toEqual([DOCUMENT, "2026-11-18", 3, "Tema", "Dogovor.", null]);
  });

  it("sends the time as given and answers its whole minute", async () => {
    const { port, seen } = fake([{ id: R1 }]);
    const answer = await port.create(TOKEN, DOCUMENT, {
      ...input,
      heldAt: "2026-11-18T10:15:42.5Z",
    });
    expect(answer).toEqual({
      status: "ok",
      record: {
        id: R1,
        ...input,
        additions: [],
        heldAt: "2026-11-18T10:15:00.000Z",
        confirmation: null,
      },
    });
    expect(seen[0]?.values[5]).toBe("2026-11-18T10:15:42.5Z");
  });

  it("refuses a time that is not a real instant before the database", async () => {
    const { port, seen } = fake([{ id: R1 }]);
    for (const heldAt of [
      "2026-02-30T10:15Z",
      "2026-11-18T25:00Z",
      "2026-11-18T10:15:60Z",
      "jučer",
    ]) {
      expect(await port.create(TOKEN, DOCUMENT, { ...input, heldAt })).toEqual({
        status: "invalid_input",
      });
    }
    expect(seen).toHaveLength(0);
  });

  it("refuses a date that does not exist before the database", async () => {
    const { port, seen } = fake([{ id: R1 }]);
    expect(await port.create(TOKEN, DOCUMENT, { ...input, heldOn: "2026-02-30" })).toEqual({
      status: "invalid_input",
    });
    expect(seen).toHaveLength(0);
  });

  it("maps ZD422 to invalid_input and ZD403 to not_found", async () => {
    expect((await fake(coded("ZD422")).port.create(TOKEN, DOCUMENT, input)).status).toBe(
      "invalid_input",
    );
    expect((await fake(coded("ZD403")).port.create(TOKEN, DOCUMENT, input)).status).toBe(
      "not_found",
    );
  });
});

describe("the request key (ARH-S9b)", () => {
  const input = { heldOn: "2026-11-18", revision: 3, topic: "Tema", agreement: "Dogovor." };

  it("sends the key last to the function that takes it", async () => {
    const record = fake([{ id: R1 }]);
    await record.port.create(TOKEN, DOCUMENT, input, REQUEST_KEY);
    expect(record.seen[0]?.sql).toContain("collaboration.create_consultation_record_with_key(");
    expect(record.seen[0]?.values.at(-1)).toBe(REQUEST_KEY);
    const addition = fake([{ id: A1, createdAt: MINUTE }]);
    await addition.port.addAddition(TOKEN, DOCUMENT, R1, "Dopuna.", REQUEST_KEY);
    expect(addition.seen[0]?.sql).toContain("add_consultation_addition_with_key(");
    expect(addition.seen[0]?.values).toEqual([DOCUMENT, R1, "Dopuna.", REQUEST_KEY]);
  });

  it("reads the key with other content as invalid input, not as a conflict", async () => {
    const { port } = fake(coded("ZD409"));
    const record = await port.create(TOKEN, DOCUMENT, input, REQUEST_KEY);
    expect(record).toEqual({ status: "invalid_input" });
    expect(await port.addAddition(TOKEN, DOCUMENT, R1, "x", REQUEST_KEY)).toEqual({
      status: "invalid_input",
    });
  });
});

describe("addAddition", () => {
  it("asks add_consultation_addition with the work, the record and the text", async () => {
    const { port, seen } = fake([{ id: A1, createdAt: MINUTE }]);
    expect(await port.addAddition(TOKEN, DOCUMENT, R1, "Dopuna.")).toEqual({
      status: "ok",
      addition: { id: A1, text: "Dopuna.", createdAt: "2026-11-19T09:30:00.000Z" },
    });
    expect(seen[0]?.values).toEqual([DOCUMENT, R1, "Dopuna."]);
  });

  it("is unavailable when the row is not what the function returns", async () => {
    expect((await fake([]).port.addAddition(TOKEN, DOCUMENT, R1, "x")).status).toBe("unavailable");
  });
});

describe("answer", () => {
  it("asks answer_consultation_record with the work, the record, the state and no text", async () => {
    const { port, seen } = fake([{ answeredAt: MINUTE }]);
    expect(await port.answer(TOKEN, DOCUMENT, R1, { state: "confirmed" })).toEqual({
      status: "ok",
      confirmation: { state: "confirmed", objection: null, answeredAt: "2026-11-19T09:30:00.000Z" },
    });
    expect(seen[0]?.sql).toContain(
      "collaboration.answer_consultation_record($1, $2::uuid, $3, $4)",
    );
    expect(seen[0]?.values).toEqual([DOCUMENT, R1, "confirmed", null]);
  });

  it("sends the text of an objection", async () => {
    const { port, seen } = fake([{ answeredAt: MINUTE }]);
    const answer = await port.answer(TOKEN, DOCUMENT, R1, { state: "objected", objection: "Ne." });
    expect(answer.status === "ok" && answer.confirmation.objection).toBe("Ne.");
    expect(seen[0]?.values).toEqual([DOCUMENT, R1, "objected", "Ne."]);
  });

  it("maps ZD409 to conflict, ZD403 to not_found and ZD422 to invalid_input", async () => {
    const input = { state: "confirmed" } as const;
    expect(await fake(coded("ZD409")).port.answer(TOKEN, DOCUMENT, R1, input)).toEqual({
      status: "conflict",
    });
    expect((await fake(coded("ZD403")).port.answer(TOKEN, DOCUMENT, R1, input)).status).toBe(
      "not_found",
    );
    expect((await fake(coded("ZD422")).port.answer(TOKEN, DOCUMENT, R1, input)).status).toBe(
      "invalid_input",
    );
    await expect(fake(coded("08006")).port.answer(TOKEN, DOCUMENT, R1, input)).rejects.toThrow();
  });

  it("is unavailable when the row is not a whole minute", async () => {
    for (const rows of [[], [{ answeredAt: new Date("2026-11-19T09:30:01.000Z") }]]) {
      expect(
        (await fake(rows).port.answer(TOKEN, DOCUMENT, R1, { state: "confirmed" })).status,
      ).toBe("unavailable");
    }
  });
});

describe("heldAtMinute", () => {
  it("keeps the whole UTC minute of a real instant, null for none", () => {
    expect(heldAtMinute(null)).toBeNull();
    expect(heldAtMinute(undefined)).toBeNull();
    expect(heldAtMinute("2026-11-18T10:15Z")).toBe("2026-11-18T10:15:00.000Z");
    expect(heldAtMinute("2026-11-18T10:15:59.999Z")).toBe("2026-11-18T10:15:00.000Z");
    expect(heldAtMinute("1969-12-31T23:59:30Z")).toBe("1969-12-31T23:59:00.000Z");
    expect(heldAtMinute("2026-11-18T10:15:00+01:00")).toBeUndefined();
    expect(heldAtMinute("2026-11-31T10:15Z")).toBeUndefined();
  });
});

describe("isCalendarDate", () => {
  it("accepts real days only", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("26-11-18")).toBe(false);
    expect(isCalendarDate(20261118)).toBe(false);
  });
});
