// F4S-V4-STUDENT: migration 20261221080000 conditions opening a work on the
// student affiliation of the last login, as it conditions enrolment. The
// newest app.open_student_work is the one of this migration: the body of
// 20261220590000 with one check after the session, which reads not_found
// before any row is locked or written. The pgTAP side is
// db/main/tests/297-student-affiliation.sql, section 6.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const DIR = new URL("../../db/main/migrations/", import.meta.url);
const FILE = "20261221080000_student_affiliation.sql";
const PREVIOUS = "20261220590000_open_work_slides.sql";
const read = (file: string) => readFileSync(new URL(file, DIR), "utf8");
const halves = (file: string) => {
  const [up = "", down = ""] = read(file).split(/^-- migrate:down$/mu);
  return { up, down };
};
const OPEN =
  /CREATE OR REPLACE FUNCTION app\.open_student_work\(.*?\nGRANT EXECUTE ON FUNCTION app\.open_student_work\(uuid, boolean\) TO ductus_app;/gsu;
const bodies = (part: string) => [...part.matchAll(OPEN)].map((m) => m[0]);
const CHECK = `  -- F4S-V4-STUDENT: a work is opened, or started, only by a person whose last
  -- login released the student affiliation. Anyone else reads not_found, as
  -- for an assignment that is not theirs, before any row is locked or written.
  IF NOT app.actor_student_affiliated() THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
`;

describe(`migration ${FILE}`, () => {
  const { up, down } = halves(FILE);
  const [previous = ""] = bodies(halves(PREVIOUS).up);

  it("holds the newest definition of app.open_student_work", () => {
    const defining = readdirSync(DIR)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .filter((file) => bodies(halves(file).up).length > 0);
    // KR-V4-SRV (20261221230000) redefines it later, keeping this check: every
    // newer body still holds it (server/database/open-work-v4-migration.test.ts).
    const index = defining.indexOf(FILE);
    expect(index).toBeGreaterThanOrEqual(0);
    for (const later of defining.slice(index + 1)) {
      expect(later).toBe("20261221230000_open_work_v4.sql");
      expect(bodies(halves(later).up).join("")).toContain(CHECK);
    }
    expect(bodies(up)).toHaveLength(1);
  });

  it("is the previous body with the affiliation check alone, before the assignment is locked", () => {
    const [current = ""] = bodies(up);
    expect(previous).not.toContain("actor_student_affiliated");
    expect(current.replace(CHECK, "")).toBe(previous);
    expect(current.indexOf(CHECK)).toBeGreaterThan(current.indexOf("FROM app.current_actor();"));
    expect(current.indexOf(CHECK)).toBeLessThan(current.indexOf("app.lock_student_assignment"));
  });

  it("restores the previous body on the way down", () => {
    expect(bodies(down)).toEqual([previous]);
    expect(down).toMatch(/DROP FUNCTION app\.actor_student_affiliated\(\);/u);
  });

  it("grants the helper to ductus_evidence alone and revokes every CREATE it grants", () => {
    expect(
      [
        ...up.matchAll(/GRANT EXECUTE ON FUNCTION app\.actor_student_affiliated\(\) TO (\w+);/gu),
      ].map((m) => m[1]),
    ).toEqual(["ductus_evidence"]);
    expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.actor_student_affiliated\(\) FROM PUBLIC;/u);
    expect(up).toMatch(/LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''/u);
    for (const part of [up, down]) {
      expect(part).toMatch(/REVOKE CREATE ON SCHEMA app FROM ductus_evidence;/u);
      expect(part).toMatch(
        /REVOKE CREATE ON SCHEMA identity, institution, app FROM ductus_identity;/u,
      );
    }
  });
});
