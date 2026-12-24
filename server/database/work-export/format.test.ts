// ED-PAPIR-WORD-SRV: the reader of the faculty's rules of an export. The submission
// before and after the text, under the caller's token; the profile of a found row becomes the package's format; no profile, an
// unknown package or not_found is null; a row it cannot vouch for throws. Every value is invented.
import { describe, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { LEKTA_FIRST_RELEASE, type LektaPackage } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { createWorkExportFormatReader } from "./format.ts";

const PACKAGE = {
  packageVersion: "7",
  pravila: [
    {
      ruleId: "demo-profil--margins",
      label: "Margine",
      category: "format",
      vrijednost: { top: 2, right: 2, bottom: 2, left: 3 },
      status: "potvrdeno",
    },
  ],
} as unknown as LektaPackage;

type Row = Record<string, unknown>;
const NONE: Row = {
  outcome: "none",
  submissionId: null,
  source: null,
  release: null,
  profileId: null,
};
const held = (over: Row = {}): Row => ({
  outcome: "submitted",
  submissionId: "s1",
  source: "click",
  release: "aaaaaaaaaaaa",
  profileId: "demo-profil",
  ...over,
});

/** `followed`: what app.work_export_rules answers before the text and, when it differs, after it. */
function reader(
  rows: Row[],
  known: string | null = "demo-profil",
  followed: readonly [Row[], Row[]?] = [[NONE]],
) {
  let asked = 0;
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
    const answer = sql.includes("app.work_export_rules(")
      ? ((asked++ === 0 ? undefined : followed[1]) ?? followed[0])
      : rows;
    return { rows: answer, rowCount: answer.length };
  });
  const tokens: string[] = [];
  const withActor = (async (token: string, run: (tx: { query: typeof query }) => unknown) => {
    tokens.push(token);
    return run({ query });
  }) as unknown as WithActor;
  const packageOf = vi.fn((id: string | null, _release?: string) =>
    id === known ? PACKAGE : null,
  );
  const format = createWorkExportFormatReader(withRefs(withActor), packageOf);
  return {
    read: async (text: "saved" | "submitted" = "saved", revision: number | null = null) =>
      (await format("t", "doc-a", revision))(text),
    query,
    tokens,
    packageOf,
  };
}

describe("createWorkExportFormatReader", () => {
  const now = [{ outcome: "found", mode: "unit", profileId: "demo-profil" }];

  it("asks under the caller's token before and after the text and returns the format of the work's profile", async () => {
    const r = reader(now);
    const format = await r.read("saved", 7);
    expect(r.tokens).toEqual(["t", "t"]);
    expect(r.query.mock.calls.map(([sql, values]) => [/app\.\w+/u.exec(sql)?.[0], values])).toEqual(
      [
        ["app.work_export_rules", ["doc-a", 7]],
        ["app.work_export_rules", ["doc-a", 7]],
        ["app.work_export_format", ["doc-a"]],
      ],
    );
    expect(r.packageOf.mock.calls).toEqual([["demo-profil"]]);
    expect(format).toMatchObject({ profileId: "demo-profil", packageVersion: "7" });
  });

  // LEKTA-PRAVILA-PRI-PREDAJI: the submission decides, whatever the work would follow now.
  it.each([
    ["the recorded release and profile", held(), "aaaaaaaaaaaa"],
    ["the first release when none was named", held({ release: null }), LEKTA_FIRST_RELEASE],
    ["the rules found when the record began", held({ source: "found" }), "aaaaaaaaaaaa"],
  ])("reads %s of a submitted version", async (_, row, asked) => {
    const other = [{ outcome: "found", mode: "unit", profileId: "drugi" }];
    const r = reader(other, "demo-profil", [[row]]);
    expect(await r.read()).toMatchObject({ profileId: "demo-profil" });
    expect(r.packageOf.mock.calls).toEqual([["demo-profil", asked]]);
  });

  it("is null for a version submitted without rules, and never the rules of now without a record", async () => {
    expect(await reader(now, "demo-profil", [[held({ profileId: null })]]).read()).toBeNull();
    const none = held({ source: null, release: null, profileId: null });
    await expect(reader(now, "demo-profil", [[none]]).read()).rejects.toThrow("not recorded");
  });

  it.each([
    ["submitted between", [NONE], [held()]],
    ["withdrawn between", [held()], [NONE]],
    ["submitted again between", [held()], [held({ submissionId: "s2" })]],
  ])("throws when the work was %s the two reads", async (_, first, second) => {
    await expect(reader(now, "demo-profil", [first, second]).read()).rejects.toThrow("meanwhile");
  });

  it("throws for the text of a submission that no longer holds, submitted and withdrawn between", async () => {
    await expect(reader(now).read("submitted")).rejects.toThrow("meanwhile");
    expect(await reader(now, "demo-profil", [[held()]]).read("submitted")).not.toBeNull();
  });

  it.each([
    ["no row", []],
    ["two rows", [held(), held()]],
    ["an unknown outcome", [held({ outcome: "maybe" })]],
    ["no submission", [held({ submissionId: null })]],
    ["an unknown source", [held({ source: "guess" })]],
    ["a release that is not text", [held({ release: 7 })]],
    ["an empty profile", [held({ profileId: "" })]],
  ])("throws for a record with %s", async (_, rows) => {
    await expect(reader(now, "demo-profil", [rows]).read()).rejects.toThrow(
      "work export rules: row",
    );
  });

  it("leaves a missing session to the reader of the text, and hides no other failure", async () => {
    const failing = (code: string) =>
      createWorkExportFormatReader((async () => {
        throw Object.assign(new Error("db"), { code });
      }) as unknown as WithActor);
    const format = await failing("ZD401")("t", "doc-a", null);
    await expect(format("saved")).rejects.toMatchObject({ code: "ZD401" });
    await expect(failing("57P01")("t", "doc-a", null)).rejects.toMatchObject({ code: "57P01" });
  });

  it.each([
    ["free", { outcome: "found", mode: "free", profileId: null }],
    ["unit without a profile", { outcome: "found", mode: "unit", profileId: null }],
    ["not_found", { outcome: "not_found", mode: null, profileId: null }],
    ["a profile without a package", { outcome: "found", mode: "other", profileId: "nema" }],
  ])("is null for %s", async (_, row) => {
    expect(await reader([row]).read()).toBeNull();
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { outcome: "not_found", mode: null, profileId: null },
        { outcome: "not_found", mode: null, profileId: null },
      ],
    ],
    ["an unknown outcome", [{ outcome: "maybe", mode: "unit", profileId: null }]],
    ["an unknown mode", [{ outcome: "found", mode: "loud", profileId: null }]],
    ["free with a profile", [{ outcome: "found", mode: "free", profileId: "demo-profil" }]],
    ["other without a profile", [{ outcome: "found", mode: "other", profileId: null }]],
    ["a profile that is not text", [{ outcome: "found", mode: "other", profileId: 7 }]],
    ["not_found with a mode", [{ outcome: "not_found", mode: "unit", profileId: null }]],
  ])("throws for %s", async (_, rows) => {
    await expect(reader(rows).read()).rejects.toThrow(/work export format/);
  });
});
