// SRV-LEKTA-ZAHTJEV-USTANOVE: the port of Lekta's waiting list, over a fake transaction. Who
// may is the database's (352-lekta-faculty-request.sql); here: what reaches it and how its
// answers map. Invented values only.
import { describe, expect, it, vi } from "vitest";

import type { WithActor } from "../index.ts";

import { createLektaFacultyRequests, requestGroupOf } from "./lekta-faculty-requests.ts";

const TOKEN = "T".repeat(43);
const ROW = {
  facultyName: "Izmišljeni fakultet",
  studyName: null,
  requestCount: 2,
  firstRequestedOn: "2026-12-11",
  lastRequestedOn: "2026-12-12",
};
const failure = (code: string) => Object.assign(new Error(code), { code });

function fake(answer: object[] | Error) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
    if (answer instanceof Error) throw answer;
    return { rows: answer, rowCount: answer.length };
  });
  const withActor = vi.fn((token: string, run: Parameters<WithActor>[1]) => {
    expect(token).toBe(TOKEN);
    return run({ query } as never);
  }) as unknown as WithActor;
  return { query, requests: createLektaFacultyRequests(withActor) };
}

describe("requestGroupOf", () => {
  it("takes a row of the function's shape", () => {
    expect(requestGroupOf(ROW)).toEqual(ROW);
    expect(requestGroupOf({ ...ROW, studyName: "Izmišljeni studij" }).studyName).toBe(
      "Izmišljeni studij",
    );
  });

  it.each([
    ["no row", undefined],
    ["an empty faculty", { ...ROW, facultyName: "" }],
    ["an empty study", { ...ROW, studyName: "" }],
    ["a count of zero", { ...ROW, requestCount: 0 }],
    ["a count as text", { ...ROW, requestCount: "2" }],
    ["a day as a date", { ...ROW, firstRequestedOn: new Date("2026-12-11") }],
    ["a day with a time", { ...ROW, lastRequestedOn: "2026-12-12T00:00:00Z" }],
  ])("refuses %s", (_name, row) => {
    expect(() => requestGroupOf(row as never)).toThrow("malformed row");
  });
});

describe("send", () => {
  it("passes the two names to the function, a missing study as null", async () => {
    const { query, requests } = fake([{}]);
    await expect(requests.send(TOKEN, { facultyName: "Izmišljeni fakultet" })).resolves.toEqual({
      status: "sent",
    });
    expect(query).toHaveBeenCalledWith(
      "SELECT institution.submit_lekta_faculty_request($1::text, $2::text)",
      ["Izmišljeni fakultet", null],
    );
    await requests.send(TOKEN, { facultyName: "F", studyName: "S" });
    expect(query.mock.calls[1]?.[1]).toEqual(["F", "S"]);
  });

  it("passes the request key before the names (ARH-S9b)", async () => {
    const key = "0f0f0f0f-0000-4000-8000-0000000000ab";
    const { query, requests } = fake([{}]);
    await expect(requests.send(TOKEN, { facultyName: "F", requestKey: key })).resolves.toEqual({
      status: "sent",
    });
    expect(query.mock.calls).toEqual([
      [
        "SELECT institution.submit_lekta_faculty_request_with_key($1::uuid, $2::text, $3::text)",
        [key, "F", null],
      ],
    ]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD422", "invalid_input"],
    ["ZD429", "too_many_attempts"],
  ])("maps %s to %s", async (code, status) => {
    const { requests } = fake(failure(code));
    await expect(requests.send(TOKEN, { facultyName: "F" })).resolves.toEqual({ status });
  });

  it("throws anything else, a refusal of the list included", async () => {
    await expect(fake(failure("ZD403")).requests.send(TOKEN, { facultyName: "F" })).rejects.toThrow(
      "ZD403",
    );
    await expect(
      fake(new Error("down")).requests.send(TOKEN, { facultyName: "F" }),
    ).rejects.toThrow("down");
  });
});

describe("list", () => {
  it("answers the groups in the database's order", async () => {
    const second = { ...ROW, facultyName: "Drugi fakultet", requestCount: 1 };
    const { query, requests } = fake([ROW, second]);
    await expect(requests.list(TOKEN)).resolves.toEqual({
      status: "listed",
      requests: [ROW, second],
    });
    expect(query.mock.calls[0]?.[0]).toContain("FROM institution.lekta_faculty_requests()");
  });

  it("answers an empty list", async () => {
    await expect(fake([]).requests.list(TOKEN)).resolves.toEqual({
      status: "listed",
      requests: [],
    });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
  ])("maps %s to %s", async (code, status) => {
    await expect(fake(failure(code)).requests.list(TOKEN)).resolves.toEqual({ status });
  });

  it("throws a row of another shape and any other error", async () => {
    await expect(fake([{ ...ROW, requestCount: -1 }]).requests.list(TOKEN)).rejects.toThrow(
      "malformed row",
    );
    await expect(fake(failure("ZD429")).requests.list(TOKEN)).rejects.toThrow("ZD429");
  });
});
