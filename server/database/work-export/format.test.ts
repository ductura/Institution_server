// ED-PAPIR-WORD-SRV: the reader of the faculty's rules of an export. One statement under the
// caller's token; the profile of a found row becomes the package's format; no profile, an
// unknown package or not_found is null; a row it cannot vouch for throws. Every value is invented.
import { describe, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { LektaPackage } from "../../domain/index.ts";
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

function reader(rows: Record<string, unknown>[], known: string | null = "demo-profil") {
  const query = vi.fn(async (_sql: string, _values?: readonly unknown[]) => ({
    rows,
    rowCount: rows.length,
  }));
  const tokens: string[] = [];
  const withActor = (async (token: string, run: (tx: { query: typeof query }) => unknown) => {
    tokens.push(token);
    return run({ query });
  }) as unknown as WithActor;
  const packageOf = vi.fn((id: string) => (id === known ? PACKAGE : null));
  return {
    read: createWorkExportFormatReader(withRefs(withActor), packageOf),
    query,
    tokens,
    packageOf,
  };
}

describe("createWorkExportFormatReader", () => {
  it("asks once under the caller's token and returns the format of the work's profile", async () => {
    const r = reader([{ outcome: "found", mode: "unit", profileId: "demo-profil" }]);
    const format = await r.read("t", "doc-a");
    expect(r.tokens).toEqual(["t"]);
    expect(r.query).toHaveBeenCalledExactlyOnceWith(
      'SELECT outcome, mode, profile_id AS "profileId" FROM app.work_export_format($1)',
      ["doc-a"],
    );
    expect(format).toMatchObject({ profileId: "demo-profil", packageVersion: "7" });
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
