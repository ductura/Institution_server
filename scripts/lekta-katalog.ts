#!/usr/bin/env node
// SRV-LEKTA-OSVJEZI: rewrites the three lists that name every file in
// server/domain/lekta/paketi/*.json (the imports and the data object of
// server/domain/lekta/catalog.ts, and the JSON_IMPORTS entry in
// scripts/lint-rules/import-boundary.ts) from the directory. scripts/lekta-izdanje.ts
// does this for a new release. It also writes server/domain/lekta/citation-specs.json, the list of
// the files in paketi/citati/ that citation-style.ts reads (FAK-4-SRV). By hand, run
// `pnpm exec prettier --write` on the first two files after it.
//   node scripts/lekta-katalog.ts
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "server/domain/lekta/paketi");
const CATALOG = join(ROOT, "server/domain/lekta/catalog.ts");
const BOUNDARY = join(ROOT, "scripts/lint-rules/import-boundary.ts");

const camel = (id: string) => id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function rewriteCatalog(source: string, ids: string[]): string {
  const imports = ids
    .map((id) => `import ${camel(id)} from "./paketi/${id}.json" with { type: "json" };`)
    .join("\n");
  const data = ids.map((id) => `  "${id}": ${camel(id)},`).join("\n");
  const firstImport = source.search(/^import \w+ from "\.\/paketi\//m);
  const lastImportEnd = source.indexOf("\n", source.lastIndexOf('from "./paketi/'));
  if (firstImport < 0) throw new Error("catalog.ts imports not found");
  const withImports = source.slice(0, firstImport) + imports + source.slice(lastImportEnd);
  return withImports.replace(
    /(LEKTA_PACKAGE_DATA: Readonly<Record<string, unknown>> = Object\.freeze\(\{\n)[\s\S]*?(\n\}\);)/,
    `$1${data}$2`,
  );
}

export function rewriteBoundary(source: string, ids: string[]): string {
  const list = ids.map((id) => `    "./paketi/${id}.json",`).join("\n");
  return source.replace(
    /("server\/domain\/lekta\/catalog\.ts": Object\.freeze\(\[\n)[\s\S]*?(\n  \]\),)/,
    `$1${list}$2`,
  );
}

/** Of each file in paketi/citati/ what the choice of a style reads: whose it is and how it cites. */
export function citationSpecsOf(dir: string): Record<string, string | null>[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const { id, fakultet, stil, ishod, uTekstu } = JSON.parse(
        readFileSync(join(dir, f), "utf8"),
      ) as {
        id: string;
        fakultet: string;
        stil: string;
        ishod: string;
        uTekstu?: { nacin: string };
      };
      return { id, faculty: fakultet, style: stil, outcome: ishod, inText: uTekstu?.nacin ?? null };
    });
}

export const CITATION_SPECS = join(ROOT, "server/domain/lekta/citation-specs.json");
export const CITATION_SPECS_DIR = join(DIR, "citati");
export const citationSpecsFile = () =>
  `${JSON.stringify(citationSpecsOf(CITATION_SPECS_DIR), null, 2)}\n`;

if (process.argv[1] && join(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ids = readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
    .sort();
  writeFileSync(CATALOG, rewriteCatalog(readFileSync(CATALOG, "utf8"), ids));
  writeFileSync(BOUNDARY, rewriteBoundary(readFileSync(BOUNDARY, "utf8"), ids));
  writeFileSync(CITATION_SPECS, citationSpecsFile());
  console.log(`catalogue: ${ids.length} packages`);
}
