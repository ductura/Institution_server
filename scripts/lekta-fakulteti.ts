#!/usr/bin/env node
// FAK-3-SRV: writes server/domain/faculty-profiles/rows.ts from Lekta's list of profiles
// (packages/lekta/data/profiles/verified-profiles-index.json in ductura/Institution_front_web_chrome):
//   node scripts/lekta-fakulteti.ts <verified-profiles-index.json> <date the list was copied>
// Then run the test of the folder: it names every reviewed profile whose programmes, kinds, status or
// source documents changed. Read its source again before writing its new pin into reviewed.ts.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

type Profile = {
  id: string;
  unitId: string;
  workTypes: string[];
  status: string;
  programs: string[];
};

const [file, date] = process.argv.slice(2);
if (file === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? ""))
  throw new Error("usage: node scripts/lekta-fakulteti.ts <index.json> <yyyy-mm-dd>");

// Faculties outside Croatia stand under a country code (at-…) and are not served (lekta-izdanje.ts).
const ABROAD = /^[a-z]{2}-/;

const rows = (JSON.parse(readFileSync(file, "utf8")) as Profile[])
  .filter((p) => !ABROAD.test(p.unitId))
  .map((p) => {
    const programs = createHash("sha256").update(JSON.stringify(p.programs)).digest("hex");
    const kinds = p.workTypes.length === 0 ? "-" : p.workTypes.join(",");
    return [p.id, p.unitId, kinds, p.status, programs.slice(0, 8)].join(" ");
  })
  .sort();
writeFileSync(
  new URL("../server/domain/faculty-profiles/rows.ts", import.meta.url),
  `// Written by scripts/lekta-fakulteti.ts from Lekta's list of profiles, copied on ${date ?? ""}.
// One row: profile, faculty (unit), kinds of work ("-" for none), status in Lekta and the first 8
// digits of the SHA-256 of its programmes. Faculties outside Croatia are left
// out. Profiles without a rule package here are listed too: without them the only package of a
// faculty would look like its only guidelines.
export const PROFILE_ROWS: readonly string[] = \`${rows.join("\n")}\`.split("\\n");
`,
);
