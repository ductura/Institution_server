// ED-PAPIR-WORD-SRV: the reader of the faculty's rules of an export. One statement under the
// caller's token; the profile of a found row becomes the package's format; no profile, an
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

function reader(
  rows: Record<string, unknown>[],
  known: string | null = "demo-profil",
  submitted: Record<string, unknown>[] = [],
) {
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
    const answer = sql.includes("app.work_submitted_rules(") ? submitted : rows;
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
  return {
    read: createWorkExportFormatReader(withRefs(withActor), packageOf),
    query,
    tokens,
    packageOf,
  };
}

describe("createWorkExportFormatReader", () => {
  it("asks under the caller's token and returns the format of the work's profile", async () => {
    const r = reader([{ outcome: "found", mode: "unit", profileId: "demo-profil" }]);
    const format = await r.read("t", "doc-a");
    expect(r.tokens).toEqual(["t"]);
    expect(r.query.mock.calls).toEqual([
      [
        'SELECT outcome, mode, profile_id AS "profileId" FROM app.work_export_format($1)',
        ["doc-a"],
      ],
      [
        'SELECT lekta_release AS "release", profile_id AS "profileId" FROM app.work_submitted_rules($1)',
        ["doc-a"],
      ],
    ]);
    expect(r.packageOf.mock.calls).toEqual([["demo-profil"]]);
    expect(format).toMatchObject({ profileId: "demo-profil", packageVersion: "7" });
  });

  // LEKTA-PRAVILA-PRI-PREDAJI: the submission decides, whatever the work would follow now.
  it.each([
    ["the recorded release and profile", "aaaaaaaaaaaa", "demo-profil", "aaaaaaaaaaaa"],
    ["the first release when none was named", null, "demo-profil", LEKTA_FIRST_RELEASE],
  ])("reads %s of a submitted work", async (_, release, profileId, asked) => {
    const now = { outcome: "found", mode: "unit", profileId: "drugi" };
    const r = reader([now], "demo-profil", [{ release, profileId }]);
    expect(await r.read("t", "doc-a")).toMatchObject({ profileId: "demo-profil" });
    expect(r.packageOf.mock.calls).toEqual([["demo-profil", asked]]);
  });

  it("throws for the text of a submission that no longer holds", async () => {
    const now = [{ outcome: "found", mode: "unit", profileId: "demo-profil" }];
    await expect(reader(now).read("t", "a", true)).rejects.toThrow("withdrawn");
    const held = [{ release: null, profileId: "demo-profil" }];
    expect(await reader(now, "demo-profil", held).read("t", "a", true)).not.toBeNull();
  });

  it("is null for a work submitted without rules, and throws for a malformed record", async () => {
    const now = [{ outcome: "found", mode: "unit", profileId: "demo-profil" }];
    const release = "aaaaaaaaaaaa";
    const read = (rows: Record<string, unknown>[]) =>
      reader(now, "demo-profil", rows).read("t", "a");
    expect(await read([{ release, profileId: null }])).toBeNull();
    const row = { release, profileId: "demo-profil" };
    for (const rows of [[row, row], [{ ...row, release: 7 }], [{ ...row, profileId: "" }], [{}]])
      await expect(read(rows)).rejects.toThrow("submitted rules: row");
  });

  it.each([
    ["free", { outcome: "found", mode: "free", profileId: null }],
    ["unit without a profile", { outcome: "found", mode: "unit", profileId: null }],
    ["not_found", { outcome: "not_found", mode: null, profileId: null }],
    ["a profile without a package", { outcome: "found", mode: "other", profileId: "nema" }],
  ])("is null for %s", async (_, row) => {
    expect(await reader([row]).read("t", "doc-a")).toBeNull();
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
    await expect(reader(rows).read("t", "doc-a")).rejects.toThrow(/work export format/);
  });
});
