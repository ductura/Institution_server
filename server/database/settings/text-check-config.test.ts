// SRV-V20-STIL-STUDENT, ARH-E5: the citation style in the text check
// configuration. The reader runs on a fake withActor; which style holds is the
// answer of app.my_submitted_citation_style (448-citation-style.sql: default, unknown
// value, submitted work). The contract package and the migrations import nothing
// from the server, so their lists of styles are read here and kept equal to the
// settings catalogue.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { settingOf } from "../../domain/index.ts";

import { readTextCheckConfig } from "./text-check-config.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";

/** A row of app.my_work_rules. */
type Row = { profileId: unknown };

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

function migrationUp(file: string): string {
  const sql = readFileSync(new URL(`../../../db/main/migrations/${file}`, import.meta.url), "utf8");
  return sql.split("-- migrate:down")[0] ?? "";
}

// ED-FAK-02 changes the two existing function bodies, not the migrations
// that created them. Read the actual SQL literals, including doubled quotes.
const extension = migrationUp("20270102320000_citation_styles_harvard_iso690.sql");
function extendList(signature: string, original: string): string {
  const targets = /FOREACH v_name IN ARRAY ARRAY\[([^\]]+)\]\s+LOOP/u.exec(extension)?.[1];
  expect(targets).toContain(`'${signature}'`);
  expect(extension).toContain("v_old := pg_catalog.pg_get_functiondef(v_name::regprocedure);");
  const replacement =
    /v_new := pg_catalog\.replace\(v_old, '((?:''|[^'])+)',\s*'((?:''|[^'])+)'\);/u.exec(extension);
  if (!replacement?.[1] || !replacement[2]) throw new Error("Missing style list replacement");
  const from = replacement[1].replaceAll("''", "'");
  const to = replacement[2].replaceAll("''", "'");
  expect(extension).toContain("EXECUTE v_new;");
  expect(original).toContain(from);
  return original.replaceAll(from, to);
}

describe("readTextCheckConfig citationStyle", () => {
  it("returns every style of the catalogue as the database answers it", async () => {
    for (const style of catalogueStyles()) expect((await read(style))?.citationStyle).toBe(style);
  });

  it("follows the database's answer for the profile and for the style", async () => {
    const config = await read("apa", [{ profileId: "agr-diplomski" }]);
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
    const styles = list
      .trim()
      .replace(/,$/u, "")
      .split(",")
      .map((item) => item.trim());
    expect(styles).toEqual(catalogueStyles().map((style) => JSON.stringify(style)));
  });

  it.each([
    [
      "20261227380600_citation_style_resolution.sql",
      "settings.institution_citation_style(uuid)",
      /v\.value #>> '\{\}' IN \(([^)]*)\)/u,
    ],
    [
      "20261227380700_citation_style_at_submission.sql",
      "settings.institution_citation_style(uuid,timestamp with time zone)",
      /c\.style IN \(([^)]*)\)/u,
    ],
  ])(
    "keeps the styles of %s equal to the catalogue after migration",
    (migration, signature, listed) => {
      const body =
        migrationUp(migration)
          .split("CREATE FUNCTION settings.institution_citation_style(")[1]
          ?.split("$$;")[0] ?? "";
      const original = listed.exec(body)?.[1] ?? "";
      const updated = extendList(signature, original);
      expect(updated).not.toBe(original);
      expect(updated.split(",").map((item) => item.trim())).toEqual(
        catalogueStyles().map((style) => `'${style}'`),
      );
    },
  );

  it.each([
    ["work_template_version", /chosen_citation_style IN \(([^)]*)\)/u],
    ["work_citation_style_choice", /\bstyle IN \(([^)]*)\)/u],
  ])("keeps the new %s constraint equal to the catalogue", (table, listed) => {
    const constraint = extension.split(`ALTER TABLE institution.${table}`)[1] ?? "";
    const list = listed.exec(constraint)?.[1] ?? "";
    expect(list.split(",").map((item) => item.trim())).toEqual(
      catalogueStyles().map((style) => `'${style}'`),
    );
  });
});
