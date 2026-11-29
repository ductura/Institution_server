// POG-MIGRACIJE (M11.2) on the real PostgreSQL of the local stack and CI
// (127.0.0.1:54329, `pnpm test:integration:pg`): the release lock refuses a
// second release:migrate of the same database while the first holds it, and
// is free again once released. It is not the lock of migrate-locked.ts, so
// /api/v1/ready does not read a release in preflight as running migrations.
import { describe, expect, it } from "vitest";

import { PG_BIN_DIR_ENV, processLaunch } from "../backup/index.ts";
import { LOCK_KEY } from "../../db/index.ts";
import { RELEASE_LOCK_KEY, holdReleaseLock, readConfig } from "./index.ts";

const env = {
  ["DUCTURA_RELEASE_URL"]:
    process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  ["DUCTURA_RELEASE_READY_URL"]: "http://127.0.0.1:4000/api/v1/ready",
  ["DUCTURA_BACKUP_DIR"]: "/nonexistent-not-used",
  ["DUCTURA_BACKUP_AGE_RECIPIENT"]: `age1${"q".repeat(58)}`,
  // CI sets PGBIN to PostgreSQL 17, the version of the server.
  [PG_BIN_DIR_ENV]: process.env.PGBIN,
};

describe("release lock (POG-MIGRACIJE)", () => {
  it("is held by one release at a time and released at the end", async () => {
    const config = readConfig([], env);
    if (typeof config === "string") throw new Error(config);
    const launch = processLaunch(process.env.PATH);
    expect(RELEASE_LOCK_KEY).not.toBe(LOCK_KEY);
    const first = await holdReleaseLock(config, launch);
    expect(first.ok).toBe(true);
    try {
      expect(await holdReleaseLock(config, launch)).toEqual({
        ok: false,
        problem: "release_running",
      });
    } finally {
      if (first.ok) await first.release();
    }
    const again = await holdReleaseLock(config, launch);
    expect(again.ok).toBe(true);
    if (again.ok) await again.release();
  }, 60_000);

  it("reports a database it cannot reach as lock_unavailable", async () => {
    const config = readConfig([], {
      ...env,
      ["DUCTURA_RELEASE_URL"]: "postgres://ductus:x@127.0.0.1:1/ductura",
    });
    if (typeof config === "string") throw new Error(config);
    expect(await holdReleaseLock(config, processLaunch(process.env.PATH))).toEqual({
      ok: false,
      problem: "lock_unavailable",
    });
  }, 60_000);
});
