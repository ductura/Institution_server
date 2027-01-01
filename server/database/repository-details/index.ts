// ED-NOV-02-SRV: what a student adds to a thesis for the repository, only through the app.* RPCs of
// 20261231180000_repository_details.sql. The RPCs decide who may read and write and raise ZD401,
// ZD404, ZD409 or ZD422; this file maps rows to the contract shape and adds what the rules of the
// faculty ask for.
import type { WithActor } from "../index.ts";
import { readRepositoryRequired } from "../settings/index.ts";

type Row = { assignmentId: string; details: unknown; version: string };

export const REPOSITORY_DETAILS_EMPTY = {
  language: null,
  titles: [],
  abstracts: [],
  keywords: [],
  funding: null,
  statement: null,
  access: null,
};

export const REPOSITORY_DETAILS_READ = `SELECT assignment_id AS "assignmentId", details, version::text AS version
  FROM app.read_repository_details($1)`;

/** The database keeps normalised text only, and a device may send the same letters otherwise. */
const normalised = (details: unknown): string =>
  JSON.stringify(details, (_key, value: unknown) =>
    typeof value === "string" ? value.normalize("NFC") : value,
  );

export function createRepositoryDetailsStore(withActor: WithActor) {
  async function answer(token: string, row: Row | undefined) {
    if (row === undefined) throw new Error("Expected one repository details row");
    return {
      version: Number(row.version),
      details: row.details ?? REPOSITORY_DETAILS_EMPTY,
      required: await readRepositoryRequired(withActor, token, row.assignmentId),
    };
  }
  return {
    read: async (token: string, documentId: string) => {
      const { rows } = await withActor(token, (tx) =>
        tx.query<Row>(REPOSITORY_DETAILS_READ, [documentId]),
      );
      return answer(token, rows[0]);
    },
    /** What was written is read in the same transaction. */
    save: async (token: string, documentId: string, expectedVersion: number, details: unknown) => {
      const { rows } = await withActor(token, async (tx) => {
        await tx.query("SELECT app.save_repository_details($1, $2, $3::jsonb)", [
          documentId,
          expectedVersion,
          normalised(details),
        ]);
        return tx.query<Row>(REPOSITORY_DETAILS_READ, [documentId]);
      });
      return answer(token, rows[0]);
    },
  };
}

export type RepositoryDetailsStore = ReturnType<typeof createRepositoryDetailsStore>;
