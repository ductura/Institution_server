// KR-V4-SRV: migration 20261221170000 makes every new text work start at the
// v4 revision 0 (docs/contracts/document-schema-v4.md §10). The newest
// app.open_student_work is the body of 20261221080000 with that one change,
// and the way down restores that body. The pgTAP side is
// db/main/tests/301-open-work-v4.sql.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const DIR = new URL("../../db/main/migrations/", import.meta.url);
const FILE = "20261221170000_open_work_v4.sql";
const PREVIOUS = "20261221080000_student_affiliation.sql";
const read = (file: string) => readFileSync(new URL(file, DIR), "utf8");
const halves = (file: string) => {
  const [up = "", down = ""] = read(file).split(/^-- migrate:down$/mu);
  return { up, down };
};
const OPEN =
  /CREATE OR REPLACE FUNCTION app\.open_student_work\(.*?\nGRANT EXECUTE ON FUNCTION app\.open_student_work\(uuid, boolean\) TO ductus_app;/gsu;
const bodies = (part: string) => [...part.matchAll(OPEN)].map((m) => m[0]);
const V1 = "      ELSE evidence.revision_zero_document() END;";
const V4 = "      ELSE evidence.revision_zero_document_v4() END;";

describe(`migration ${FILE}`, () => {
  const { up, down } = halves(FILE);
  const [previous = ""] = bodies(halves(PREVIOUS).up);

  it("holds the newest definition of app.open_student_work", () => {
    const defining = readdirSync(DIR)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .filter((file) => bodies(halves(file).up).length > 0);
    expect(defining.at(-1)).toBe(FILE);
    expect(bodies(up)).toHaveLength(1);
  });

  it("is the previous body with the v4 revision 0 for a new text work alone", () => {
    const [current = ""] = bodies(up);
    expect(previous.split(V1)).toHaveLength(2);
    expect(current).toBe(previous.replace(V1, V4));
    // Slides and spreadsheets start as before.
    expect(current).toContain("WHEN 'slides' THEN evidence.slides_revision_zero_document()");
    expect(current).toContain("WHEN 'spreadsheet' THEN");
  });

  it("restores the previous body on the way down", () => {
    expect(bodies(down)).toEqual([previous]);
  });

  it("grants nothing new and revokes the CREATE it takes", () => {
    expect(up).not.toMatch(/GRANT EXECUTE ON FUNCTION evidence\./u);
    expect(up.match(/GRANT EXECUTE/gu)).toHaveLength(1);
    for (const part of [up, down]) {
      expect(part).toMatch(/GRANT CREATE ON SCHEMA app TO ductus_evidence;/u);
      expect(part).toMatch(/REVOKE CREATE ON SCHEMA app FROM ductus_evidence;/u);
    }
  });
});
