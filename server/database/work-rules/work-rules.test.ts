// SRV-PRAVILA-FAKULTETA: the port of the student's choice of rules, over a fake transaction. The
// profile ids are real ids of the catalogue only because only those pass it; nothing here is a
// person or a work.
import { describe, expect, it, vi } from "vitest";

import type { WithActor } from "../index.ts";

import { choiceOf, createWorkRules, isWorkRulesInput } from "./work-rules.ts";

const TOKEN = "T".repeat(43);
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const failure = (code: string) => Object.assign(new Error(code), { code });

/** A row of app.my_work_rules: the rules of the faculty that runs the course. */
const IN_FORCE = {
  profileId: "efzg-zavrsni",
  source: "faculty",
  reason: null,
  confirmed: true,
  offered: ["efzg-zavrsni"],
};

function fake(answer: object[] | Error) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
    if (answer instanceof Error) throw answer;
    if (sql.includes("app.my_work_rules"))
      return { rows: [{ ...IN_FORCE, mayChoose: true }], rowCount: 1 };
    if (sql.includes("app.my_submitted_rules_origin")) return { rows: [], rowCount: 0 };
    return { rows: answer, rowCount: answer.length };
  });
  const withActor = vi.fn((token: string, run: Parameters<WithActor>[1]) => {
    expect(token).toBe(TOKEN);
    return run({ query } as never);
  }) as unknown as WithActor;
  return { query, rules: createWorkRules(withActor) };
}

describe("isWorkRulesInput", () => {
  it.each([
    [{ mode: "unit" }, true],
    [{ mode: "unit", profileId: null }, true],
    [{ mode: "free" }, true],
    [{ mode: "other", profileId: "efzg-zavrsni" }, true],
    [{ mode: "other" }, false],
    [{ mode: "other", profileId: null }, false],
    [{ mode: "other", profileId: "izmisljeni-fakultet-zavrsni" }, false],
    [{ mode: "unit", profileId: "efzg-zavrsni" }, false],
    [{ mode: "free", profileId: "efzg-zavrsni" }, false],
  ] as const)("%j is %s", (input, valid) => {
    expect(isWorkRulesInput(input)).toBe(valid);
  });
});

describe("choiceOf", () => {
  it("takes one row of a known mode with exactly the profile it carries", () => {
    expect(choiceOf([{ mode: "unit", profileId: null }])).toEqual({
      mode: "unit",
      profileId: null,
    });
    expect(choiceOf([{ mode: "other", profileId: "efzg-zavrsni" }])).toEqual({
      mode: "other",
      profileId: "efzg-zavrsni",
    });
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { mode: "unit", profileId: null },
        { mode: "free", profileId: null },
      ],
    ],
    ["an unknown mode", [{ mode: "locked", profileId: null }]],
    ["other without a profile", [{ mode: "other", profileId: null }]],
    ["free with a profile", [{ mode: "free", profileId: "efzg-zavrsni" }]],
  ])("throws for %s", (_name, rows) => {
    expect(() => choiceOf(rows)).toThrow("workRules: malformed row");
  });
});

describe("createWorkRules", () => {
  it("reads the choice of the work named by the path", async () => {
    const { query, rules } = fake([{ mode: "unit", profileId: null }]);
    expect(await rules.read(TOKEN, ID)).toEqual({
      status: "read",
      choice: { mode: "unit", profileId: null },
      inForce: IN_FORCE,
      mayChoose: true,
      submitted: null,
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("work_rules_choice_of"), [ID]);
  });

  it("saves through the RPC with the profile only for other", async () => {
    const { query, rules } = fake([{ mode: "free", profileId: null }]);
    expect(await rules.save(TOKEN, ID, { mode: "free" })).toEqual({
      status: "saved",
      choice: { mode: "free", profileId: null },
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("save_work_rules_choice"), [
      ID,
      "free",
      null,
    ]);
  });

  it("refuses a profile outside the catalogue before any SQL", async () => {
    const { query, rules } = fake([]);
    expect(
      await rules.save(TOKEN, ID, { mode: "other", profileId: "izmisljeni-fakultet-zavrsni" }),
    ).toEqual({ status: "invalid_input" });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
  ])("maps %s to %s on read and save", async (code, status) => {
    const { rules } = fake(failure(code));
    expect(await rules.read(TOKEN, ID)).toEqual({ status });
    expect(await rules.save(TOKEN, ID, { mode: "unit" })).toEqual({ status });
  });

  it("maps ZD422 of a save to invalid_input and throws anything else", async () => {
    expect(await fake(failure("ZD422")).rules.save(TOKEN, ID, { mode: "unit" })).toEqual({
      status: "invalid_input",
    });
    await expect(fake(failure("XX000")).rules.read(TOKEN, ID)).rejects.toThrow("XX000");
    await expect(fake(failure("ZD422")).rules.read(TOKEN, ID)).rejects.toThrow("ZD422");
  });

  it("throws, and so undoes the write, for a saved row of another shape", async () => {
    const { rules } = fake([{ mode: "other", profileId: null }]);
    await expect(rules.save(TOKEN, ID, { mode: "unit" })).rejects.toThrow("malformed row");
  });
});
