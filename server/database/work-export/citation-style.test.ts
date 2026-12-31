// FAK-4-SRV: the citation style of a work without its text: what was chosen comes first, then the
// style of the faculty, for the submission the work follows; a failed or an odd read throws and is
// never a work without a style. The profiles are Lekta's; people and works are invented.
import { expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { LEKTA_FIRST_RELEASE } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { createWorkFacultyStyleReader } from "./citation-style.ts";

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
const chose = (style: unknown): Row => ({ outcome: "found", style });
const NONE = { id: null, family: null, confirmed: false };

function reader(chosen: Row[], profile: Row = now(FPZG), followed: Row = NOTHING) {
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
    const rows = sql.includes("app.work_export_rules(")
      ? [followed]
      : sql.includes("app.work_chosen_citation_style(")
        ? chosen
        : sql.includes("app.work_export_format(")
          ? [profile]
          : undefined;
    if (rows === undefined) throw new Error(`not expected: ${sql}`);
    return { rows, rowCount: rows.length };
  });
  const withActor = (async (_token: string, run: (tx: { query: typeof query }) => unknown) =>
    run({ query })) as unknown as WithActor;
  const read = createWorkFacultyStyleReader(withRefs(withActor));
  return { read: () => read("t", "doc-a"), query };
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
  expect(await reader([{ outcome: "not_found", style: null }]).read()).toBe("not_found");
});

it.each([
  ["no row", []],
  ["two rows", [chose(null), chose(null)]],
  ["an unknown outcome", [{ outcome: "maybe", style: null }]],
  ["a refusal with a style", [{ outcome: "not_found", style: "apa" }]],
  ["a style that is not text", [chose(7)]],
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
