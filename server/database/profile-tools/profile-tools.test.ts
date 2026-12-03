// SRV-ED-PROFIL-ALATI: the adapter reads exactly the known tools in their order; anything else is an
// error, and a refusal of the database is an outcome. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createProfileToolsPort } from "./index.ts";

function over(rows: unknown[]): { withActor: WithActor; seen: unknown[][] } {
  const seen: unknown[][] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values: unknown[]) {
        seen.push([token, text, values]);
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { withActor, seen };
}

describe("createProfileToolsPort", () => {
  const ID = "00000000-0000-4000-8000-0000000000a1";
  const at = new Date("2026-12-03T10:00:00.000Z");

  it("reads and sets the tools, the instant as ISO text, the set in canonical order", async () => {
    const { withActor, seen } = over([{ tools: ["formula", "chem"], changedAt: at }]);
    const port = createProfileToolsPort(withActor);
    const read = { status: "read", tools: ["formula", "chem"], changedAt: at.toISOString() };
    expect(await port.read("t", ID)).toEqual(read);
    expect(await port.set("t", ID, ["chem", "formula"])).toEqual(read);
    expect(seen.map(([token, , values]) => [token, values])).toEqual([
      ["t", [ID]],
      ["t", [ID, ["formula", "chem"]]],
    ]);
  });

  it("the student reads only the tools", async () => {
    const { withActor, seen } = over([{ tools: ["code"] }]);
    const port = createProfileToolsPort(withActor);
    expect(await port.readAsStudent("t", ID)).toEqual({ status: "read", tools: ["code"] });
    expect(String(seen[0]?.[1])).toContain("institution.student_profile_tools");
  });

  it("never changed reads no tools and a null instant", async () => {
    const port = createProfileToolsPort(over([{ tools: [], changedAt: null }]).withActor);
    expect(await port.read("t", ID)).toEqual({ status: "read", tools: [], changedAt: null });
  });

  it("a malformed id is not_found without the database", async () => {
    const { withActor, seen } = over([]);
    const port = createProfileToolsPort(withActor);
    expect(await port.read("t", "nije-uuid")).toEqual({ status: "not_found" });
    expect(await port.set("t", ID.toUpperCase(), [])).toEqual({ status: "not_found" });
    expect(await port.readAsStudent("t", "")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it.each([
    ["a repeated tool", ["code", "code"]],
    ["an unknown tool", ["latex"]],
    ["a tool in another case", ["Formula"]],
  ])("%s is invalid_input without the database", async (_name, tools) => {
    const { withActor, seen } = over([]);
    expect(await createProfileToolsPort(withActor).set("t", ID, tools)).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", { status: "unauthorized" }],
    ["ZD403", { status: "not_found" }],
    ["ZD422", { status: "invalid_input" }],
  ])("%s is an outcome", async (code, outcome) => {
    const withActor = (async () => {
      throw Object.assign(new Error("izmišljeno"), { code });
    }) as unknown as WithActor;
    const port = createProfileToolsPort(withActor);
    expect(await port.read("t", ID)).toEqual(outcome);
    expect(await port.set("t", ID, ["code"])).toEqual(outcome);
    expect(await port.readAsStudent("t", ID)).toEqual(outcome);
  });

  it("another failure is thrown", async () => {
    const withActor = (async () => {
      throw Object.assign(new Error("izmišljeno"), { code: "57014" });
    }) as unknown as WithActor;
    await expect(createProfileToolsPort(withActor).readAsStudent("t", ID)).rejects.toThrow();
  });

  it.each([
    ["no row", []],
    ["two rows", [{ tools: [] }, { tools: [] }]],
    ["tools that are not a list", [{ tools: "formula", changedAt: null }]],
    ["an unknown tool", [{ tools: ["latex"], changedAt: null }]],
    ["tools out of order", [{ tools: ["chem", "formula"], changedAt: null }]],
    ["a repeated tool", [{ tools: ["code", "code"], changedAt: null }]],
    ["an instant that is not a date", [{ tools: [], changedAt: "jučer" }]],
  ])("%s is an error", async (_name, rows) => {
    const port = createProfileToolsPort(over(rows).withActor);
    await expect(port.read("t", ID)).rejects.toThrow("Invalid profile tools response");
  });

  it("a set the database does not confirm is an error, so the write rolls back", async () => {
    const port = createProfileToolsPort(over([{ tools: [], changedAt: null }]).withActor);
    await expect(port.set("t", ID, ["code"])).rejects.toThrow("Unconfirmed profile tools");
  });
});
