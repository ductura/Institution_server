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
import geofDiplomski from "./paketi/geof-diplomski.json" with { type: "json" };
import geofDoktorski from "./paketi/geof-doktorski.json" with { type: "json" };
import gradDiplomski from "./paketi/grad-diplomski.json" with { type: "json" };
import gradZavrsni from "./paketi/grad-zavrsni.json" with { type: "json" };
import grfDiplomski from "./paketi/grf-diplomski.json" with { type: "json" };
import grfZavrsni from "./paketi/grf-zavrsni.json" with { type: "json" };
import kbfDiplomski from "./paketi/kbf-diplomski.json" with { type: "json" };
import kbfZavrsni from "./paketi/kbf-zavrsni.json" with { type: "json" };
import kifDoktorski from "./paketi/kif-doktorski.json" with { type: "json" };
import mefDiplomski from "./paketi/mef-diplomski.json" with { type: "json" };
import mefDoktorski from "./paketi/mef-doktorski.json" with { type: "json" };
import muzaDiplomski from "./paketi/muza-diplomski.json" with { type: "json" };
import pbfDiplomski from "./paketi/pbf-diplomski.json" with { type: "json" };
import pmfGeofizikaGraduate from "./paketi/pmf-geofizika-graduate.json" with { type: "json" };
import pravoSocijalnaPolitikaDiplomski from "./paketi/pravo-socijalna-politika-diplomski.json" with { type: "json" };
import pravoSocijalneDjelatnostiDoktorski from "./paketi/pravo-socijalne-djelatnosti-doktorski.json" with { type: "json" };
import pravoSocijalneDjelatnostiSpecijalisticki from "./paketi/pravo-socijalne-djelatnosti-specijalisticki.json" with { type: "json" };
import pravoSocijalniOpciAkademskiRad from "./paketi/pravo-socijalni-opci-akademski-rad.json" with { type: "json" };
import pravoSocijalniRadDiplomski from "./paketi/pravo-socijalni-rad-diplomski.json" with { type: "json" };
import pravoSocijalniRadZavrsni from "./paketi/pravo-socijalni-rad-zavrsni.json" with { type: "json" };
import { parseLektaCatalog, type LektaCatalog, type LektaPackage } from "./package.ts";

/** The raw packages, by profile id; one line for each file in paketi/. */
export const LEKTA_PACKAGE_DATA: Readonly<Record<string, unknown>> = Object.freeze({
  "efzg-zavrsni": efzgZavrsni,
  "fer-zavrsni": ferZavrsni,
  "fpz-zavrsni": fpzZavrsni,
  "geof-diplomski": geofDiplomski,
  "geof-doktorski": geofDoktorski,
  "grad-diplomski": gradDiplomski,
  "grad-zavrsni": gradZavrsni,
  "grf-diplomski": grfDiplomski,
  "grf-zavrsni": grfZavrsni,
  "kbf-diplomski": kbfDiplomski,
  "kbf-zavrsni": kbfZavrsni,
  "kif-doktorski": kifDoktorski,
  "mef-diplomski": mefDiplomski,
  "mef-doktorski": mefDoktorski,
  "muza-diplomski": muzaDiplomski,
  "pbf-diplomski": pbfDiplomski,
  "pmf-geofizika-graduate": pmfGeofizikaGraduate,
  "pravo-socijalna-politika-diplomski": pravoSocijalnaPolitikaDiplomski,
  "pravo-socijalne-djelatnosti-doktorski": pravoSocijalneDjelatnostiDoktorski,
  "pravo-socijalne-djelatnosti-specijalisticki": pravoSocijalneDjelatnostiSpecijalisticki,
  "pravo-socijalni-opci-akademski-rad": pravoSocijalniOpciAkademskiRad,
  "pravo-socijalni-rad-diplomski": pravoSocijalniRadDiplomski,
  "pravo-socijalni-rad-zavrsni": pravoSocijalniRadZavrsni,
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
