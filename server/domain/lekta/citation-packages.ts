// FAK-4-SRV: the citation packages of Lekta (paketi/citati), keyed by their id. A test fails
// while a file there is missing here.
import type { LektaCitationPackage } from "../citation/lekta/index.ts";
import specBiotech from "./paketi/citati/biotech.json" with { type: "json" };
import specEfos from "./paketi/citati/efos.json" with { type: "json" };
import specEfri from "./paketi/citati/efri.json" with { type: "json" };
import specEfst from "./paketi/citati/efst.json" with { type: "json" };
import specEfzg from "./paketi/citati/efzg.json" with { type: "json" };
import specErf from "./paketi/citati/erf.json" with { type: "json" };
import specFazos from "./paketi/citati/fazos.json" with { type: "json" };
import specFbf from "./paketi/citati/fbf.json" with { type: "json" };
import specFer from "./paketi/citati/fer.json" with { type: "json" };
import specFerit from "./paketi/citati/ferit.json" with { type: "json" };
import specFfrz from "./paketi/citati/ffrz.json" with { type: "json" };
import specFfzgApa7 from "./paketi/citati/ffzg-apa7.json" with { type: "json" };
import specFfzgFilozFusnote from "./paketi/citati/ffzg-filoz-fusnote.json" with { type: "json" };
import specFhs from "./paketi/citati/fhs.json" with { type: "json" };
import specFmtuChicagoAuthor from "./paketi/citati/fmtu-chicago-author.json" with { type: "json" };
import specFmtuChicagoNotes from "./paketi/citati/fmtu-chicago-notes.json" with { type: "json" };
import specFpz from "./paketi/citati/fpz.json" with { type: "json" };
import specFpzg from "./paketi/citati/fpzg.json" with { type: "json" };
import specGeof from "./paketi/citati/geof.json" with { type: "json" };
import specGrad from "./paketi/citati/grad.json" with { type: "json" };
import specGrafos from "./paketi/citati/grafos.json" with { type: "json" };
import specGrf from "./paketi/citati/grf.json" with { type: "json" };
import specKbf from "./paketi/citati/kbf.json" with { type: "json" };
import specKemos from "./paketi/citati/kemos.json" with { type: "json" };
import specKif from "./paketi/citati/kif.json" with { type: "json" };
import specKifst from "./paketi/citati/kifst.json" with { type: "json" };
import specLibertas from "./paketi/citati/libertas.json" with { type: "json" };
import specMedri from "./paketi/citati/medri.json" with { type: "json" };
import specMef from "./paketi/citati/mef.json" with { type: "json" };
import specMefos from "./paketi/citati/mefos.json" with { type: "json" };
import specMefst from "./paketi/citati/mefst.json" with { type: "json" };
import specMevHarvard from "./paketi/citati/mev-harvard.json" with { type: "json" };
import specMevVancouver from "./paketi/citati/mev-vancouver.json" with { type: "json" };
import specPbf from "./paketi/citati/pbf.json" with { type: "json" };
import specPfriEuropskiFusnote from "./paketi/citati/pfri-europski-fusnote.json" with { type: "json" };
import specPfriHarvardskiBrojcani from "./paketi/citati/pfri-harvardski-brojcani.json" with { type: "json" };
import specPfst from "./paketi/citati/pfst.json" with { type: "json" };
import specPmf from "./paketi/citati/pmf.json" with { type: "json" };
import specPmfst from "./paketi/citati/pmfst.json" with { type: "json" };
import specPravo from "./paketi/citati/pravo.json" with { type: "json" };
import specPravri from "./paketi/citati/pravri.json" with { type: "json" };
import specPtfos from "./paketi/citati/ptfos.json" with { type: "json" };
import specPvzg from "./paketi/citati/pvzg.json" with { type: "json" };
import specRgnf from "./paketi/citati/rgnf.json" with { type: "json" };
import specRiteh from "./paketi/citati/riteh.json" with { type: "json" };
import specSfzg from "./paketi/citati/sfzg.json" with { type: "json" };
import specSumfak from "./paketi/citati/sumfak.json" with { type: "json" };
import specTtfApa7 from "./paketi/citati/ttf-apa7.json" with { type: "json" };
import specTtfVancouver from "./paketi/citati/ttf-vancouver.json" with { type: "json" };
import specUfri from "./paketi/citati/ufri.json" with { type: "json" };
import specUfzg from "./paketi/citati/ufzg.json" with { type: "json" };
import specUniduHarvard from "./paketi/citati/unidu-harvard.json" with { type: "json" };
import specUniduPovijestFusnote from "./paketi/citati/unidu-povijest-fusnote.json" with { type: "json" };
import specUninApa7 from "./paketi/citati/unin-apa7.json" with { type: "json" };
import specUninHarvard from "./paketi/citati/unin-harvard.json" with { type: "json" };
import specUninVancouver from "./paketi/citati/unin-vancouver.json" with { type: "json" };
import specUnipuChicagoNotes from "./paketi/citati/unipu-chicago-notes.json" with { type: "json" };
import specUnipuHarvard from "./paketi/citati/unipu-harvard.json" with { type: "json" };
import specUnizdFusnote from "./paketi/citati/unizd-fusnote.json" with { type: "json" };
import specUnizdHarvard from "./paketi/citati/unizd-harvard.json" with { type: "json" };
import specVef from "./paketi/citati/vef.json" with { type: "json" };
import specVeleknin from "./paketi/citati/veleknin.json" with { type: "json" };
import specVeleri from "./paketi/citati/veleri.json" with { type: "json" };
import specVevu from "./paketi/citati/vevu.json" with { type: "json" };
import specVhzk from "./paketi/citati/vhzk.json" with { type: "json" };
import specVkjs from "./paketi/citati/vkjs.json" with { type: "json" };
import specVub from "./paketi/citati/vub.json" with { type: "json" };
import specVuv from "./paketi/citati/vuv.json" with { type: "json" };
import specVvg from "./paketi/citati/vvg.json" with { type: "json" };
import specZsem from "./paketi/citati/zsem.json" with { type: "json" };
import specZvu from "./paketi/citati/zvu.json" with { type: "json" };

const PACKAGES: Readonly<Record<string, unknown>> = {
  biotech: specBiotech,
  efos: specEfos,
  efri: specEfri,
  efst: specEfst,
  efzg: specEfzg,
  erf: specErf,
  fazos: specFazos,
  fbf: specFbf,
  fer: specFer,
  ferit: specFerit,
  ffrz: specFfrz,
  "ffzg-apa7": specFfzgApa7,
  "ffzg-filoz-fusnote": specFfzgFilozFusnote,
  fhs: specFhs,
  "fmtu-chicago-author": specFmtuChicagoAuthor,
  "fmtu-chicago-notes": specFmtuChicagoNotes,
  fpz: specFpz,
  fpzg: specFpzg,
  geof: specGeof,
  grad: specGrad,
  grafos: specGrafos,
  grf: specGrf,
  kbf: specKbf,
  kemos: specKemos,
  kif: specKif,
  kifst: specKifst,
  libertas: specLibertas,
  medri: specMedri,
  mef: specMef,
  mefos: specMefos,
  mefst: specMefst,
  "mev-harvard": specMevHarvard,
  "mev-vancouver": specMevVancouver,
  pbf: specPbf,
  "pfri-europski-fusnote": specPfriEuropskiFusnote,
  "pfri-harvardski-brojcani": specPfriHarvardskiBrojcani,
  pfst: specPfst,
  pmf: specPmf,
  pmfst: specPmfst,
  pravo: specPravo,
  pravri: specPravri,
  ptfos: specPtfos,
  pvzg: specPvzg,
  rgnf: specRgnf,
  riteh: specRiteh,
  sfzg: specSfzg,
  sumfak: specSumfak,
  "ttf-apa7": specTtfApa7,
  "ttf-vancouver": specTtfVancouver,
  ufri: specUfri,
  ufzg: specUfzg,
  "unidu-harvard": specUniduHarvard,
  "unidu-povijest-fusnote": specUniduPovijestFusnote,
  "unin-apa7": specUninApa7,
  "unin-harvard": specUninHarvard,
  "unin-vancouver": specUninVancouver,
  "unipu-chicago-notes": specUnipuChicagoNotes,
  "unipu-harvard": specUnipuHarvard,
  "unizd-fusnote": specUnizdFusnote,
  "unizd-harvard": specUnizdHarvard,
  vef: specVef,
  veleknin: specVeleknin,
  veleri: specVeleri,
  vevu: specVevu,
  vhzk: specVhzk,
  vkjs: specVkjs,
  vub: specVub,
  vuv: specVuv,
  vvg: specVvg,
  zsem: specZsem,
  zvu: specZvu,
};

/** The ids the catalog holds. */
export const LEKTA_CITATION_PACKAGE_IDS: readonly string[] = Object.keys(PACKAGES);

/** The package of a work citation style ("hr:<id>", WorkCitationStyle.id); null without one. */
export function citationPackageOf(id: string | null): LektaCitationPackage | null {
  const key = id?.startsWith("hr:") ? id.slice(3) : "";
  return Object.hasOwn(PACKAGES, key) ? (PACKAGES[key] as LektaCitationPackage) : null;
}
