// SRV-LEKTA-VEZA: the catalogue of the per-profile rule packages that
// scripts/lekta-izvadak.ts writes into paketi/ (SRV-LEKTA-SVI-GEN), keyed by
// the Lekta profile an institution sets (lekta.profile, SRV-7E). The packages
// are bundled with the server: each file is one static JSON import, named in
// JSON_IMPORTS (scripts/lint-rules/import-boundary.ts), and
// tests/unit/lekta/catalog.test.ts fails while a file in paketi/ is missing here.
//
// One package never stops the server: a package whose profile is not in
// LEKTA_PROFILE_IDS, or that does not pass parseLektaPackage, is left out of
// the catalogue whole (never served in part) and listed in
// LEKTA_CATALOG_SKIPPED. The catalogue test fails for an invalid package; a
// profile outside the list waits for the settings lane to add it.
import { LEKTA_PROFILE_IDS } from "../settings/index.ts";

import aduProdukcijaDiplomski from "./paketi/adu-produkcija-diplomski.json" with { type: "json" };
import agrDiplomski from "./paketi/agr-diplomski.json" with { type: "json" };
import agrDoktorski from "./paketi/agr-doktorski.json" with { type: "json" };
import agrZavrsni from "./paketi/agr-zavrsni.json" with { type: "json" };
import aluDiplomski from "./paketi/alu-diplomski.json" with { type: "json" };
import aluDoktorski from "./paketi/alu-doktorski.json" with { type: "json" };
import aluGrafikaDiplomski from "./paketi/alu-grafika-diplomski.json" with { type: "json" };
import aluKiparstvoDiplomski from "./paketi/alu-kiparstvo-diplomski.json" with { type: "json" };
import aluKonzerviranjeDiplomski from "./paketi/alu-konzerviranje-diplomski.json" with { type: "json" };
import aluSlikarstvoDiplomski from "./paketi/alu-slikarstvo-diplomski.json" with { type: "json" };
import apuriDiplomski from "./paketi/apuri-diplomski.json" with { type: "json" };
import apuriZavrsni from "./paketi/apuri-zavrsni.json" with { type: "json" };
import arcaZavrsni from "./paketi/arca-zavrsni.json" with { type: "json" };
import arhDiplomski from "./paketi/arh-diplomski.json" with { type: "json" };
import aspiraDiplomski from "./paketi/aspira-diplomski.json" with { type: "json" };
import aspiraDiplomskiEn from "./paketi/aspira-diplomski-en.json" with { type: "json" };
import aspiraZavrsni from "./paketi/aspira-zavrsni.json" with { type: "json" };
import aspiraZavrsniEn from "./paketi/aspira-zavrsni-en.json" with { type: "json" };
import bakDiplomski from "./paketi/bak-diplomski.json" with { type: "json" };
import bakZavrsni from "./paketi/bak-zavrsni.json" with { type: "json" };
import biolosDiplomski from "./paketi/biolos-diplomski.json" with { type: "json" };
import biolosZavrsni from "./paketi/biolos-zavrsni.json" with { type: "json" };
import dizajnDiplomski from "./paketi/dizajn-diplomski.json" with { type: "json" };
import effectusDiplomski from "./paketi/effectus-diplomski.json" with { type: "json" };
import effectusSeminarski from "./paketi/effectus-seminarski.json" with { type: "json" };
import effectusZavrsni from "./paketi/effectus-zavrsni.json" with { type: "json" };
import efosDiplomski from "./paketi/efos-diplomski.json" with { type: "json" };
import efosDoktorski from "./paketi/efos-doktorski.json" with { type: "json" };
import efosOpciAkademskiRad from "./paketi/efos-opci-akademski-rad.json" with { type: "json" };
import efosSpecijalisticki from "./paketi/efos-specijalisticki.json" with { type: "json" };
import efosZavrsni from "./paketi/efos-zavrsni.json" with { type: "json" };
import efriDiplomski from "./paketi/efri-diplomski.json" with { type: "json" };
import efriSpecijalisticki from "./paketi/efri-specijalisticki.json" with { type: "json" };
import efriZavrsni from "./paketi/efri-zavrsni.json" with { type: "json" };
import efstDiplomski from "./paketi/efst-diplomski.json" with { type: "json" };
import efstOpciAkademskiRad from "./paketi/efst-opci-akademski-rad.json" with { type: "json" };
import efstZavrsni from "./paketi/efst-zavrsni.json" with { type: "json" };
import efzgDiplomski from "./paketi/efzg-diplomski.json" with { type: "json" };
import efzgSeminarski from "./paketi/efzg-seminarski.json" with { type: "json" };
import efzgSpecijalisticki from "./paketi/efzg-specijalisticki.json" with { type: "json" };
import efzgStrucniRacunovodstvo from "./paketi/efzg-strucni-racunovodstvo.json" with { type: "json" };
import efzgZavrsni from "./paketi/efzg-zavrsni.json" with { type: "json" };
import erfDiplomski from "./paketi/erf-diplomski.json" with { type: "json" };
import evtosDiplomski from "./paketi/evtos-diplomski.json" with { type: "json" };
import evtosZavrsni from "./paketi/evtos-zavrsni.json" with { type: "json" };
import fbfSpecijalisticki from "./paketi/fbf-specijalisticki.json" with { type: "json" };
import ferDiplomski from "./paketi/fer-diplomski.json" with { type: "json" };
import ferDoktorski from "./paketi/fer-doktorski.json" with { type: "json" };
import ferZavrsni from "./paketi/fer-zavrsni.json" with { type: "json" };
import ffrzBakalaureatski from "./paketi/ffrz-bakalaureatski.json" with { type: "json" };
import ffrzDiplomski from "./paketi/ffrz-diplomski.json" with { type: "json" };
import ffzgArheologijaGraduate from "./paketi/ffzg-arheologija-graduate.json" with { type: "json" };
import ffzgEtnologijaGraduate from "./paketi/ffzg-etnologija-graduate.json" with { type: "json" };
import ffzgFilozofijaDiplomski from "./paketi/ffzg-filozofija-diplomski.json" with { type: "json" };
import ffzgInformacijskeZavrsni from "./paketi/ffzg-informacijske-zavrsni.json" with { type: "json" };
import ffzgKroatistikaGraduate from "./paketi/ffzg-kroatistika-graduate.json" with { type: "json" };
import ffzgLingvistikaDiplomski from "./paketi/ffzg-lingvistika-diplomski.json" with { type: "json" };
import ffzgPedagogijaGraduate from "./paketi/ffzg-pedagogija-graduate.json" with { type: "json" };
import ffzgPovijestUmjetnostiDiplomski from "./paketi/ffzg-povijest-umjetnosti-diplomski.json" with { type: "json" };
import ffzgPsihologijaDiplomski from "./paketi/ffzg-psihologija-diplomski.json" with { type: "json" };
import ffzgSociologijaDiplomski from "./paketi/ffzg-sociologija-diplomski.json" with { type: "json" };
import ffzgSvedskiZavrsni from "./paketi/ffzg-svedski-zavrsni.json" with { type: "json" };
import fhsDiplomski from "./paketi/fhs-diplomski.json" with { type: "json" };
import fhsZavrsni from "./paketi/fhs-zavrsni.json" with { type: "json" };
import fkitDiplomski from "./paketi/fkit-diplomski.json" with { type: "json" };
import fkitZavrsni from "./paketi/fkit-zavrsni.json" with { type: "json" };
import foiDiplomski from "./paketi/foi-diplomski.json" with { type: "json" };
import foiZavrsni from "./paketi/foi-zavrsni.json" with { type: "json" };
import fpzDiplomski from "./paketi/fpz-diplomski.json" with { type: "json" };
import fpzZavrsni from "./paketi/fpz-zavrsni.json" with { type: "json" };
import fsbDiplomski from "./paketi/fsb-diplomski.json" with { type: "json" };
import fsbOpciAkademskiRad from "./paketi/fsb-opci-akademski-rad.json" with { type: "json" };
import fsbZavrsni from "./paketi/fsb-zavrsni.json" with { type: "json" };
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
import rgnfDiplomski from "./paketi/rgnf-diplomski.json" with { type: "json" };
import rgnfZavrsni from "./paketi/rgnf-zavrsni.json" with { type: "json" };
import sfzgDiplomski from "./paketi/sfzg-diplomski.json" with { type: "json" };
import simetZavrsni from "./paketi/simet-zavrsni.json" with { type: "json" };
import sumfakDiplomski from "./paketi/sumfak-diplomski.json" with { type: "json" };
import sumfakZavrsni from "./paketi/sumfak-zavrsni.json" with { type: "json" };
import ttfDiplomski from "./paketi/ttf-diplomski.json" with { type: "json" };
import ttfDizajnDiplomski from "./paketi/ttf-dizajn-diplomski.json" with { type: "json" };
import ttfDizajnZavrsni from "./paketi/ttf-dizajn-zavrsni.json" with { type: "json" };
import ttfZavrsni from "./paketi/ttf-zavrsni.json" with { type: "json" };
import ufzgDiplomski from "./paketi/ufzg-diplomski.json" with { type: "json" };
import ufzgZavrsni from "./paketi/ufzg-zavrsni.json" with { type: "json" };
import vefDiplomski from "./paketi/vef-diplomski.json" with { type: "json" };
import { parseLektaCatalog, type LektaCatalog, type LektaPackage } from "./package.ts";

/** The raw packages, by profile id; one line for each file in paketi/. */
export const LEKTA_PACKAGE_DATA: Readonly<Record<string, unknown>> = Object.freeze({
  "adu-produkcija-diplomski": aduProdukcijaDiplomski,
  "agr-diplomski": agrDiplomski,
  "agr-doktorski": agrDoktorski,
  "agr-zavrsni": agrZavrsni,
  "alu-diplomski": aluDiplomski,
  "alu-doktorski": aluDoktorski,
  "alu-grafika-diplomski": aluGrafikaDiplomski,
  "alu-kiparstvo-diplomski": aluKiparstvoDiplomski,
  "alu-konzerviranje-diplomski": aluKonzerviranjeDiplomski,
  "alu-slikarstvo-diplomski": aluSlikarstvoDiplomski,
  "apuri-diplomski": apuriDiplomski,
  "apuri-zavrsni": apuriZavrsni,
  "arca-zavrsni": arcaZavrsni,
  "arh-diplomski": arhDiplomski,
  "aspira-diplomski": aspiraDiplomski,
  "aspira-diplomski-en": aspiraDiplomskiEn,
  "aspira-zavrsni": aspiraZavrsni,
  "aspira-zavrsni-en": aspiraZavrsniEn,
  "bak-diplomski": bakDiplomski,
  "bak-zavrsni": bakZavrsni,
  "biolos-diplomski": biolosDiplomski,
  "biolos-zavrsni": biolosZavrsni,
  "dizajn-diplomski": dizajnDiplomski,
  "effectus-diplomski": effectusDiplomski,
  "effectus-seminarski": effectusSeminarski,
  "effectus-zavrsni": effectusZavrsni,
  "efos-diplomski": efosDiplomski,
  "efos-doktorski": efosDoktorski,
  "efos-opci-akademski-rad": efosOpciAkademskiRad,
  "efos-specijalisticki": efosSpecijalisticki,
  "efos-zavrsni": efosZavrsni,
  "efri-diplomski": efriDiplomski,
  "efri-specijalisticki": efriSpecijalisticki,
  "efri-zavrsni": efriZavrsni,
  "efst-diplomski": efstDiplomski,
  "efst-opci-akademski-rad": efstOpciAkademskiRad,
  "efst-zavrsni": efstZavrsni,
  "efzg-diplomski": efzgDiplomski,
  "efzg-seminarski": efzgSeminarski,
  "efzg-specijalisticki": efzgSpecijalisticki,
  "efzg-strucni-racunovodstvo": efzgStrucniRacunovodstvo,
  "efzg-zavrsni": efzgZavrsni,
  "erf-diplomski": erfDiplomski,
  "evtos-diplomski": evtosDiplomski,
  "evtos-zavrsni": evtosZavrsni,
  "fbf-specijalisticki": fbfSpecijalisticki,
  "fer-diplomski": ferDiplomski,
  "fer-doktorski": ferDoktorski,
  "fer-zavrsni": ferZavrsni,
  "ffrz-bakalaureatski": ffrzBakalaureatski,
  "ffrz-diplomski": ffrzDiplomski,
  "ffzg-arheologija-graduate": ffzgArheologijaGraduate,
  "ffzg-etnologija-graduate": ffzgEtnologijaGraduate,
  "ffzg-filozofija-diplomski": ffzgFilozofijaDiplomski,
  "ffzg-informacijske-zavrsni": ffzgInformacijskeZavrsni,
  "ffzg-kroatistika-graduate": ffzgKroatistikaGraduate,
  "ffzg-lingvistika-diplomski": ffzgLingvistikaDiplomski,
  "ffzg-pedagogija-graduate": ffzgPedagogijaGraduate,
  "ffzg-povijest-umjetnosti-diplomski": ffzgPovijestUmjetnostiDiplomski,
  "ffzg-psihologija-diplomski": ffzgPsihologijaDiplomski,
  "ffzg-sociologija-diplomski": ffzgSociologijaDiplomski,
  "ffzg-svedski-zavrsni": ffzgSvedskiZavrsni,
  "fhs-diplomski": fhsDiplomski,
  "fhs-zavrsni": fhsZavrsni,
  "fkit-diplomski": fkitDiplomski,
  "fkit-zavrsni": fkitZavrsni,
  "foi-diplomski": foiDiplomski,
  "foi-zavrsni": foiZavrsni,
  "fpz-diplomski": fpzDiplomski,
  "fpz-zavrsni": fpzZavrsni,
  "fsb-diplomski": fsbDiplomski,
  "fsb-opci-akademski-rad": fsbOpciAkademskiRad,
  "fsb-zavrsni": fsbZavrsni,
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
  "rgnf-diplomski": rgnfDiplomski,
  "rgnf-zavrsni": rgnfZavrsni,
  "sfzg-diplomski": sfzgDiplomski,
  "simet-zavrsni": simetZavrsni,
  "sumfak-diplomski": sumfakDiplomski,
  "sumfak-zavrsni": sumfakZavrsni,
  "ttf-diplomski": ttfDiplomski,
  "ttf-dizajn-diplomski": ttfDizajnDiplomski,
  "ttf-dizajn-zavrsni": ttfDizajnZavrsni,
  "ttf-zavrsni": ttfZavrsni,
  "ufzg-diplomski": ufzgDiplomski,
  "ufzg-zavrsni": ufzgZavrsni,
  "vef-diplomski": vefDiplomski,
});

export type LektaSkipReason = "unknown_profile" | "invalid_package";
export type LektaSkipped = { readonly profileId: string; readonly reason: LektaSkipReason };

/** The catalogue of `data` for the allowed `profileIds`, and what it leaves out. */
export function buildLektaCatalog(
  data: Readonly<Record<string, unknown>>,
  profileIds: readonly string[],
): { catalog: LektaCatalog; skipped: readonly LektaSkipped[] } {
  const profiles = new Set(profileIds);
  const catalog: Record<string, LektaPackage> = {};
  const skipped: LektaSkipped[] = [];
  for (const [profileId, raw] of Object.entries(data)) {
    if (!profiles.has(profileId)) {
      skipped.push({ profileId, reason: "unknown_profile" });
      continue;
    }
    const parsed = parseLektaCatalog({ [profileId]: raw }, profileIds);
    const pkg = parsed.ok ? parsed.value[profileId] : undefined;
    if (pkg === undefined) skipped.push({ profileId, reason: "invalid_package" });
    else catalog[profileId] = pkg;
  }
  return { catalog: Object.freeze(catalog), skipped: Object.freeze(skipped) };
}

const LOADED = buildLektaCatalog(LEKTA_PACKAGE_DATA, LEKTA_PROFILE_IDS);

/** The packages the server serves, by profile id. */
export const LEKTA_CATALOG: LektaCatalog = LOADED.catalog;
/** The package files left out of the catalogue, and why. */
export const LEKTA_CATALOG_SKIPPED: readonly LektaSkipped[] = LOADED.skipped;

/** The package of a profile, or null when no profile is set or the catalogue has none for it. */
export function lektaPackageOf(profileId: string | null): LektaPackage | null {
  if (profileId === null || !Object.hasOwn(LEKTA_CATALOG, profileId)) return null;
  return LEKTA_CATALOG[profileId] ?? null;
}
