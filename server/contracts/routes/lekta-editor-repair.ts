// LM-POPRAVI-SRV (Daniel 19. 12. 2026.): the per-faculty setting "Lekta's repair in the editor".
// Three routes: the application administrator reads every faculty with its setting and turns it
// on or off for one faculty (after the faculty has confirmed it); any signed-in account reads the
// setting of its own faculty, so the editor knows whether to offer the repair and the
// institution administrator sees it. Off by default; the institution administrator never
// changes it. Nothing counts or bills a repair (migration 20261225550000_lekta_editor_repair.sql).
import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

/** The most faculties the list holds; the database holds the same bound. */
export const LEKTA_EDITOR_REPAIR_LIST_MAX = 1000;

/** A faculty as the application names it: its slug (identity.institution.slug). */
export const FacultySlug = Type.String({ pattern: "^[a-z0-9-]{2,32}$" });

const ChangedAt = Type.Union([Type.String({ format: "date-time" }), Type.Null()]);

export const LektaEditorRepairFaculty = closed({
  slug: FacultySlug,
  displayName: Type.String({ minLength: 1, maxLength: 200 }),
  enabled: Type.Boolean(),
  /** When the setting was last changed; null for a faculty never switched (off). */
  changedAt: ChangedAt,
});
export type LektaEditorRepairFaculty = Static<typeof LektaEditorRepairFaculty>;

export const LektaEditorRepairList = closed({
  faculties: Type.Array(LektaEditorRepairFaculty, { maxItems: LEKTA_EDITOR_REPAIR_LIST_MAX }),
});
export type LektaEditorRepairList = Static<typeof LektaEditorRepairList>;

export const LektaEditorRepairInput = closed({ enabled: Type.Boolean() });
export type LektaEditorRepairInput = Static<typeof LektaEditorRepairInput>;

export const LektaEditorRepairState = closed({ enabled: Type.Boolean(), changedAt: ChangedAt });
export type LektaEditorRepairState = Static<typeof LektaEditorRepairState>;

export const appAdminLektaEditorRepairGet = defineRoute({
  id: "app-admin.lekta-editor-repair.get",
  method: "GET",
  path: "/api/v1/app-admin/lekta-editor-repair",
  inventory: "app/api/app-admin/lekta-editor-repair/route.ts",
  access: "signed_in",
  summary: `Lekta's repair in the editor, per faculty, for the application administrator: {faculties}, every faculty that is set up with its slug, displayName, enabled and changedAt (null for a faculty never switched, which is off); by name, at most ${LEKTA_EDITOR_REPAIR_LIST_MAX}. Only an account that the owner of the platform named application administrator (app-admin.me.get) gets 200; every other account is 403. A request from another site is 403. Without a live session 401.`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "every faculty with its setting",
      body: LektaEditorRepairList,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const appAdminLektaEditorRepairPut = defineRoute({
  id: "app-admin.lekta-editor-repair.put",
  method: "PUT",
  path: "/api/v1/app-admin/lekta-editor-repair/{slug}",
  inventory: "app/api/app-admin/lekta-editor-repair/[slug]/route.ts",
  access: "signed_in",
  summary:
    "Turns Lekta's repair in the editor on or off for one faculty, named by its slug: exactly {enabled}. Only the application administrator (app-admin.me.get) may; every other account, the institution administrator of that faculty included, is 403. The same value again changes nothing, not even the time of the last change. A slug of no faculty that is set up is 422. Answers 204. Nothing counts or bills a repair.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 256,
    params: closed({ slug: FacultySlug }),
    body: LektaEditorRepairInput,
  },
  responses: [{ status: 204, description: "the faculty's setting holds the value" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const lektaEditorRepairGet = defineRoute({
  id: "lekta.editor-repair.get",
  method: "GET",
  path: "/api/v1/lekta/editor-repair",
  inventory: "app/api/lekta/editor-repair/route.ts",
  access: "signed_in",
  summary:
    "Whether Lekta's repair in the editor is on for the caller's own faculty: {enabled, changedAt}; changedAt is null while the faculty was never switched, which is off. Any signed-in account reads it, for its own faculty only; only the application administrator changes it (app-admin.lekta-editor-repair.put). A request from another site is 403. Without a live session 401.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the setting of the caller's faculty",
      body: LektaEditorRepairState,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const lektaEditorRepairRoutes = [
  appAdminLektaEditorRepairGet,
  appAdminLektaEditorRepairPut,
  lektaEditorRepairGet,
] as const;
