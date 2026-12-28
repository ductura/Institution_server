import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { API_VERSION } from "../../server/contracts/index.ts";

// The published demo image has no source checkout. Check its compiled API
// separately from the source ledger checked before a build or a refresh.
export const DEMO_REFUSAL =
  "Probni sustav traži API 1.511.0 i 657 migracija iz odobrene revizije 8511790c";
const APPROVED_API: string = "1.511.0";
const LEDGER = "ef8ae7024959ed9fc7bc5a40d9617989906a5442f4848b050750676735fd7863";

export function requireDemoApi(): void {
  if (API_VERSION !== APPROVED_API) throw Error(DEMO_REFUSAL);
}

export function requireDemoSource(): void {
  requireDemoApi();
  const ledger = readFileSync(new URL("../../db/main/migrations.sum", import.meta.url));
  if (createHash("sha256").update(ledger).digest("hex") !== LEDGER) throw Error(DEMO_REFUSAL);
}
