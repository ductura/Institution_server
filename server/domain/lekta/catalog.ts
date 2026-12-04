// SRV-LEKTA-VEZA: the catalogue of the per-profile rule packages that
// scripts/lekta-izvadak.ts writes into paketi/ (SRV-LEKTA-SVI-GEN), keyed by
// the Lekta profile an institution sets (lekta.profile, SRV-7E). The packages
// are bundled with the server: each file is one static JSON import, named in
// JSON_IMPORTS (scripts/lint-rules/import-boundary.ts), and tests/unit/lekta/catalog.test.ts
// fails while a file in paketi/ is missing here. A package that does not pass
// parseLektaPackage, or whose profile is not in LEKTA_PROFILE_IDS, refuses the
// load of the module, so the server never serves part of a package.
import { LEKTA_PROFILE_IDS } from "../settings/index.ts";

import efzgZavrsni from "./paketi/efzg-zavrsni.json" with { type: "json" };
import ferZavrsni from "./paketi/fer-zavrsni.json" with { type: "json" };
import fpzZavrsni from "./paketi/fpz-zavrsni.json" with { type: "json" };
import { parseLektaCatalog, type LektaCatalog, type LektaPackage } from "./package.ts";

/** The raw packages, by profile id; one line for each file in paketi/. */
export const LEKTA_PACKAGE_DATA: Readonly<Record<string, unknown>> = Object.freeze({
  "efzg-zavrsni": efzgZavrsni,
  "fer-zavrsni": ferZavrsni,
  "fpz-zavrsni": fpzZavrsni,
});

function load(): LektaCatalog {
  const parsed = parseLektaCatalog(LEKTA_PACKAGE_DATA, LEKTA_PROFILE_IDS);
  if (parsed.ok) return parsed.value;
  const reason = (parsed.error as { reason?: unknown }).reason;
  throw new Error(`the Lekta package catalogue is invalid: ${String(reason)}`);
}

export const LEKTA_CATALOG: LektaCatalog = load();

/** The package of a profile, or null when no profile is set or the catalogue has none for it. */
export function lektaPackageOf(profileId: string | null): LektaPackage | null {
  if (profileId === null || !Object.hasOwn(LEKTA_CATALOG, profileId)) return null;
  return LEKTA_CATALOG[profileId] ?? null;
}
