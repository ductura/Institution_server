import { API_VERSION } from "../../server/contracts/index.ts";

// The published demo image has no source checkout. Check its compiled API
// separately from the source ledger checked before a build or a refresh.
export const DEMO_REFUSAL =
  "Probni sustav traži API 1.518.1 i provjerene popise migracija 669/14/5";
const APPROVED_API: string = "1.518.1";
export function requireDemoApi(): void {
  if (API_VERSION !== APPROVED_API) throw Error(DEMO_REFUSAL);
}
