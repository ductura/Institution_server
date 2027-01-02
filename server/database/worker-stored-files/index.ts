// TEH-150: the files the attachment storage has to hold, page by page, over app.worker_stored_files (20270102220000).
import type { Pool } from "pg";

/** One file as it was recorded when it was stored. */
export type StoredFile = {
  readonly ref: string;
  readonly sha256: string;
  readonly byteSize: number;
};

/** Every recorded file, in pages; a failed read throws out of the iteration. */
export type StoredFiles = () => AsyncIterable<readonly StoredFile[]>;

export const STORED_FILES_PAGE = 500;

const PAGE_SQL = `SELECT storage_ref AS "ref", sha256, byte_size AS "byteSize"
  FROM app.worker_stored_files($1::text, $2::integer)`;

export function createStoredFiles(
  db: Pick<Pool, "query">,
  pageSize = STORED_FILES_PAGE,
): StoredFiles {
  return async function* pages() {
    let after: string | null = null;
    for (;;) {
      const { rows } = (await db.query(PAGE_SQL, [after, pageSize])) as {
        rows: StoredFile[];
      };
      if (rows.length === 0) return;
      yield rows;
      if (rows.length < pageSize) return;
      after = rows.at(-1)!.ref;
    }
  };
}
