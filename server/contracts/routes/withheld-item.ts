import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// R-152: what is not shown in a procedure is itself on record. While a legal
// hold stands, an administrator of the institution records that an item is
// withheld: its kind, its date and the basis (app.record_withheld_item,
// app.withheld_items; migration 20261231200000). The item, its text and any
// description have no field here, so nothing of a work can be sent or read.

/** Lowercase UUID, as PostgreSQL writes uuid. */
const Id = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Any-case UUID of the path; the handler lower-cases it. */
const HoldIdParam = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const ItemType = Type.Union([
  Type.Literal("private_note"),
  Type.Literal("adjustment_reason"),
  Type.Literal("other_student_material"),
  Type.Literal("other"),
]);
/** The basis the institution states; Ductura does not judge whether it applies. */
const Basis = Type.Union([
  Type.Literal("student_privacy"),
  Type.Literal("other_person_rights"),
  Type.Literal("professional_secrecy"),
  Type.Literal("legal_provision"),
  Type.Literal("institution_rule"),
]);
const ItemDate = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}$",
  description: "The calendar date of the withheld item, from 2000-01-01 to today in Zagreb.",
});

export const withheldItemsGet = defineRoute({
  id: "institution.withheld-items.get",
  method: "GET",
  path: "/api/v1/institution/legal-holds/{holdId}/withheld-items",
  inventory: "app/api/institution/legal-holds/[holdId]/withheld-items/route.ts",
  access: "institution_admin",
  summary:
    "The withheld items of one legal hold of the caller's institution, standing or released, oldest first, for a confirmed administrator: kind, date and basis, never the item. A caller who is not an administrator is 403; a missing hold, one of another institution or an id that is not a UUID is 404.",
  request: { params: closed({ holdId: HoldIdParam }) },
  responses: [
    {
      status: 200,
      description: "the withheld items, possibly none",
      body: closed({
        items: Type.Array(
          closed({
            itemId: Id,
            itemType: ItemType,
            basis: Basis,
            itemDate: ItemDate,
            recordedBy: Id,
            recordedAt: Instant,
          }),
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const withheldItemsPost = defineRoute({
  id: "institution.withheld-items.post",
  method: "POST",
  path: "/api/v1/institution/legal-holds/{holdId}/withheld-items",
  inventory: "app/api/institution/legal-holds/[holdId]/withheld-items/route.ts",
  access: "institution_admin",
  summary:
    "An administrator records an item withheld in the procedure of a standing legal hold: exactly {itemType, basis, itemDate}, at most 1 KiB, sent as application/json; any other field, so any text of a work, is 422. The record is never changed or removed. A caller who is not an administrator is 403; a missing hold, one of another institution or an id that is not a UUID is 404; a released hold is 409.",
  request: {
    params: closed({ holdId: HoldIdParam }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      itemType: ItemType,
      basis: Basis,
      itemDate: ItemDate,
      requestKey: RequestKeyWithConflict,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the withheld item is recorded",
      body: closed({ itemId: Id }),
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
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const withheldItemRoutes = [withheldItemsGet, withheldItemsPost] as const;
