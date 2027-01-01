// FAK-4-SRV: the citation style of a work without its text: what was chosen comes first, then the
// style of the faculty, for the submission the work follows; a failed or an odd read throws and is
// never a work without a style. The profiles are Lekta's; people and works are invented.
import { expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { LEKTA_FIRST_RELEASE } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { createWorkCitationStyleWriter, createWorkFacultyStyleReader } from "./citation-style.ts";

type Row = Record<string, unknown>;
const NOTHING: Row = {
  outcome: "none",
  submissionId: null,
  source: null,
  release: null,
  profileId: null,
};
const submitted = (over: Row = {}): Row => ({
  outcome: "submitted",
  submissionId: "s1",
  source: "click",
  release: LEKTA_FIRST_RELEASE,
  profileId: "ffzg-psihologija-diplomski",
  ...over,
});
const FPZG = "fpzg-nacionalna-sigurnost-diplomski";
const now = (profileId: string | null): Row => ({ outcome: "found", mode: "unit", profileId });
const chose = (style: unknown, own: unknown = null): Row => ({ outcome: "found", style, own });
const NONE = { id: null, family: null, confirmed: false };

const ADU = "adu-dramaturgija-diplomski";

function reader(
  chosen: Row[],
  profile: Row = now(FPZG),
  followed: Row = NOTHING,
  stored: Row[] = [{ outcome: "saved" }],
) {
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
    const rows = sql.includes("app.work_export_rules(")
      ? [followed]
      : sql.includes("app.work_chosen_citation_style(")
        ? chosen
        : sql.includes("app.work_export_format(")
          ? [profile]
          : sql.includes("app.set_work_citation_style(")
            ? stored
            : undefined;
    if (rows === undefined) throw new Error(`not expected: ${sql}`);
    return { rows, rowCount: rows.length };
  });
  let rolledBack = false;
  const withActor = (async (_token: string, run: (tx: { query: typeof query }) => unknown) => {
    try {
      return await run({ query });
    } catch (error) {
      rolledBack = true;
      throw error;
    }
  }) as unknown as WithActor;
  const read = createWorkFacultyStyleReader(withRefs(withActor));
  const write = createWorkCitationStyleWriter(withRefs(withActor));
  return {
    read: () => read("t", "doc-a"),
    write: (style: Parameters<typeof write>[2]) => write("t", "doc-a", style),
    query,
    rolledBack: () => rolledBack,
  };
}

it("takes the style of the faculty of now when nobody chose one", async () => {
  const { read, query } = reader([chose(null)]);
  expect(await read()).toEqual({ id: "hr:fpzg", family: "fpzg", confirmed: true });
  expect(query.mock.calls.map(([sql, values]) => [/app\.\w+/u.exec(sql)?.[0], values])).toEqual([
    ["app.work_export_rules", ["doc-a", null]],
    ["app.work_chosen_citation_style", ["doc-a", null]],
    ["app.work_export_format", ["doc-a"]],
  ]);
});

it("puts the chosen style before the one of the faculty", async () => {
  expect(await reader([chose("ieee")]).read()).toEqual({
    id: null,
    family: "ieee",
    confirmed: true,
  });
  expect(await reader([chose("novi-stil")]).read()).toEqual(NONE);
});

it("names none, and never FPZG, without a profile and for a faculty without a style", async () => {
  expect(await reader([chose(null)], now(null)).read()).toEqual(NONE);
  expect(await reader([chose(null)], now("adu-dramaturgija-diplomski")).read()).toEqual(NONE);
});

it("keeps the faculty of the submission, whatever the work would follow now", async () => {
  const { read, query } = reader([chose(null)], now(FPZG), submitted());
  expect(await read()).toEqual({ id: "hr:ffzg-apa7", family: "apa", confirmed: true });
  expect(query.mock.calls[1]?.[1]).toEqual(["doc-a", "s1"]);
});

it("does not give a submission without a record of its rules the style of now", async () => {
  const bare = submitted({ source: null, release: null, profileId: null });
  expect(await reader([chose(null)], now(FPZG), bare).read()).toEqual(NONE);
  expect(await reader([chose("apa")], now(FPZG), bare).read()).toMatchObject({ family: "apa" });
});

it("answers one not_found for a refusal", async () => {
  expect(await reader([{ outcome: "not_found", style: null, own: null }]).read()).toBe("not_found");
});

it.each([
  ["no row", []],
  ["two rows", [chose(null), chose(null)]],
  ["an unknown outcome", [{ outcome: "maybe", style: null, own: null }]],
  ["a refusal with a style", [{ outcome: "not_found", style: "apa", own: null }]],
  ["a refusal with a choice", [{ outcome: "not_found", style: null, own: "apa" }]],
  ["a style that is not text", [chose(7)]],
  ["a choice that is not text", [chose(null, 7)]],
  ["a row without the choice", [{ outcome: "found", style: null }]],
])("throws for %s", async (_, rows) => {
  await expect(reader(rows).read()).rejects.toThrow("work chosen style");
});

it("tells a missing session from every other failure", async () => {
  const failing = (code: string) =>
    createWorkFacultyStyleReader((async () => {
      throw Object.assign(new Error("db"), { code });
    }) as unknown as WithActor)("t", "doc-a");
  expect(await failing("ZD401")).toBe("unauthenticated");
  await expect(failing("57P01")).rejects.toMatchObject({ code: "57P01" });
});

const OF_STUDENT = { id: null, family: "chicago", confirmed: false };

it("takes the student's choice where the faculty has no style, and only there", async () => {
  expect(await reader([chose(null, "chicago")], now(ADU)).read()).toEqual(OF_STUDENT);
  expect(await reader([chose(null, "chicago")]).read()).toMatchObject({ id: "hr:fpzg" });
  expect(await reader([chose("apa", "chicago")], now(ADU)).read()).toMatchObject({ family: "apa" });
  expect(await reader([chose(null, "novi-stil")], now(ADU)).read()).toEqual(NONE);
});

it("stores the choice before anything is read, and answers the style the work has then", async () => {
  const { write, query, rolledBack } = reader([chose(null, "chicago")], now(ADU));
  expect(await write("chicago")).toEqual(OF_STUDENT);
  expect(query.mock.calls[0]?.[0]).toContain("app.set_work_citation_style(");
  expect(query.mock.calls[0]?.[1]).toEqual(["doc-a", "chicago"]);
  expect(rolledBack()).toBe(false);
  const back = reader([chose(null)], now(ADU));
  expect(await back.write(null)).toEqual(NONE);
  expect(back.query.mock.calls[0]?.[1]).toEqual(["doc-a", null]);
});

it("rolls a choice against a confirmed style of the faculty back", async () => {
  const { write, rolledBack } = reader([chose(null, "chicago")], now(FPZG));
  expect(await write("chicago")).toBe("conflict");
  expect(rolledBack()).toBe(true);
});

it.each(["not_found", "conflict"] as const)("hands on %s and asks nothing more", async (said) => {
  const { write, query } = reader([chose(null)], now(ADU), NOTHING, [{ outcome: said }]);
  expect(await write("apa")).toBe(said);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([
  ["no row", [], [chose(null)]],
  ["two rows", [{ outcome: "saved" }, { outcome: "saved" }], [chose(null)]],
  ["an unknown outcome", [{ outcome: "maybe" }], [chose(null)]],
  [
    "a refusal after the choice",
    [{ outcome: "saved" }],
    [{ outcome: "not_found", style: null, own: null }],
  ],
])("a choice throws for %s", async (_, stored, chosen) => {
  const { write, rolledBack } = reader(chosen, now(ADU), NOTHING, stored);
  await expect(write("apa")).rejects.toThrow("work citation style");
  expect(rolledBack()).toBe(true);
});

it("a choice tells a missing session from every other failure", async () => {
  const failing = (code: string) =>
    createWorkCitationStyleWriter((async () => {
      throw Object.assign(new Error("db"), { code });
    }) as unknown as WithActor)("t", "doc-a", "apa");
  expect(await failing("ZD401")).toBe("unauthenticated");
  await expect(failing("ZD422")).rejects.toMatchObject({ code: "ZD422" });
});
