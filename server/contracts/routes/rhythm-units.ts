import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { UnitId } from "./course-units.ts";
import { MUTATION_GUARD } from "./shared.ts";

// RITAM-ROK-SRV, part B (Ductus#2077, owner decision D-338): a faculty may switch the recording of
// the rhythm of typing off. The institution's administrator reads and sets it per faculty (unit).
// Off holds above the switches of the course and of the assignment (input-rhythm.ts, offByFaculty);
// on leaves the decision to the teacher. Database: 20261227496000.

const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** Null: the courses the university runs itself, those of no known faculty, and the mentorships there. */
const UnitOrRest = Type.Union([UnitId, Type.Null()]);

export const adminRhythmUnitsGet = defineRoute({
  id: "institution.admin-rhythm-units.get",
  method: "GET",
  path: "/api/v1/institution/admin/input-rhythm",
  inventory: "app/api/institution/admin/input-rhythm/route.ts",
  access: "institution_admin",
  summary:
    "Whether each faculty (unit) of the session's institution lets the rhythm of typing be recorded, for its administrator: the units by name (hr collation), then one row with unitId and name null for the courses the university runs itself, the courses whose faculty is not known and the mentorships of a university of several faculties; an institution that is one faculty has no such row. On until an administrator switches it off. changedAt is null while nobody changed it; changedByName is null then, and also when no name is known. Anyone who is not a confirmed administrator is 403.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the switch of every unit",
      body: closed({
        units: Type.Array(
          closed({
            unitId: UnitOrRest,
            name: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
            enabled: Type.Boolean(),
            changedByName: Type.Union([Type.String({ minLength: 1, maxLength: 511 }), Type.Null()]),
            changedAt: Type.Union([Instant, Type.Null()]),
          }),
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const RhythmUnitInput = closed({ unitId: UnitOrRest, enabled: Type.Boolean() });

export const adminRhythmUnitPut = defineRoute({
  id: "institution.admin-rhythm-unit.put",
  method: "PUT",
  path: "/api/v1/institution/admin/input-rhythm",
  inventory: "app/api/institution/admin/input-rhythm/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator switches the recording of the rhythm of typing off or on for one faculty (unit) of their institution, exactly {unitId, enabled}, at most 1 KiB; unitId null is the row without a unit of institution.admin-rhythm-units.get. Off holds from that moment above the switches of the course and of the assignment: nothing is recorded and nothing is read, for the student and the teacher alike. What was recorded before is not deleted and is read again after it is switched on. On leaves the decision to the course and the assignment. A unit of another institution, an unknown one, and null where the institution is one faculty are 422. The same state again answers the same and leaves no second record. Every change is in the audit trail with who made it. Anyone who is not a confirmed administrator is 403. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: RhythmUnitInput,
  },
  responses: [
    {
      status: 200,
      description: "the unit and its switch",
      body: RhythmUnitInput,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(503, "unavailable"),
  ],
});

export const rhythmUnitRoutes = [adminRhythmUnitsGet, adminRhythmUnitPut] as const;
