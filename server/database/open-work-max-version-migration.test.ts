// ED-POB-63-SRV: migration 20261228210000 gives app.open_student_work the newest document version
// its caller writes. The body is the one of 20261227410000 with that choice alone, and the way down
// restores it. The pgTAP side is db/main/tests/519-open-work-max-version.sql.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const FILE = "20261228210000_open_work_max_version.sql";
const PREVIOUS = "20261227410000_anonymous_work_label.sql";
const halves = (file: string) =>
  readFileSync(new URL(`../../db/main/migrations/${file}`, import.meta.url), "utf8").split(
    /^-- migrate:down$/mu,
  );
const bodyOf = (part = "") =>
  /FUNCTION app\.open_student_work\(p_assignment_id.*?\$function\$;/su.exec(part)?.[0] ?? "";
const V4 = "      ELSE evidence.revision_zero_document_v4() END;";
const CHOICE = `      -- NULL and anything below 5 begin a v4 work, as before.
      ELSE CASE WHEN p_max_schema_version >= 5 THEN evidence.revision_zero_document_v5()
                ELSE evidence.revision_zero_document_v4() END END;`;
const START = "p_start boolean DEFAULT true)";

describe(`migration ${FILE}`, () => {
  const [up = "", down = ""] = halves(FILE);
  const previous = bodyOf(halves(PREVIOUS)[0]);

  it("is the previous body with the version of a new text work alone", () => {
    expect(previous.split(V4)).toHaveLength(2);
    expect(previous.split(START)).toHaveLength(2);
    expect(bodyOf(up)).toBe(
      previous
        .replace(START, "p_start boolean DEFAULT true, p_max_schema_version integer DEFAULT 4)")
        .replace(V4, () => CHOICE),
    );
  });

  it("restores the previous body on the way down", () => {
    expect(bodyOf(down)).toBe(previous);
  });

  it.each([
    ["up", up, "uuid, boolean, integer", "uuid, boolean"],
    ["down", down, "uuid, boolean", "uuid, boolean, integer"],
  ])("%s leaves one function, for the web role alone, and no CREATE", (_name, part, made, gone) => {
    expect(part).toContain(`DROP FUNCTION app.open_student_work(${gone});`);
    expect(part).toContain(`REVOKE ALL ON FUNCTION app.open_student_work(${made}) FROM PUBLIC;`);
    expect(part.match(/^GRANT EXECUTE.*$/gmu)).toEqual([
      `GRANT EXECUTE ON FUNCTION app.open_student_work(${made}) TO ductus_app;`,
    ]);
    expect(part).toContain("REVOKE CREATE ON SCHEMA app FROM ductus_evidence;");
  });
});
