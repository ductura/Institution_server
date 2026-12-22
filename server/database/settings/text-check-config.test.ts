// SRV-V20-STIL-STUDENT, ARH-E5: the citation style in the text check
// configuration. The reader runs on a fake withActor; which style holds is the
// answer of app.my_submitted_citation_style (448-citation-style.sql: default, unknown
// value, submitted work). The contract package and the migration import nothing
// from the server, so their lists of styles are read here and kept equal to the
// settings catalogue.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { settingOf } from "../../domain/index.ts";

import { readTextCheckConfig } from "./text-check-config.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";

type Row = { key: string | null; value: unknown };

function withSettings(rows: Row[], style: unknown, inWorkspace = true) {
  return (async (_token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string) {
        if (sql.includes("student_workspace")) return { rows: inWorkspace ? [{}] : [] };
        if (sql.includes("app.my_submitted_citation_style")) return { rows: [{ style }] };
        return { rows };
      },
    })) as never;
}

const read = (style: unknown, rows: Row[] = []) =>
  readTextCheckConfig(withSettings(rows, style), "izmisljeni-token", ASSIGNMENT);

function catalogueStyles(): string[] {
  const definition = settingOf("citation.style");
  if (definition?.kind !== "enum") throw new Error("citation.style is not an enum");
  return [...definition.values];
}

describe("readTextCheckConfig citationStyle", () => {
  it("returns every style of the catalogue as the database answers it", async () => {
    for (const style of catalogueStyles()) expect((await read(style))?.citationStyle).toBe(style);
  });

  it("follows the database's answer, not the stored setting of the institution", async () => {
    const config = await read("apa", [
      { key: "lekta.profile", value: "agr-diplomski" },
      { key: "citation.style", value: "ieee" },
    ]);
    expect(config).toMatchObject({ lektaProfileId: "agr-diplomski", citationStyle: "apa" });
  });

  it("throws when the database gives no style, never a guess", async () => {
    await expect(read(null)).rejects.toThrow("app.my_submitted_citation_style gave no style");
    await expect(read(7)).rejects.toThrow("app.my_submitted_citation_style gave no style");
  });

  it("is null for an assignment outside the workspace, whatever the institution holds", async () => {
    const config = await readTextCheckConfig(
      withSettings([], "apa", false),
      "izmisljeni-token",
      ASSIGNMENT,
    );
    expect(config).toBeNull();
  });

  it("keeps the styles of the contract equal to the settings catalogue", () => {
    const source = readFileSync(
      new URL("../../contracts/routes/text-check-config.ts", import.meta.url),
      "utf8",
    );
    const list = /const CITATION_STYLES = \[([^\]]*)\] as const/u.exec(source)?.[1] ?? "";
    const styles = [...list.matchAll(/"([a-z]+)"/gu)].map((match) => match[1]);
    expect(styles).toEqual(catalogueStyles());
  });

  it.each([
    ["20261227380600_citation_style_resolution.sql", /v\.value #>> '\{\}' IN \(([^)]*)\)/u],
    ["20261227380700_citation_style_at_submission.sql", /c\.style IN \(([^)]*)\)/u],
  ])("keeps the styles of %s equal to the settings catalogue", (migration, listed) => {
    const source = readFileSync(
      new URL(`../../../db/main/migrations/${migration}`, import.meta.url),
      "utf8",
    );
    const list = listed.exec(source)?.[1] ?? "";
    const styles = [...list.matchAll(/'([a-z]+)'/gu)].map((match) => match[1]);
    expect(styles).toEqual(catalogueStyles());
  });
});
