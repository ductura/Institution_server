import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrations, renderLedger } from "../../scripts/db/index.ts";
import { DEMO_REFUSAL, requireDemoApi } from "./pin.ts";
export { DEMO_REFUSAL };

const ledgers = {
  main: "91630b2ec91e0d37c133737a6924fc4081afb41b072a26a24f3dce8933225512",
  logs: "1ac0cf2d5cd9af8fb231b1b3d0607bfc3c0e5f2cfd0a73c6174321adfd4daaed",
  legal: "08a04dc1c1b4e90ff8adbc9605ff6cac46f6c151c1a7776eab7d04653d7fc1e6",
};

export function requireDemoSource(): void {
  requireDemoApi();
  for (const [name, expected] of Object.entries(ledgers)) {
    const dir = fileURLToPath(new URL("../../db/" + name + "/migrations", import.meta.url));
    const ledger = readFileSync(dir + ".sum", "utf8");
    if (
      createHash("sha256").update(ledger).digest("hex") !== expected ||
      renderLedger(readMigrations(dir)) !== ledger
    )
      throw Error(DEMO_REFUSAL);
  }
}

type Counts = { applied: number; pending: readonly unknown[] };
export function allowedTransition(primary: Counts, legal: Counts): boolean {
  return (
    legal.applied === 5 &&
    legal.pending.length === 0 &&
    ((primary.applied === 617 && primary.pending.length === 52) ||
      (primary.applied === 669 && primary.pending.length === 0))
  );
}
