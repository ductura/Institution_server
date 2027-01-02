// TEH-159: the recorded files of a restored database, for `pnpm backup:trial`.
import pg from "pg";

import { handleConnectionErrors } from "./registry.ts";
import { createStoredFiles, type StoredFiles } from "./worker-stored-files/index.ts";

/** Gives `use` the files recorded in the database at `url`, over one connection of its own (the restore trial). */
export async function withStoredFilesAt<T>(
  url: string,
  use: (files: StoredFiles) => Promise<T>,
): Promise<T> {
  const pool = handleConnectionErrors(new pg.Pool({ connectionString: url, max: 1 }), "trial");
  try {
    return await use(createStoredFiles(pool));
  } finally {
    await pool.end();
  }
}
