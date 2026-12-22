// AI-RAZINE-FAKULTET-RUTE-SRV: the port of the faculty's AI levels over a fake withActor.
import { describe, expect, it } from "vitest";

import { AI_LEVELS_SQL, createAiLevels, type AiLevelInput } from "./ai-levels.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

// An invented token only.
const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";

function fake(answer: (text: string, values: readonly unknown[]) => unknown[]) {
  const calls: { token: string | null | undefined; text: string; values: readonly unknown[] }[] =
    [];
  const withActor = (async (token, fn) => {
    const tx: ActorTransaction = {
      query: async (text, values = []) => {
        calls.push({ token, text, values });
        const rows = answer(text, values) as never[];
        return { rows, rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { levels: createAiLevels(withActor), calls };
}
const thrown = (code: string) => () => {
  throw Object.assign(new Error("refused"), { code });
};

const ROW = {
  key: "jezik",
  nameHr: "Jezična pomoć",
  nameEn: "Language help",
  descriptionHr: "Izmišljeni opis.",
  descriptionEn: "A made-up description.",
  aiPolicy: "partially_allowed",
  aiPurposes: ["proofreading", "translation"],
  purposeCatalogVersion: 2,
  lektaAllowed: true,
  aiTextWithDeclaration: false,
  declarationRequired: true,
  template: false,
  retiredAt: "2026-12-20T10:15:00.123456+00:00",
};
const INPUT: AiLevelInput = {
  key: "jezik",
  nameHr: "Jezična pomoć",
  nameEn: "Language help",
  descriptionHr: "Izmišljeni opis.",
  descriptionEn: "A made-up description.",
  aiPolicy: "partially_allowed",
  aiPurposes: ["proofreading"],
  lektaAllowed: true,
  aiTextWithDeclaration: false,
  declarationRequired: true,
};

describe("createAiLevels", () => {
  it("reads the levels through the one RPC, under the session, times as toISOString", async () => {
    const { levels, calls } = fake(() => [
      { levels: [ROW, { ...ROW, key: "b", retiredAt: null, aiPurposes: null }] },
    ]);
    const result = await levels.read(TOKEN);
    expect(result).toEqual({
      status: "ok",
      levels: [
        { ...ROW, retiredAt: "2026-12-20T10:15:00.123Z" },
        { ...ROW, key: "b", retiredAt: null, aiPurposes: null },
      ],
    });
    expect(calls).toEqual([{ token: TOKEN, text: AI_LEVELS_SQL.read, values: [] }]);
  });

  it.each([
    ["no level", []],
    ["not an array", { levels: 1 }],
    ["an unknown policy", [{ ...ROW, aiPolicy: "allowed" }]],
    ["another catalogue", [{ ...ROW, purposeCatalogVersion: 1 }]],
    ["a bad time", [{ ...ROW, retiredAt: "jučer" }]],
    ["a missing flag", [{ ...ROW, template: undefined }]],
    ["an empty name", [{ ...ROW, nameHr: "" }]],
  ])("is unavailable for %s", async (_, value) => {
    const { levels } = fake(() => [{ levels: Array.isArray(value) ? value : value.levels }]);
    expect(await levels.read(TOKEN)).toEqual({ status: "unavailable" });
  });

  it("writes each change through its RPC with the values in order", async () => {
    const { levels, calls } = fake(() => [{ done: true }]);
    expect(await levels.create(TOKEN, INPUT)).toEqual({ status: "ok", done: true });
    expect(await levels.create(TOKEN, { ...INPUT, aiPurposes: null })).toEqual({
      status: "ok",
      done: true,
    });
    expect(await levels.rename(TOKEN, "jezik", INPUT)).toEqual({ status: "ok", done: true });
    expect(await levels.retire(TOKEN, "jezik")).toEqual({ status: "ok", done: true });
    expect(calls.map((c) => [c.text, c.values])).toEqual([
      [
        AI_LEVELS_SQL.create,
        [
          "jezik",
          "Jezična pomoć",
          "Language help",
          "Izmišljeni opis.",
          "A made-up description.",
          "partially_allowed",
          ["proofreading"],
          true,
          false,
          true,
        ],
      ],
      [
        AI_LEVELS_SQL.create,
        [
          "jezik",
          "Jezična pomoć",
          "Language help",
          "Izmišljeni opis.",
          "A made-up description.",
          "partially_allowed",
          null,
          true,
          false,
          true,
        ],
      ],
      [
        AI_LEVELS_SQL.rename,
        ["jezik", "Jezična pomoć", "Language help", "Izmišljeni opis.", "A made-up description."],
      ],
      [AI_LEVELS_SQL.retire, ["jezik"]],
    ]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["42501", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { levels } = fake(thrown(code));
    expect(await levels.read(TOKEN)).toEqual({ status });
    expect(await levels.retire(TOKEN, "jezik")).toEqual({ status });
  });

  it("is unavailable for a write that answers no boolean or more than one row", async () => {
    expect(await fake(() => [{ done: "da" }]).levels.retire(TOKEN, "x")).toEqual({
      status: "unavailable",
    });
    expect(await fake(() => [{ done: true }, { done: true }]).levels.retire(TOKEN, "x")).toEqual({
      status: "unavailable",
    });
  });
});
