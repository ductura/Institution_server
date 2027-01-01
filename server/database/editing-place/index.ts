// Where the student last edited a work (docs/contracts/editing-place-v1.md,
// ED-POB-10.a). The functions of the collaboration schema decide on every
// request who may and touch only the caller's own row; only the session supplies
// the person. Every refusal of access and an unknown work are one not_found (C-23).
import type { WithActor } from "../index.ts";

export type EditingPlace = { readonly block: string; readonly offset: number };
export type EditingPlaceResult =
  | { readonly status: "ok"; readonly place: EditingPlace; readonly savedAt: string }
  | { readonly status: "ok"; readonly place: null; readonly savedAt: null }
  | { readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable" };

export type EditingPlaces = {
  read(token: string, documentId: string): Promise<EditingPlaceResult>;
  /** Keeps the place, or forgets it when `place` is null. */
  keep(token: string, documentId: string, place: EditingPlace | null): Promise<EditingPlaceResult>;
};

const INSTANT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const READ = `SELECT block, block_offset AS "offset", to_char(saved_at AT TIME ZONE 'UTC', ${INSTANT}) AS "savedAt" FROM collaboration.get_editing_place($1)`;
const KEEP = `SELECT to_char(collaboration.set_editing_place($1, $2, $3) AT TIME ZONE 'UTC', ${INSTANT}) AS "savedAt"`;
const NOTHING = { status: "ok", place: null, savedAt: null } as const;

function refusal(error: unknown): EditingPlaceResult {
  try {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ZD401") return { status: "unauthenticated" };
      if (error.code === "ZD403") return { status: "not_found" };
      if (error.code === "ZD422") return { status: "invalid" };
    }
  } catch {
    // An unreadable database error also stays private.
  }
  return { status: "unavailable" };
}

export function createEditingPlaces(withActor: WithActor): EditingPlaces {
  return {
    async read(token, documentId) {
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(READ, [documentId]);
          if (rows.length === 0) return NOTHING;
          const { block, offset, savedAt } = rows[0]!;
          if (
            rows.length !== 1 ||
            typeof block !== "string" ||
            typeof offset !== "number" ||
            typeof savedAt !== "string"
          ) {
            throw new Error("Unexpected editing place");
          }
          return { status: "ok" as const, place: { block, offset }, savedAt };
        });
      } catch (error) {
        return refusal(error);
      }
    },
    async keep(token, documentId, place) {
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(KEEP, [
            documentId,
            place?.block ?? null,
            place?.offset ?? null,
          ]);
          const savedAt = rows[0]?.savedAt;
          // Throw inside the transaction so an unexpected answer rolls back.
          if (
            rows.length !== 1 ||
            (place === null ? savedAt !== null : typeof savedAt !== "string")
          ) {
            throw new Error("Unexpected editing place result");
          }
          return place === null
            ? NOTHING
            : { status: "ok" as const, place, savedAt: savedAt as string };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
