// SRV-LEKTA-VEZA: the catalogue of the per-profile rule packages that
// scripts/lekta-izdanje.ts takes from a Lekta release into paketi/, keyed by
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

import aduDramaturgijaDiplomski from "./paketi/adu-dramaturgija-diplomski.json" with { type: "json" };
import aduKazalisnaRezijaDiplomski from "./paketi/adu-kazalisna-rezija-diplomski.json" with { type: "json" };
import aduMontazaDiplomski from "./paketi/adu-montaza-diplomski.json" with { type: "json" };
import aduProdukcijaDiplomski from "./paketi/adu-produkcija-diplomski.json" with { type: "json" };
import aduSnimanjeDiplomski from "./paketi/adu-snimanje-diplomski.json" with { type: "json" };
import agrDiplomski from "./paketi/agr-diplomski.json" with { type: "json" };
import agrDoktorski from "./paketi/agr-doktorski.json" with { type: "json" };
import agrZavrsni from "./paketi/agr-zavrsni.json" with { type: "json" };
import algebraBernaysSeminarski from "./paketi/algebra-bernays-seminarski.json" with { type: "json" };
import algebraDiplomski from "./paketi/algebra-diplomski.json" with { type: "json" };
import algebraDiplomskiOdnosiSJavnoscu from "./paketi/algebra-diplomski-odnosi-s-javnoscu.json" with { type: "json" };
import algebraSpecijalisticki from "./paketi/algebra-specijalisticki.json" with { type: "json" };
import algebraZavrsni from "./paketi/algebra-zavrsni.json" with { type: "json" };
import aluDiplomski from "./paketi/alu-diplomski.json" with { type: "json" };
import aluDoktorski from "./paketi/alu-doktorski.json" with { type: "json" };
import aluGrafikaDiplomski from "./paketi/alu-grafika-diplomski.json" with { type: "json" };
import aluKiparstvoDiplomski from "./paketi/alu-kiparstvo-diplomski.json" with { type: "json" };
import aluKonzerviranjeDiplomski from "./paketi/alu-konzerviranje-diplomski.json" with { type: "json" };
import aluKonzerviranjeSeminarski from "./paketi/alu-konzerviranje-seminarski.json" with { type: "json" };
import aluNoviMedijiDiplomski from "./paketi/alu-novi-mediji-diplomski.json" with { type: "json" };
import aluSlikarstvoDiplomski from "./paketi/alu-slikarstvo-diplomski.json" with { type: "json" };
import apuriDiplomski from "./paketi/apuri-diplomski.json" with { type: "json" };
import apuriZavrsni from "./paketi/apuri-zavrsni.json" with { type: "json" };
import arcaIkmpSeminarski from "./paketi/arca-ikmp-seminarski.json" with { type: "json" };
import arcaZavrsni from "./paketi/arca-zavrsni.json" with { type: "json" };
import arhDiplomski from "./paketi/arh-diplomski.json" with { type: "json" };
import arhDoktorski from "./paketi/arh-doktorski.json" with { type: "json" };
import aspiraDiplomski from "./paketi/aspira-diplomski.json" with { type: "json" };
import aspiraDiplomskiEn from "./paketi/aspira-diplomski-en.json" with { type: "json" };
import aspiraZavrsni from "./paketi/aspira-zavrsni.json" with { type: "json" };
import aspiraZavrsniEn from "./paketi/aspira-zavrsni-en.json" with { type: "json" };
import bakDiplomski from "./paketi/bak-diplomski.json" with { type: "json" };
import bakZavrsni from "./paketi/bak-zavrsni.json" with { type: "json" };
import biolosDiplomski from "./paketi/biolos-diplomski.json" with { type: "json" };
import biolosZavrsni from "./paketi/biolos-zavrsni.json" with { type: "json" };
import biotechDiplomski from "./paketi/biotech-diplomski.json" with { type: "json" };
import biotechDoktorski from "./paketi/biotech-doktorski.json" with { type: "json" };
import biotechZavrsni from "./paketi/biotech-zavrsni.json" with { type: "json" };
import cpsEkoinzenjerstvoSpecijalisticki from "./paketi/cps-ekoinzenjerstvo-specijalisticki.json" with { type: "json" };
import dizajnDiplomski from "./paketi/dizajn-diplomski.json" with { type: "json" };
import effectusDiplomski from "./paketi/effectus-diplomski.json" with { type: "json" };
import effectusSeminarski from "./paketi/effectus-seminarski.json" with { type: "json" };
import effectusZavrsni from "./paketi/effectus-zavrsni.json" with { type: "json" };
import efosDiplomski from "./paketi/efos-diplomski.json" with { type: "json" };
import efosDoktorski from "./paketi/efos-doktorski.json" with { type: "json" };
import efosOpciAkademskiRad from "./paketi/efos-opci-akademski-rad.json" with { type: "json" };
import efosSeminarski from "./paketi/efos-seminarski.json" with { type: "json" };
import efosSpecijalisticki from "./paketi/efos-specijalisticki.json" with { type: "json" };
import efosZavrsni from "./paketi/efos-zavrsni.json" with { type: "json" };
import efriDiplomski from "./paketi/efri-diplomski.json" with { type: "json" };
import efriDoktorski from "./paketi/efri-doktorski.json" with { type: "json" };
import efriSpecijalisticki from "./paketi/efri-specijalisticki.json" with { type: "json" };
import efriZavrsni from "./paketi/efri-zavrsni.json" with { type: "json" };
import efstDiplomski from "./paketi/efst-diplomski.json" with { type: "json" };
import efstDoktorski from "./paketi/efst-doktorski.json" with { type: "json" };
import efstOpciAkademskiRad from "./paketi/efst-opci-akademski-rad.json" with { type: "json" };
import efstSeminarski from "./paketi/efst-seminarski.json" with { type: "json" };
import efstSpecijalisticki from "./paketi/efst-specijalisticki.json" with { type: "json" };
import efstZavrsni from "./paketi/efst-zavrsni.json" with { type: "json" };
import efzgDiplomski from "./paketi/efzg-diplomski.json" with { type: "json" };
import efzgDoktorski from "./paketi/efzg-doktorski.json" with { type: "json" };
import efzgIntegriraniDiplomski from "./paketi/efzg-integrirani-diplomski.json" with { type: "json" };
import efzgIntegriraniSeminarski from "./paketi/efzg-integrirani-seminarski.json" with { type: "json" };
import efzgSeminarski from "./paketi/efzg-seminarski.json" with { type: "json" };
import efzgSpecijalisticki from "./paketi/efzg-specijalisticki.json" with { type: "json" };
import efzgStrucniRacunovodstvo from "./paketi/efzg-strucni-racunovodstvo.json" with { type: "json" };
import efzgZavrsni from "./paketi/efzg-zavrsni.json" with { type: "json" };
import erfDiplomski from "./paketi/erf-diplomski.json" with { type: "json" };
import erfDoktorski from "./paketi/erf-doktorski.json" with { type: "json" };
import evtosDiplomski from "./paketi/evtos-diplomski.json" with { type: "json" };
import evtosZavrsni from "./paketi/evtos-zavrsni.json" with { type: "json" };
import fazosDiplomski from "./paketi/fazos-diplomski.json" with { type: "json" };
import fazosDoktorski from "./paketi/fazos-doktorski.json" with { type: "json" };
import fazosZavrsni from "./paketi/fazos-zavrsni.json" with { type: "json" };
import fbfDoktorski from "./paketi/fbf-doktorski.json" with { type: "json" };
import fbfSpecijalisticki from "./paketi/fbf-specijalisticki.json" with { type: "json" };
import fdmriDiplomski from "./paketi/fdmri-diplomski.json" with { type: "json" };
import fdmriZavrsni from "./paketi/fdmri-zavrsni.json" with { type: "json" };
import fdmzDiplomski from "./paketi/fdmz-diplomski.json" with { type: "json" };
import ferDiplomski from "./paketi/fer-diplomski.json" with { type: "json" };
import ferDoktorski from "./paketi/fer-doktorski.json" with { type: "json" };
import ferSeminarski from "./paketi/fer-seminarski.json" with { type: "json" };
import ferZavrsni from "./paketi/fer-zavrsni.json" with { type: "json" };
import feritDiplomski from "./paketi/ferit-diplomski.json" with { type: "json" };
import feritDoktorski from "./paketi/ferit-doktorski.json" with { type: "json" };
import feritZavrsni from "./paketi/ferit-zavrsni.json" with { type: "json" };
import fesbDiplomski from "./paketi/fesb-diplomski.json" with { type: "json" };
import fesbZavrsni from "./paketi/fesb-zavrsni.json" with { type: "json" };
import fetpuDiplomski from "./paketi/fetpu-diplomski.json" with { type: "json" };
import fetpuSeminarski from "./paketi/fetpu-seminarski.json" with { type: "json" };
import fetpuZavrsni from "./paketi/fetpu-zavrsni.json" with { type: "json" };
import ffosDiplomski from "./paketi/ffos-diplomski.json" with { type: "json" };
import ffosGermanistikaDiplomski from "./paketi/ffos-germanistika-diplomski.json" with { type: "json" };
import ffosGermanistikaZavrsni from "./paketi/ffos-germanistika-zavrsni.json" with { type: "json" };
import ffosInformatologijaDiplomski from "./paketi/ffos-informatologija-diplomski.json" with { type: "json" };
import ffosInformatologijaSeminarski from "./paketi/ffos-informatologija-seminarski.json" with { type: "json" };
import ffosInformatologijaZavrsni from "./paketi/ffos-informatologija-zavrsni.json" with { type: "json" };
import ffosJezikoslovljeDoktorski from "./paketi/ffos-jezikoslovlje-doktorski.json" with { type: "json" };
import ffosKnjizevnostDoktorski from "./paketi/ffos-knjizevnost-doktorski.json" with { type: "json" };
import ffosPedagogijaDoktorski from "./paketi/ffos-pedagogija-doktorski.json" with { type: "json" };
import ffosPovijestDiplomski from "./paketi/ffos-povijest-diplomski.json" with { type: "json" };
import ffosPovijestZavrsni from "./paketi/ffos-povijest-zavrsni.json" with { type: "json" };
import ffosPsihologijaDiplomski from "./paketi/ffos-psihologija-diplomski.json" with { type: "json" };
import ffosPsihologijaZavrsni from "./paketi/ffos-psihologija-zavrsni.json" with { type: "json" };
import ffosZavrsni from "./paketi/ffos-zavrsni.json" with { type: "json" };
import ffpuDiplomski from "./paketi/ffpu-diplomski.json" with { type: "json" };
import ffpuZavrsni from "./paketi/ffpu-zavrsni.json" with { type: "json" };
import ffriDiplomski from "./paketi/ffri-diplomski.json" with { type: "json" };
import ffriDoktorski from "./paketi/ffri-doktorski.json" with { type: "json" };
import ffriGermanistikaDiplomski from "./paketi/ffri-germanistika-diplomski.json" with { type: "json" };
import ffriGermanistikaSeminarski from "./paketi/ffri-germanistika-seminarski.json" with { type: "json" };
import ffriGermanistikaZavrsni from "./paketi/ffri-germanistika-zavrsni.json" with { type: "json" };
import ffriKroatistikaZavrsni from "./paketi/ffri-kroatistika-zavrsni.json" with { type: "json" };
import ffriKulturalniDiplomski from "./paketi/ffri-kulturalni-diplomski.json" with { type: "json" };
import ffriPedagogijaSeminarski from "./paketi/ffri-pedagogija-seminarski.json" with { type: "json" };
import ffriPovumDiplomski from "./paketi/ffri-povum-diplomski.json" with { type: "json" };
import ffriPovumZavrsni from "./paketi/ffri-povum-zavrsni.json" with { type: "json" };
import ffriPsihologijaDiplomski from "./paketi/ffri-psihologija-diplomski.json" with { type: "json" };
import ffriZavrsni from "./paketi/ffri-zavrsni.json" with { type: "json" };
import ffrzBakalaureatski from "./paketi/ffrz-bakalaureatski.json" with { type: "json" };
import ffrzDiplomski from "./paketi/ffrz-diplomski.json" with { type: "json" };
import ffrzDoktorski from "./paketi/ffrz-doktorski.json" with { type: "json" };
import ffstDiplomski from "./paketi/ffst-diplomski.json" with { type: "json" };
import ffstZavrsni from "./paketi/ffst-zavrsni.json" with { type: "json" };
import ffzgArheologijaGraduate from "./paketi/ffzg-arheologija-graduate.json" with { type: "json" };
import ffzgArheologijaSeminarski from "./paketi/ffzg-arheologija-seminarski.json" with { type: "json" };
import ffzgDoktorski from "./paketi/ffzg-doktorski.json" with { type: "json" };
import ffzgEtnologijaGraduate from "./paketi/ffzg-etnologija-graduate.json" with { type: "json" };
import ffzgEtnologijaSeminarski from "./paketi/ffzg-etnologija-seminarski.json" with { type: "json" };
import ffzgFilozofijaDiplomski from "./paketi/ffzg-filozofija-diplomski.json" with { type: "json" };
import ffzgInformacijskeZavrsni from "./paketi/ffzg-informacijske-zavrsni.json" with { type: "json" };
import ffzgKroatistikaGraduate from "./paketi/ffzg-kroatistika-graduate.json" with { type: "json" };
import ffzgLingvistikaDiplomski from "./paketi/ffzg-lingvistika-diplomski.json" with { type: "json" };
import ffzgPedagogijaGraduate from "./paketi/ffzg-pedagogija-graduate.json" with { type: "json" };
import ffzgPovijestUmjetnostiDiplomski from "./paketi/ffzg-povijest-umjetnosti-diplomski.json" with { type: "json" };
import ffzgPsihologijaDiplomski from "./paketi/ffzg-psihologija-diplomski.json" with { type: "json" };
import ffzgSkandinavistikaSeminarski from "./paketi/ffzg-skandinavistika-seminarski.json" with { type: "json" };
import ffzgSociologijaDiplomski from "./paketi/ffzg-sociologija-diplomski.json" with { type: "json" };
import ffzgSvedskiZavrsni from "./paketi/ffzg-svedski-zavrsni.json" with { type: "json" };
import fgagDiplomski from "./paketi/fgag-diplomski.json" with { type: "json" };
import fgagDoktorski from "./paketi/fgag-doktorski.json" with { type: "json" };
import fgagZavrsni from "./paketi/fgag-zavrsni.json" with { type: "json" };
import fhsDiplomski from "./paketi/fhs-diplomski.json" with { type: "json" };
import fhsDoktorski from "./paketi/fhs-doktorski.json" with { type: "json" };
import fhsPovijestSeminarski from "./paketi/fhs-povijest-seminarski.json" with { type: "json" };
import fhsZavrsni from "./paketi/fhs-zavrsni.json" with { type: "json" };
import fipuDiplomski from "./paketi/fipu-diplomski.json" with { type: "json" };
import fipuZavrsni from "./paketi/fipu-zavrsni.json" with { type: "json" };
import fizosDiplomski from "./paketi/fizos-diplomski.json" with { type: "json" };
import fizosZavrsni from "./paketi/fizos-zavrsni.json" with { type: "json" };
import fizriDiplomski from "./paketi/fizri-diplomski.json" with { type: "json" };
import fizriDoktorski from "./paketi/fizri-doktorski.json" with { type: "json" };
import fizriZavrsni from "./paketi/fizri-zavrsni.json" with { type: "json" };
import fkitDiplomski from "./paketi/fkit-diplomski.json" with { type: "json" };
import fkitDoktorski from "./paketi/fkit-doktorski.json" with { type: "json" };
import fkitZavrsni from "./paketi/fkit-zavrsni.json" with { type: "json" };
import fmtuDiplomski from "./paketi/fmtu-diplomski.json" with { type: "json" };
import fmtuDoktorski from "./paketi/fmtu-doktorski.json" with { type: "json" };
import fmtuZavrsni from "./paketi/fmtu-zavrsni.json" with { type: "json" };
import foiDiplomski from "./paketi/foi-diplomski.json" with { type: "json" };
import foiZavrsni from "./paketi/foi-zavrsni.json" with { type: "json" };
import foozosDiplomski from "./paketi/foozos-diplomski.json" with { type: "json" };
import foozosDoktorski from "./paketi/foozos-doktorski.json" with { type: "json" };
import foozosVuoouSpecijalisticki from "./paketi/foozos-vuoou-specijalisticki.json" with { type: "json" };
import foozosZavrsni from "./paketi/foozos-zavrsni.json" with { type: "json" };
import foozpuDiplomski from "./paketi/foozpu-diplomski.json" with { type: "json" };
import foozpuSeminarski from "./paketi/foozpu-seminarski.json" with { type: "json" };
import foozpuZavrsni from "./paketi/foozpu-zavrsni.json" with { type: "json" };
import forenzikaDiplomski from "./paketi/forenzika-diplomski.json" with { type: "json" };
import fpzDiplomski from "./paketi/fpz-diplomski.json" with { type: "json" };
import fpzDoktorski from "./paketi/fpz-doktorski.json" with { type: "json" };
import fpzZavrsni from "./paketi/fpz-zavrsni.json" with { type: "json" };
import fpzgDoktorskiPolitologija from "./paketi/fpzg-doktorski-politologija.json" with { type: "json" };
import fpzgMesMasterThesis from "./paketi/fpzg-mes-master-thesis.json" with { type: "json" };
import fpzgNacionalnaSigurnostDiplomski from "./paketi/fpzg-nacionalna-sigurnost-diplomski.json" with { type: "json" };
import fpzgNovinarstvoDiplomski from "./paketi/fpzg-novinarstvo-diplomski.json" with { type: "json" };
import fpzgNovinarstvoZavrsniAv from "./paketi/fpzg-novinarstvo-zavrsni-av.json" with { type: "json" };
import fpzgNovinarstvoZavrsniTekst from "./paketi/fpzg-novinarstvo-zavrsni-tekst.json" with { type: "json" };
import fpzgOpciAkademskiRad from "./paketi/fpzg-opci-akademski-rad.json" with { type: "json" };
import fpzgPolitologijaDiplomski from "./paketi/fpzg-politologija-diplomski.json" with { type: "json" };
import fpzgPolitologijaZavrsni from "./paketi/fpzg-politologija-zavrsni.json" with { type: "json" };
import fpzgSpecijalistickiOdnosiSJavnoscu from "./paketi/fpzg-specijalisticki-odnosi-s-javnoscu.json" with { type: "json" };
import fpzgSpecijalistickiPrilagodbaEu from "./paketi/fpzg-specijalisticki-prilagodba-eu.json" with { type: "json" };
import fpzgSpecijalistickiSigurnosnaPolitikaRh from "./paketi/fpzg-specijalisticki-sigurnosna-politika-rh.json" with { type: "json" };
import fpzgSpecijalistickiVanjskaPolitikaDiplomacija from "./paketi/fpzg-specijalisticki-vanjska-politika-diplomacija.json" with { type: "json" };
import fpzpuDiplomski from "./paketi/fpzpu-diplomski.json" with { type: "json" };
import fpzpuZavrsni from "./paketi/fpzpu-zavrsni.json" with { type: "json" };
import fsbDiplomski from "./paketi/fsb-diplomski.json" with { type: "json" };
import fsbDoktorski from "./paketi/fsb-doktorski.json" with { type: "json" };
import fsbOpciAkademskiRad from "./paketi/fsb-opci-akademski-rad.json" with { type: "json" };
import fsbPolimeriSeminarski from "./paketi/fsb-polimeri-seminarski.json" with { type: "json" };
import fsbSpecijalisticki from "./paketi/fsb-specijalisticki.json" with { type: "json" };
import fsbZavrsni from "./paketi/fsb-zavrsni.json" with { type: "json" };
import ftrrDiplomski from "./paketi/ftrr-diplomski.json" with { type: "json" };
import ftrrSeminarski from "./paketi/ftrr-seminarski.json" with { type: "json" };
import ftrrZavrsni from "./paketi/ftrr-zavrsni.json" with { type: "json" };
import fzsriDiplomski from "./paketi/fzsri-diplomski.json" with { type: "json" };
import fzsriZavrsni from "./paketi/fzsri-zavrsni.json" with { type: "json" };
import geofDiplomski from "./paketi/geof-diplomski.json" with { type: "json" };
import geofDoktorski from "./paketi/geof-doktorski.json" with { type: "json" };
import geotehDiplomski from "./paketi/geoteh-diplomski.json" with { type: "json" };
import geotehDoktorski from "./paketi/geoteh-doktorski.json" with { type: "json" };
import geotehZavrsni from "./paketi/geoteh-zavrsni.json" with { type: "json" };
import gradDiplomski from "./paketi/grad-diplomski.json" with { type: "json" };
import gradDoktorski from "./paketi/grad-doktorski.json" with { type: "json" };
import gradSpecijalisticki from "./paketi/grad-specijalisticki.json" with { type: "json" };
import gradZavrsni from "./paketi/grad-zavrsni.json" with { type: "json" };
import gradriDiplomski from "./paketi/gradri-diplomski.json" with { type: "json" };
import gradriDoktorski from "./paketi/gradri-doktorski.json" with { type: "json" };
import gradriZavrsni from "./paketi/gradri-zavrsni.json" with { type: "json" };
import grafosDiplomski from "./paketi/grafos-diplomski.json" with { type: "json" };
import grafosZavrsni from "./paketi/grafos-zavrsni.json" with { type: "json" };
import grfDiplomski from "./paketi/grf-diplomski.json" with { type: "json" };
import grfDoktorski from "./paketi/grf-doktorski.json" with { type: "json" };
import grfZavrsni from "./paketi/grf-zavrsni.json" with { type: "json" };
import hksDiplomski from "./paketi/hks-diplomski.json" with { type: "json" };
import hksMedicinskiSpecijalisticki from "./paketi/hks-medicinski-specijalisticki.json" with { type: "json" };
import infDiplomski from "./paketi/inf-diplomski.json" with { type: "json" };
import infDoktorski from "./paketi/inf-doktorski.json" with { type: "json" };
import infZavrsni from "./paketi/inf-zavrsni.json" with { type: "json" };
import ivDiplomski from "./paketi/iv-diplomski.json" with { type: "json" };
import ivZavrsni from "./paketi/iv-zavrsni.json" with { type: "json" };
import kbfDiplomski from "./paketi/kbf-diplomski.json" with { type: "json" };
import kbfDoktorski from "./paketi/kbf-doktorski.json" with { type: "json" };
import kbfZavrsni from "./paketi/kbf-zavrsni.json" with { type: "json" };
import kbfdjDiplomski from "./paketi/kbfdj-diplomski.json" with { type: "json" };
import kbfstDiplomski from "./paketi/kbfst-diplomski.json" with { type: "json" };
import kbfstDoktorski from "./paketi/kbfst-doktorski.json" with { type: "json" };
import kbfstZavrsni from "./paketi/kbfst-zavrsni.json" with { type: "json" };
import kemosDiplomski from "./paketi/kemos-diplomski.json" with { type: "json" };
import kemosZavrsni from "./paketi/kemos-zavrsni.json" with { type: "json" };
import kifDiplomski from "./paketi/kif-diplomski.json" with { type: "json" };
import kifDoktorski from "./paketi/kif-doktorski.json" with { type: "json" };
import kifSpecijalisticki from "./paketi/kif-specijalisticki.json" with { type: "json" };
import kifosDiplomski from "./paketi/kifos-diplomski.json" with { type: "json" };
import kifosZavrsni from "./paketi/kifos-zavrsni.json" with { type: "json" };
import kifstDiplomski from "./paketi/kifst-diplomski.json" with { type: "json" };
import kifstDoktorski from "./paketi/kifst-doktorski.json" with { type: "json" };
import kifstZavrsni from "./paketi/kifst-zavrsni.json" with { type: "json" };
import ktfstDiplomski from "./paketi/ktfst-diplomski.json" with { type: "json" };
import ktfstDoktorski from "./paketi/ktfst-doktorski.json" with { type: "json" };
import ktfstZavrsni from "./paketi/ktfst-zavrsni.json" with { type: "json" };
import libertasDiplomski from "./paketi/libertas-diplomski.json" with { type: "json" };
import libertasDiplomskiEn from "./paketi/libertas-diplomski-en.json" with { type: "json" };
import libertasSeminarski from "./paketi/libertas-seminarski.json" with { type: "json" };
import libertasZavrsni from "./paketi/libertas-zavrsni.json" with { type: "json" };
import libertasZavrsniEn from "./paketi/libertas-zavrsni-en.json" with { type: "json" };
import logriDiplomski from "./paketi/logri-diplomski.json" with { type: "json" };
import logriSeminarski from "./paketi/logri-seminarski.json" with { type: "json" };
import mapuGlazbenaPedagogijaDiplomski from "./paketi/mapu-glazbena-pedagogija-diplomski.json" with { type: "json" };
import mapuGlazbenaPedagogijaZavrsni from "./paketi/mapu-glazbena-pedagogija-zavrsni.json" with { type: "json" };
import mathUniriDiplomski from "./paketi/math-uniri-diplomski.json" with { type: "json" };
import mathUniriDiplomskiEn from "./paketi/math-uniri-diplomski-en.json" with { type: "json" };
import mathUniriZavrsni from "./paketi/math-uniri-zavrsni.json" with { type: "json" };
import mathosDiplomski from "./paketi/mathos-diplomski.json" with { type: "json" };
import mathosZavrsni from "./paketi/mathos-zavrsni.json" with { type: "json" };
import medriDoktorski from "./paketi/medri-doktorski.json" with { type: "json" };
import medriFarmacijaDiplomski from "./paketi/medri-farmacija-diplomski.json" with { type: "json" };
import medriMedicinaDiplomski from "./paketi/medri-medicina-diplomski.json" with { type: "json" };
import medriMenadzmentZdravstvoSpecijalisticki from "./paketi/medri-menadzment-zdravstvo-specijalisticki.json" with { type: "json" };
import medriMldZavrsni from "./paketi/medri-mld-zavrsni.json" with { type: "json" };
import medriPromocijaZdravljaSpecijalisticki from "./paketi/medri-promocija-zdravlja-specijalisticki.json" with { type: "json" };
import medriPsihijatrijaSpecijalisticki from "./paketi/medri-psihijatrija-specijalisticki.json" with { type: "json" };
import medriSanitarnoDiplomski from "./paketi/medri-sanitarno-diplomski.json" with { type: "json" };
import mefDiplomski from "./paketi/mef-diplomski.json" with { type: "json" };
import mefDoktorski from "./paketi/mef-doktorski.json" with { type: "json" };
import mefosDiplomski from "./paketi/mefos-diplomski.json" with { type: "json" };
import mefosZavrsni from "./paketi/mefos-zavrsni.json" with { type: "json" };
import mefstDiplomski from "./paketi/mefst-diplomski.json" with { type: "json" };
import mefstDoktorski from "./paketi/mefst-doktorski.json" with { type: "json" };
import mefstTribeDoktorski from "./paketi/mefst-tribe-doktorski.json" with { type: "json" };
import mevDiplomski from "./paketi/mev-diplomski.json" with { type: "json" };
import mevZavrsni from "./paketi/mev-zavrsni.json" with { type: "json" };
import mevZavrsniDrustveni from "./paketi/mev-zavrsni-drustveni.json" with { type: "json" };
import mfpuDiplomski from "./paketi/mfpu-diplomski.json" with { type: "json" };
import moreDiplomski from "./paketi/more-diplomski.json" with { type: "json" };
import moreZavrsni from "./paketi/more-zavrsni.json" with { type: "json" };
import muzaDiplomski from "./paketi/muza-diplomski.json" with { type: "json" };
import muzaDoktorski from "./paketi/muza-doktorski.json" with { type: "json" };
import mviDiplomski from "./paketi/mvi-diplomski.json" with { type: "json" };
import mviPrijediplomski from "./paketi/mvi-prijediplomski.json" with { type: "json" };
import mviSeminarski from "./paketi/mvi-seminarski.json" with { type: "json" };
import ossDiplomski from "./paketi/oss-diplomski.json" with { type: "json" };
import ossSpecijalisticki from "./paketi/oss-specijalisticki.json" with { type: "json" };
import ossZavrsni from "./paketi/oss-zavrsni.json" with { type: "json" };
import ozsDiplomski from "./paketi/ozs-diplomski.json" with { type: "json" };
import ozsZavrsni from "./paketi/ozs-zavrsni.json" with { type: "json" };
import parDiplomski from "./paketi/par-diplomski.json" with { type: "json" };
import parZavrsni from "./paketi/par-zavrsni.json" with { type: "json" };
import pbfDiplomski from "./paketi/pbf-diplomski.json" with { type: "json" };
import pbfDoktorski from "./paketi/pbf-doktorski.json" with { type: "json" };
import pbfZavrsni from "./paketi/pbf-zavrsni.json" with { type: "json" };
import pfriDiplomski from "./paketi/pfri-diplomski.json" with { type: "json" };
import pfriDoktorski from "./paketi/pfri-doktorski.json" with { type: "json" };
import pfriSeminarski from "./paketi/pfri-seminarski.json" with { type: "json" };
import pfriZavrsni from "./paketi/pfri-zavrsni.json" with { type: "json" };
import pfstDiplomski from "./paketi/pfst-diplomski.json" with { type: "json" };
import pfstZavrsni from "./paketi/pfst-zavrsni.json" with { type: "json" };
import pmfBiologijaGraduate from "./paketi/pmf-biologija-graduate.json" with { type: "json" };
import pmfBiologijaZavrsni from "./paketi/pmf-biologija-zavrsni.json" with { type: "json" };
import pmfDoktorski from "./paketi/pmf-doktorski.json" with { type: "json" };
import pmfFizikaGraduate from "./paketi/pmf-fizika-graduate.json" with { type: "json" };
import pmfGeofizikaGraduate from "./paketi/pmf-geofizika-graduate.json" with { type: "json" };
import pmfGeografijaDiplomski from "./paketi/pmf-geografija-diplomski.json" with { type: "json" };
import pmfGeologijaGraduate from "./paketi/pmf-geologija-graduate.json" with { type: "json" };
import pmfGeologijaSeminarski from "./paketi/pmf-geologija-seminarski.json" with { type: "json" };
import pmfGeologijaZavrsni from "./paketi/pmf-geologija-zavrsni.json" with { type: "json" };
import pmfMatematikaGraduate from "./paketi/pmf-matematika-graduate.json" with { type: "json" };
import pmfstDiplomski from "./paketi/pmfst-diplomski.json" with { type: "json" };
import pmfstZavrsni from "./paketi/pmfst-zavrsni.json" with { type: "json" };
import pravoDoktorskiPravneZnanosti from "./paketi/pravo-doktorski-pravne-znanosti.json" with { type: "json" };
import pravoIntegriraniDiplomski from "./paketi/pravo-integrirani-diplomski.json" with { type: "json" };
import pravoJavnaUpravaDiplomski from "./paketi/pravo-javna-uprava-diplomski.json" with { type: "json" };
import pravoJavnaUpravaPrijediplomski from "./paketi/pravo-javna-uprava-prijediplomski.json" with { type: "json" };
import pravoOpciPravniAkademskiRad from "./paketi/pravo-opci-pravni-akademski-rad.json" with { type: "json" };
import pravoPorezniPrijediplomski from "./paketi/pravo-porezni-prijediplomski.json" with { type: "json" };
import pravoSocijalnaPolitikaDiplomski from "./paketi/pravo-socijalna-politika-diplomski.json" with { type: "json" };
import pravoSocijalneDjelatnostiDoktorski from "./paketi/pravo-socijalne-djelatnosti-doktorski.json" with { type: "json" };
import pravoSocijalneDjelatnostiSpecijalisticki from "./paketi/pravo-socijalne-djelatnosti-specijalisticki.json" with { type: "json" };
import pravoSocijalniOpciAkademskiRad from "./paketi/pravo-socijalni-opci-akademski-rad.json" with { type: "json" };
import pravoSocijalniRadDiplomski from "./paketi/pravo-socijalni-rad-diplomski.json" with { type: "json" };
import pravoSocijalniRadZavrsni from "./paketi/pravo-socijalni-rad-zavrsni.json" with { type: "json" };
import pravoSpecijalistickiPravniOpci from "./paketi/pravo-specijalisticki-pravni-opci.json" with { type: "json" };
import pravosDiplomski from "./paketi/pravos-diplomski.json" with { type: "json" };
import pravosDoktorski from "./paketi/pravos-doktorski.json" with { type: "json" };
import pravosRadnoPravoSeminarski from "./paketi/pravos-radno-pravo-seminarski.json" with { type: "json" };
import pravosZavrsni from "./paketi/pravos-zavrsni.json" with { type: "json" };
import pravriDiplomski from "./paketi/pravri-diplomski.json" with { type: "json" };
import pravriDoktorski from "./paketi/pravri-doktorski.json" with { type: "json" };
import pravriOpciAkademskiRad from "./paketi/pravri-opci-akademski-rad.json" with { type: "json" };
import pravriSpecijalisticki from "./paketi/pravri-specijalisticki.json" with { type: "json" };
import pravriZavrsni from "./paketi/pravri-zavrsni.json" with { type: "json" };
import ptfosDiplomski from "./paketi/ptfos-diplomski.json" with { type: "json" };
import ptfosZavrsni from "./paketi/ptfos-zavrsni.json" with { type: "json" };
import pvzgSpecijalisticki from "./paketi/pvzg-specijalisticki.json" with { type: "json" };
import pvzgZavrsni from "./paketi/pvzg-zavrsni.json" with { type: "json" };
import radnoSocijalnoPravo from "./paketi/radno-socijalno-pravo.json" with { type: "json" };
import rgnfDiplomski from "./paketi/rgnf-diplomski.json" with { type: "json" };
import rgnfDoktorski from "./paketi/rgnf-doktorski.json" with { type: "json" };
import rgnfZavrsni from "./paketi/rgnf-zavrsni.json" with { type: "json" };
import ritehDiplomski from "./paketi/riteh-diplomski.json" with { type: "json" };
import ritehDoktorski from "./paketi/riteh-doktorski.json" with { type: "json" };
import ritehZavrsni from "./paketi/riteh-zavrsni.json" with { type: "json" };
import rrifSeminarski from "./paketi/rrif-seminarski.json" with { type: "json" };
import rrifSpecijalistickiSeminarski from "./paketi/rrif-specijalisticki-seminarski.json" with { type: "json" };
import rrifZavrsni from "./paketi/rrif-zavrsni.json" with { type: "json" };
import securusZavrsni from "./paketi/securus-zavrsni.json" with { type: "json" };
import sfzgDiplomski from "./paketi/sfzg-diplomski.json" with { type: "json" };
import sfzgDoktorski from "./paketi/sfzg-doktorski.json" with { type: "json" };
import simetZavrsni from "./paketi/simet-zavrsni.json" with { type: "json" };
import sociologija from "./paketi/sociologija.json" with { type: "json" };
import soisFtVojnoInzenjerstvoDiplomski from "./paketi/sois-ft-vojno-inzenjerstvo-diplomski.json" with { type: "json" };
import soisFtVojnoInzenjerstvoZavrsni from "./paketi/sois-ft-vojno-inzenjerstvo-zavrsni.json" with { type: "json" };
import soisFtVojnoPomorstvoDiplomski from "./paketi/sois-ft-vojno-pomorstvo-diplomski.json" with { type: "json" };
import soisFtVojnoVodjenjeDiplomski from "./paketi/sois-ft-vojno-vodjenje-diplomski.json" with { type: "json" };
import soisFtVojnoVodjenjeZavrsni from "./paketi/sois-ft-vojno-vodjenje-zavrsni.json" with { type: "json" };
import sumfakDiplomski from "./paketi/sumfak-diplomski.json" with { type: "json" };
import sumfakDoktorski from "./paketi/sumfak-doktorski.json" with { type: "json" };
import sumfakZavrsni from "./paketi/sumfak-zavrsni.json" with { type: "json" };
import tfpuDiplomski from "./paketi/tfpu-diplomski.json" with { type: "json" };
import tfpuZavrsni from "./paketi/tfpu-zavrsni.json" with { type: "json" };
import trgovackoPravo from "./paketi/trgovacko-pravo.json" with { type: "json" };
import ttfDiplomski from "./paketi/ttf-diplomski.json" with { type: "json" };
import ttfDizajnDiplomski from "./paketi/ttf-dizajn-diplomski.json" with { type: "json" };
import ttfDizajnZavrsni from "./paketi/ttf-dizajn-zavrsni.json" with { type: "json" };
import ttfDoktorski from "./paketi/ttf-doktorski.json" with { type: "json" };
import ttfZavrsni from "./paketi/ttf-zavrsni.json" with { type: "json" };
import tvzDiplomski from "./paketi/tvz-diplomski.json" with { type: "json" };
import tvzZavrsni from "./paketi/tvz-zavrsni.json" with { type: "json" };
import uaosDiplomski from "./paketi/uaos-diplomski.json" with { type: "json" };
import uaosKmmSeminarski from "./paketi/uaos-kmm-seminarski.json" with { type: "json" };
import uaosOdnosiSJavnoscuSpecijalisticki from "./paketi/uaos-odnosi-s-javnoscu-specijalisticki.json" with { type: "json" };
import uaosZavrsni from "./paketi/uaos-zavrsni.json" with { type: "json" };
import ufriDiplomski from "./paketi/ufri-diplomski.json" with { type: "json" };
import ufriKatedraDruzstvenihSeminarski from "./paketi/ufri-katedra-druzstvenih-seminarski.json" with { type: "json" };
import ufzgDiplomski from "./paketi/ufzg-diplomski.json" with { type: "json" };
import ufzgDoktorski from "./paketi/ufzg-doktorski.json" with { type: "json" };
import ufzgZavrsni from "./paketi/ufzg-zavrsni.json" with { type: "json" };
import umasDiplomski from "./paketi/umas-diplomski.json" with { type: "json" };
import umasZavrsni from "./paketi/umas-zavrsni.json" with { type: "json" };
import uniduEkonomijaDiplomski from "./paketi/unidu-ekonomija-diplomski.json" with { type: "json" };
import uniduEkonomijaZavrsni from "./paketi/unidu-ekonomija-zavrsni.json" with { type: "json" };
import uniduElektroDiplomski from "./paketi/unidu-elektro-diplomski.json" with { type: "json" };
import uniduElektroZavrsni from "./paketi/unidu-elektro-zavrsni.json" with { type: "json" };
import uniduFeprSeminarski from "./paketi/unidu-fepr-seminarski.json" with { type: "json" };
import uniduKomunikologijaDiplomski from "./paketi/unidu-komunikologija-diplomski.json" with { type: "json" };
import uniduKomunikologijaZavrsni from "./paketi/unidu-komunikologija-zavrsni.json" with { type: "json" };
import uniduMarikulturaDiplomski from "./paketi/unidu-marikultura-diplomski.json" with { type: "json" };
import uniduPovijestZavrsni from "./paketi/unidu-povijest-zavrsni.json" with { type: "json" };
import uniduSestrinstvoZavrsni from "./paketi/unidu-sestrinstvo-zavrsni.json" with { type: "json" };
import uniduUmjetnostDiplomski from "./paketi/unidu-umjetnost-diplomski.json" with { type: "json" };
import uniduUmjetnostZavrsni from "./paketi/unidu-umjetnost-zavrsni.json" with { type: "json" };
import uninBiomedicinaDiplomski from "./paketi/unin-biomedicina-diplomski.json" with { type: "json" };
import uninBiomedicinaZavrsni from "./paketi/unin-biomedicina-zavrsni.json" with { type: "json" };
import uninDoktorski from "./paketi/unin-doktorski.json" with { type: "json" };
import uninDrustveniDiplomski from "./paketi/unin-drustveni-diplomski.json" with { type: "json" };
import uninDrustveniZavrsni from "./paketi/unin-drustveni-zavrsni.json" with { type: "json" };
import uninTehnickiDiplomski from "./paketi/unin-tehnicki-diplomski.json" with { type: "json" };
import uninTehnickiZavrsni from "./paketi/unin-tehnicki-zavrsni.json" with { type: "json" };
import unisbBthoDiplomski from "./paketi/unisb-btho-diplomski.json" with { type: "json" };
import unisbBthoZavrsni from "./paketi/unisb-btho-zavrsni.json" with { type: "json" };
import unisbOdhzDiplomski from "./paketi/unisb-odhz-diplomski.json" with { type: "json" };
import unisbOdhzZavrsni from "./paketi/unisb-odhz-zavrsni.json" with { type: "json" };
import unisbSfsbDiplomski from "./paketi/unisb-sfsb-diplomski.json" with { type: "json" };
import unisbSfsbZavrsni from "./paketi/unisb-sfsb-zavrsni.json" with { type: "json" };
import unisbTehoDiplomski from "./paketi/unisb-teho-diplomski.json" with { type: "json" };
import unisbTehoZavrsni from "./paketi/unisb-teho-zavrsni.json" with { type: "json" };
import unizdArheologijaDiplomski from "./paketi/unizd-arheologija-diplomski.json" with { type: "json" };
import unizdArheologijaZavrsni from "./paketi/unizd-arheologija-zavrsni.json" with { type: "json" };
import unizdEkologijaDiplomski from "./paketi/unizd-ekologija-diplomski.json" with { type: "json" };
import unizdEkologijaZavrsni from "./paketi/unizd-ekologija-zavrsni.json" with { type: "json" };
import unizdEtnologijaDiplomski from "./paketi/unizd-etnologija-diplomski.json" with { type: "json" };
import unizdFilozofijaDiplomski from "./paketi/unizd-filozofija-diplomski.json" with { type: "json" };
import unizdFilozofijaZavrsni from "./paketi/unizd-filozofija-zavrsni.json" with { type: "json" };
import unizdFrancuskiDiplomski from "./paketi/unizd-francuski-diplomski.json" with { type: "json" };
import unizdFrancuskiSeminarski from "./paketi/unizd-francuski-seminarski.json" with { type: "json" };
import unizdGeografijaDiplomski from "./paketi/unizd-geografija-diplomski.json" with { type: "json" };
import unizdGermanistikaDiplomski from "./paketi/unizd-germanistika-diplomski.json" with { type: "json" };
import unizdGermanistikaZavrsni from "./paketi/unizd-germanistika-zavrsni.json" with { type: "json" };
import unizdHispanistikaDiplomski from "./paketi/unizd-hispanistika-diplomski.json" with { type: "json" };
import unizdInformacijskeDiplomski from "./paketi/unizd-informacijske-diplomski.json" with { type: "json" };
import unizdInformacijskeZavrsni from "./paketi/unizd-informacijske-zavrsni.json" with { type: "json" };
import unizdKlasicnaFilologijaDiplomski from "./paketi/unizd-klasicna-filologija-diplomski.json" with { type: "json" };
import unizdKlasicnaFilologijaZavrsni from "./paketi/unizd-klasicna-filologija-zavrsni.json" with { type: "json" };
import unizdPedagogijaDiplomski from "./paketi/unizd-pedagogija-diplomski.json" with { type: "json" };
import unizdPomorskiDiplomski from "./paketi/unizd-pomorski-diplomski.json" with { type: "json" };
import unizdPomorskiZavrsni from "./paketi/unizd-pomorski-zavrsni.json" with { type: "json" };
import unizdPovijestDiplomski from "./paketi/unizd-povijest-diplomski.json" with { type: "json" };
import unizdPovijestUmjDiplomski from "./paketi/unizd-povijest-umj-diplomski.json" with { type: "json" };
import unizdPovijestUmjZavrsni from "./paketi/unizd-povijest-umj-zavrsni.json" with { type: "json" };
import unizdPovijestZavrsni from "./paketi/unizd-povijest-zavrsni.json" with { type: "json" };
import unizdPsihologijaDiplomski from "./paketi/unizd-psihologija-diplomski.json" with { type: "json" };
import unizdPsihologijaZavrsni from "./paketi/unizd-psihologija-zavrsni.json" with { type: "json" };
import unizdSociologijaDiplomski from "./paketi/unizd-sociologija-diplomski.json" with { type: "json" };
import unizdTalijanistikaDiplomski from "./paketi/unizd-talijanistika-diplomski.json" with { type: "json" };
import unizdTkoDiplomski from "./paketi/unizd-tko-diplomski.json" with { type: "json" };
import unizdTurizamDiplomski from "./paketi/unizd-turizam-diplomski.json" with { type: "json" };
import unizdTurizamZavrsni from "./paketi/unizd-turizam-zavrsni.json" with { type: "json" };
import unizdUciteljiDiplomski from "./paketi/unizd-ucitelji-diplomski.json" with { type: "json" };
import unizdZdravstvoDiplomski from "./paketi/unizd-zdravstvo-diplomski.json" with { type: "json" };
import unizdZdravstvoZavrsni from "./paketi/unizd-zdravstvo-zavrsni.json" with { type: "json" };
import vefDiplomski from "./paketi/vef-diplomski.json" with { type: "json" };
import vefDoktorski from "./paketi/vef-doktorski.json" with { type: "json" };
import vefSpecijalisticki from "./paketi/vef-specijalisticki.json" with { type: "json" };
import velekninDiplomski from "./paketi/veleknin-diplomski.json" with { type: "json" };
import velekninZavrsni from "./paketi/veleknin-zavrsni.json" with { type: "json" };
import veleriDiplomski from "./paketi/veleri-diplomski.json" with { type: "json" };
import veleriZavrsni from "./paketi/veleri-zavrsni.json" with { type: "json" };
import vevuDiplomski from "./paketi/vevu-diplomski.json" with { type: "json" };
import vevuFizioterapijaSeminarski from "./paketi/vevu-fizioterapija-seminarski.json" with { type: "json" };
import vevuZavrsni from "./paketi/vevu-zavrsni.json" with { type: "json" };
import vgukDiplomski from "./paketi/vguk-diplomski.json" with { type: "json" };
import vgukZavrsni from "./paketi/vguk-zavrsni.json" with { type: "json" };
import vhzkZavrsni from "./paketi/vhzk-zavrsni.json" with { type: "json" };
import vkjsDiplomski from "./paketi/vkjs-diplomski.json" with { type: "json" };
import vkjsSeminarski from "./paketi/vkjs-seminarski.json" with { type: "json" };
import vkjsZavrsni from "./paketi/vkjs-zavrsni.json" with { type: "json" };
import vntDiplomski from "./paketi/vnt-diplomski.json" with { type: "json" };
import vntSeminarski from "./paketi/vnt-seminarski.json" with { type: "json" };
import vntZavrsni from "./paketi/vnt-zavrsni.json" with { type: "json" };
import vsigDiplomski from "./paketi/vsig-diplomski.json" with { type: "json" };
import vsigZavrsni from "./paketi/vsig-zavrsni.json" with { type: "json" };
import vsiteDiplomski from "./paketi/vsite-diplomski.json" with { type: "json" };
import vsiteZavrsni from "./paketi/vsite-zavrsni.json" with { type: "json" };
import vssDiplomski from "./paketi/vss-diplomski.json" with { type: "json" };
import vssZavrsni from "./paketi/vss-zavrsni.json" with { type: "json" };
import vubDiplomski from "./paketi/vub-diplomski.json" with { type: "json" };
import vubSestrinstvoDiplomskiSeminarski from "./paketi/vub-sestrinstvo-diplomski-seminarski.json" with { type: "json" };
import vubSestrinstvoSeminarski from "./paketi/vub-sestrinstvo-seminarski.json" with { type: "json" };
import vubZavrsniSestrinstvo from "./paketi/vub-zavrsni-sestrinstvo.json" with { type: "json" };
import vubZavrsniTehnicki from "./paketi/vub-zavrsni-tehnicki.json" with { type: "json" };
import vukaLovstvoSeminarski from "./paketi/vuka-lovstvo-seminarski.json" with { type: "json" };
import vukaLovstvoZavrsni from "./paketi/vuka-lovstvo-zavrsni.json" with { type: "json" };
import vukaPoslovniDiplomski from "./paketi/vuka-poslovni-diplomski.json" with { type: "json" };
import vukaPoslovniOpciAkademskiRad from "./paketi/vuka-poslovni-opci-akademski-rad.json" with { type: "json" };
import vukaPoslovniSpecijalisticki from "./paketi/vuka-poslovni-specijalisticki.json" with { type: "json" };
import vukaPoslovniZavrsni from "./paketi/vuka-poslovni-zavrsni.json" with { type: "json" };
import vukaPrehrambenaZavrsni from "./paketi/vuka-prehrambena-zavrsni.json" with { type: "json" };
import vukaSigurnostDiplomski from "./paketi/vuka-sigurnost-diplomski.json" with { type: "json" };
import vukaSigurnostZavrsni from "./paketi/vuka-sigurnost-zavrsni.json" with { type: "json" };
import vukaStrojarskiDiplomski from "./paketi/vuka-strojarski-diplomski.json" with { type: "json" };
import vukaStrojarskiZavrsni from "./paketi/vuka-strojarski-zavrsni.json" with { type: "json" };
import vusDiplomski from "./paketi/vus-diplomski.json" with { type: "json" };
import vusZavrsni from "./paketi/vus-zavrsni.json" with { type: "json" };
import vuvDiplomski from "./paketi/vuv-diplomski.json" with { type: "json" };
import vuvSeminarski from "./paketi/vuv-seminarski.json" with { type: "json" };
import vuvZavrsni from "./paketi/vuv-zavrsni.json" with { type: "json" };
import vvgDiplomski from "./paketi/vvg-diplomski.json" with { type: "json" };
import vvgZavrsni from "./paketi/vvg-zavrsni.json" with { type: "json" };
import zsemDiplomski from "./paketi/zsem-diplomski.json" with { type: "json" };
import zsemZavrsni from "./paketi/zsem-zavrsni.json" with { type: "json" };
import zsemZavrsniEn from "./paketi/zsem-zavrsni-en.json" with { type: "json" };
import zvuSpecijalisticki from "./paketi/zvu-specijalisticki.json" with { type: "json" };
import zvuZavrsni from "./paketi/zvu-zavrsni.json" with { type: "json" };
import { parseLektaCatalog, type LektaCatalog, type LektaPackage } from "./package.ts";

/** The raw packages, by profile id; one line for each file in paketi/. */
export const LEKTA_PACKAGE_DATA: Readonly<Record<string, unknown>> = Object.freeze({
  "adu-dramaturgija-diplomski": aduDramaturgijaDiplomski,
  "adu-kazalisna-rezija-diplomski": aduKazalisnaRezijaDiplomski,
  "adu-montaza-diplomski": aduMontazaDiplomski,
  "adu-produkcija-diplomski": aduProdukcijaDiplomski,
  "adu-snimanje-diplomski": aduSnimanjeDiplomski,
  "agr-diplomski": agrDiplomski,
  "agr-doktorski": agrDoktorski,
  "agr-zavrsni": agrZavrsni,
  "algebra-bernays-seminarski": algebraBernaysSeminarski,
  "algebra-diplomski": algebraDiplomski,
  "algebra-diplomski-odnosi-s-javnoscu": algebraDiplomskiOdnosiSJavnoscu,
  "algebra-specijalisticki": algebraSpecijalisticki,
  "algebra-zavrsni": algebraZavrsni,
  "alu-diplomski": aluDiplomski,
  "alu-doktorski": aluDoktorski,
  "alu-grafika-diplomski": aluGrafikaDiplomski,
  "alu-kiparstvo-diplomski": aluKiparstvoDiplomski,
  "alu-konzerviranje-diplomski": aluKonzerviranjeDiplomski,
  "alu-konzerviranje-seminarski": aluKonzerviranjeSeminarski,
  "alu-novi-mediji-diplomski": aluNoviMedijiDiplomski,
  "alu-slikarstvo-diplomski": aluSlikarstvoDiplomski,
  "apuri-diplomski": apuriDiplomski,
  "apuri-zavrsni": apuriZavrsni,
  "arca-ikmp-seminarski": arcaIkmpSeminarski,
  "arca-zavrsni": arcaZavrsni,
  "arh-diplomski": arhDiplomski,
  "arh-doktorski": arhDoktorski,
  "aspira-diplomski": aspiraDiplomski,
  "aspira-diplomski-en": aspiraDiplomskiEn,
  "aspira-zavrsni": aspiraZavrsni,
  "aspira-zavrsni-en": aspiraZavrsniEn,
  "bak-diplomski": bakDiplomski,
  "bak-zavrsni": bakZavrsni,
  "biolos-diplomski": biolosDiplomski,
  "biolos-zavrsni": biolosZavrsni,
  "biotech-diplomski": biotechDiplomski,
  "biotech-doktorski": biotechDoktorski,
  "biotech-zavrsni": biotechZavrsni,
  "cps-ekoinzenjerstvo-specijalisticki": cpsEkoinzenjerstvoSpecijalisticki,
  "dizajn-diplomski": dizajnDiplomski,
  "effectus-diplomski": effectusDiplomski,
  "effectus-seminarski": effectusSeminarski,
  "effectus-zavrsni": effectusZavrsni,
  "efos-diplomski": efosDiplomski,
  "efos-doktorski": efosDoktorski,
  "efos-opci-akademski-rad": efosOpciAkademskiRad,
  "efos-seminarski": efosSeminarski,
  "efos-specijalisticki": efosSpecijalisticki,
  "efos-zavrsni": efosZavrsni,
  "efri-diplomski": efriDiplomski,
  "efri-doktorski": efriDoktorski,
  "efri-specijalisticki": efriSpecijalisticki,
  "efri-zavrsni": efriZavrsni,
  "efst-diplomski": efstDiplomski,
  "efst-doktorski": efstDoktorski,
  "efst-opci-akademski-rad": efstOpciAkademskiRad,
  "efst-seminarski": efstSeminarski,
  "efst-specijalisticki": efstSpecijalisticki,
  "efst-zavrsni": efstZavrsni,
  "efzg-diplomski": efzgDiplomski,
  "efzg-doktorski": efzgDoktorski,
  "efzg-integrirani-diplomski": efzgIntegriraniDiplomski,
  "efzg-integrirani-seminarski": efzgIntegriraniSeminarski,
  "efzg-seminarski": efzgSeminarski,
  "efzg-specijalisticki": efzgSpecijalisticki,
  "efzg-strucni-racunovodstvo": efzgStrucniRacunovodstvo,
  "efzg-zavrsni": efzgZavrsni,
  "erf-diplomski": erfDiplomski,
  "erf-doktorski": erfDoktorski,
  "evtos-diplomski": evtosDiplomski,
  "evtos-zavrsni": evtosZavrsni,
  "fazos-diplomski": fazosDiplomski,
  "fazos-doktorski": fazosDoktorski,
  "fazos-zavrsni": fazosZavrsni,
  "fbf-doktorski": fbfDoktorski,
  "fbf-specijalisticki": fbfSpecijalisticki,
  "fdmri-diplomski": fdmriDiplomski,
  "fdmri-zavrsni": fdmriZavrsni,
  "fdmz-diplomski": fdmzDiplomski,
  "fer-diplomski": ferDiplomski,
  "fer-doktorski": ferDoktorski,
  "fer-seminarski": ferSeminarski,
  "fer-zavrsni": ferZavrsni,
  "ferit-diplomski": feritDiplomski,
  "ferit-doktorski": feritDoktorski,
  "ferit-zavrsni": feritZavrsni,
  "fesb-diplomski": fesbDiplomski,
  "fesb-zavrsni": fesbZavrsni,
  "fetpu-diplomski": fetpuDiplomski,
  "fetpu-seminarski": fetpuSeminarski,
  "fetpu-zavrsni": fetpuZavrsni,
  "ffos-diplomski": ffosDiplomski,
  "ffos-germanistika-diplomski": ffosGermanistikaDiplomski,
  "ffos-germanistika-zavrsni": ffosGermanistikaZavrsni,
  "ffos-informatologija-diplomski": ffosInformatologijaDiplomski,
  "ffos-informatologija-seminarski": ffosInformatologijaSeminarski,
  "ffos-informatologija-zavrsni": ffosInformatologijaZavrsni,
  "ffos-jezikoslovlje-doktorski": ffosJezikoslovljeDoktorski,
  "ffos-knjizevnost-doktorski": ffosKnjizevnostDoktorski,
  "ffos-pedagogija-doktorski": ffosPedagogijaDoktorski,
  "ffos-povijest-diplomski": ffosPovijestDiplomski,
  "ffos-povijest-zavrsni": ffosPovijestZavrsni,
  "ffos-psihologija-diplomski": ffosPsihologijaDiplomski,
  "ffos-psihologija-zavrsni": ffosPsihologijaZavrsni,
  "ffos-zavrsni": ffosZavrsni,
  "ffpu-diplomski": ffpuDiplomski,
  "ffpu-zavrsni": ffpuZavrsni,
  "ffri-diplomski": ffriDiplomski,
  "ffri-doktorski": ffriDoktorski,
  "ffri-germanistika-diplomski": ffriGermanistikaDiplomski,
  "ffri-germanistika-seminarski": ffriGermanistikaSeminarski,
  "ffri-germanistika-zavrsni": ffriGermanistikaZavrsni,
  "ffri-kroatistika-zavrsni": ffriKroatistikaZavrsni,
  "ffri-kulturalni-diplomski": ffriKulturalniDiplomski,
  "ffri-pedagogija-seminarski": ffriPedagogijaSeminarski,
  "ffri-povum-diplomski": ffriPovumDiplomski,
  "ffri-povum-zavrsni": ffriPovumZavrsni,
  "ffri-psihologija-diplomski": ffriPsihologijaDiplomski,
  "ffri-zavrsni": ffriZavrsni,
  "ffrz-bakalaureatski": ffrzBakalaureatski,
  "ffrz-diplomski": ffrzDiplomski,
  "ffrz-doktorski": ffrzDoktorski,
  "ffst-diplomski": ffstDiplomski,
  "ffst-zavrsni": ffstZavrsni,
  "ffzg-arheologija-graduate": ffzgArheologijaGraduate,
  "ffzg-arheologija-seminarski": ffzgArheologijaSeminarski,
  "ffzg-doktorski": ffzgDoktorski,
  "ffzg-etnologija-graduate": ffzgEtnologijaGraduate,
  "ffzg-etnologija-seminarski": ffzgEtnologijaSeminarski,
  "ffzg-filozofija-diplomski": ffzgFilozofijaDiplomski,
  "ffzg-informacijske-zavrsni": ffzgInformacijskeZavrsni,
  "ffzg-kroatistika-graduate": ffzgKroatistikaGraduate,
  "ffzg-lingvistika-diplomski": ffzgLingvistikaDiplomski,
  "ffzg-pedagogija-graduate": ffzgPedagogijaGraduate,
  "ffzg-povijest-umjetnosti-diplomski": ffzgPovijestUmjetnostiDiplomski,
  "ffzg-psihologija-diplomski": ffzgPsihologijaDiplomski,
  "ffzg-skandinavistika-seminarski": ffzgSkandinavistikaSeminarski,
  "ffzg-sociologija-diplomski": ffzgSociologijaDiplomski,
  "ffzg-svedski-zavrsni": ffzgSvedskiZavrsni,
  "fgag-diplomski": fgagDiplomski,
  "fgag-doktorski": fgagDoktorski,
  "fgag-zavrsni": fgagZavrsni,
  "fhs-diplomski": fhsDiplomski,
  "fhs-doktorski": fhsDoktorski,
  "fhs-povijest-seminarski": fhsPovijestSeminarski,
  "fhs-zavrsni": fhsZavrsni,
  "fipu-diplomski": fipuDiplomski,
  "fipu-zavrsni": fipuZavrsni,
  "fizos-diplomski": fizosDiplomski,
  "fizos-zavrsni": fizosZavrsni,
  "fizri-diplomski": fizriDiplomski,
  "fizri-doktorski": fizriDoktorski,
  "fizri-zavrsni": fizriZavrsni,
  "fkit-diplomski": fkitDiplomski,
  "fkit-doktorski": fkitDoktorski,
  "fkit-zavrsni": fkitZavrsni,
  "fmtu-diplomski": fmtuDiplomski,
  "fmtu-doktorski": fmtuDoktorski,
  "fmtu-zavrsni": fmtuZavrsni,
  "foi-diplomski": foiDiplomski,
  "foi-zavrsni": foiZavrsni,
  "foozos-diplomski": foozosDiplomski,
  "foozos-doktorski": foozosDoktorski,
  "foozos-vuoou-specijalisticki": foozosVuoouSpecijalisticki,
  "foozos-zavrsni": foozosZavrsni,
  "foozpu-diplomski": foozpuDiplomski,
  "foozpu-seminarski": foozpuSeminarski,
  "foozpu-zavrsni": foozpuZavrsni,
  "forenzika-diplomski": forenzikaDiplomski,
  "fpz-diplomski": fpzDiplomski,
  "fpz-doktorski": fpzDoktorski,
  "fpz-zavrsni": fpzZavrsni,
  "fpzg-doktorski-politologija": fpzgDoktorskiPolitologija,
  "fpzg-mes-master-thesis": fpzgMesMasterThesis,
  "fpzg-nacionalna-sigurnost-diplomski": fpzgNacionalnaSigurnostDiplomski,
  "fpzg-novinarstvo-diplomski": fpzgNovinarstvoDiplomski,
  "fpzg-novinarstvo-zavrsni-av": fpzgNovinarstvoZavrsniAv,
  "fpzg-novinarstvo-zavrsni-tekst": fpzgNovinarstvoZavrsniTekst,
  "fpzg-opci-akademski-rad": fpzgOpciAkademskiRad,
  "fpzg-politologija-diplomski": fpzgPolitologijaDiplomski,
  "fpzg-politologija-zavrsni": fpzgPolitologijaZavrsni,
  "fpzg-specijalisticki-odnosi-s-javnoscu": fpzgSpecijalistickiOdnosiSJavnoscu,
  "fpzg-specijalisticki-prilagodba-eu": fpzgSpecijalistickiPrilagodbaEu,
  "fpzg-specijalisticki-sigurnosna-politika-rh": fpzgSpecijalistickiSigurnosnaPolitikaRh,
  "fpzg-specijalisticki-vanjska-politika-diplomacija":
    fpzgSpecijalistickiVanjskaPolitikaDiplomacija,
  "fpzpu-diplomski": fpzpuDiplomski,
  "fpzpu-zavrsni": fpzpuZavrsni,
  "fsb-diplomski": fsbDiplomski,
  "fsb-doktorski": fsbDoktorski,
  "fsb-opci-akademski-rad": fsbOpciAkademskiRad,
  "fsb-polimeri-seminarski": fsbPolimeriSeminarski,
  "fsb-specijalisticki": fsbSpecijalisticki,
  "fsb-zavrsni": fsbZavrsni,
  "ftrr-diplomski": ftrrDiplomski,
  "ftrr-seminarski": ftrrSeminarski,
  "ftrr-zavrsni": ftrrZavrsni,
  "fzsri-diplomski": fzsriDiplomski,
  "fzsri-zavrsni": fzsriZavrsni,
  "geof-diplomski": geofDiplomski,
  "geof-doktorski": geofDoktorski,
  "geoteh-diplomski": geotehDiplomski,
  "geoteh-doktorski": geotehDoktorski,
  "geoteh-zavrsni": geotehZavrsni,
  "grad-diplomski": gradDiplomski,
  "grad-doktorski": gradDoktorski,
  "grad-specijalisticki": gradSpecijalisticki,
  "grad-zavrsni": gradZavrsni,
  "gradri-diplomski": gradriDiplomski,
  "gradri-doktorski": gradriDoktorski,
  "gradri-zavrsni": gradriZavrsni,
  "grafos-diplomski": grafosDiplomski,
  "grafos-zavrsni": grafosZavrsni,
  "grf-diplomski": grfDiplomski,
  "grf-doktorski": grfDoktorski,
  "grf-zavrsni": grfZavrsni,
  "hks-diplomski": hksDiplomski,
  "hks-medicinski-specijalisticki": hksMedicinskiSpecijalisticki,
  "inf-diplomski": infDiplomski,
  "inf-doktorski": infDoktorski,
  "inf-zavrsni": infZavrsni,
  "iv-diplomski": ivDiplomski,
  "iv-zavrsni": ivZavrsni,
  "kbf-diplomski": kbfDiplomski,
  "kbf-doktorski": kbfDoktorski,
  "kbf-zavrsni": kbfZavrsni,
  "kbfdj-diplomski": kbfdjDiplomski,
  "kbfst-diplomski": kbfstDiplomski,
  "kbfst-doktorski": kbfstDoktorski,
  "kbfst-zavrsni": kbfstZavrsni,
  "kemos-diplomski": kemosDiplomski,
  "kemos-zavrsni": kemosZavrsni,
  "kif-diplomski": kifDiplomski,
  "kif-doktorski": kifDoktorski,
  "kif-specijalisticki": kifSpecijalisticki,
  "kifos-diplomski": kifosDiplomski,
  "kifos-zavrsni": kifosZavrsni,
  "kifst-diplomski": kifstDiplomski,
  "kifst-doktorski": kifstDoktorski,
  "kifst-zavrsni": kifstZavrsni,
  "ktfst-diplomski": ktfstDiplomski,
  "ktfst-doktorski": ktfstDoktorski,
  "ktfst-zavrsni": ktfstZavrsni,
  "libertas-diplomski": libertasDiplomski,
  "libertas-diplomski-en": libertasDiplomskiEn,
  "libertas-seminarski": libertasSeminarski,
  "libertas-zavrsni": libertasZavrsni,
  "libertas-zavrsni-en": libertasZavrsniEn,
  "logri-diplomski": logriDiplomski,
  "logri-seminarski": logriSeminarski,
  "mapu-glazbena-pedagogija-diplomski": mapuGlazbenaPedagogijaDiplomski,
  "mapu-glazbena-pedagogija-zavrsni": mapuGlazbenaPedagogijaZavrsni,
  "math-uniri-diplomski": mathUniriDiplomski,
  "math-uniri-diplomski-en": mathUniriDiplomskiEn,
  "math-uniri-zavrsni": mathUniriZavrsni,
  "mathos-diplomski": mathosDiplomski,
  "mathos-zavrsni": mathosZavrsni,
  "medri-doktorski": medriDoktorski,
  "medri-farmacija-diplomski": medriFarmacijaDiplomski,
  "medri-medicina-diplomski": medriMedicinaDiplomski,
  "medri-menadzment-zdravstvo-specijalisticki": medriMenadzmentZdravstvoSpecijalisticki,
  "medri-mld-zavrsni": medriMldZavrsni,
  "medri-promocija-zdravlja-specijalisticki": medriPromocijaZdravljaSpecijalisticki,
  "medri-psihijatrija-specijalisticki": medriPsihijatrijaSpecijalisticki,
  "medri-sanitarno-diplomski": medriSanitarnoDiplomski,
  "mef-diplomski": mefDiplomski,
  "mef-doktorski": mefDoktorski,
  "mefos-diplomski": mefosDiplomski,
  "mefos-zavrsni": mefosZavrsni,
  "mefst-diplomski": mefstDiplomski,
  "mefst-doktorski": mefstDoktorski,
  "mefst-tribe-doktorski": mefstTribeDoktorski,
  "mev-diplomski": mevDiplomski,
  "mev-zavrsni": mevZavrsni,
  "mev-zavrsni-drustveni": mevZavrsniDrustveni,
  "mfpu-diplomski": mfpuDiplomski,
  "more-diplomski": moreDiplomski,
  "more-zavrsni": moreZavrsni,
  "muza-diplomski": muzaDiplomski,
  "muza-doktorski": muzaDoktorski,
  "mvi-diplomski": mviDiplomski,
  "mvi-prijediplomski": mviPrijediplomski,
  "mvi-seminarski": mviSeminarski,
  "oss-diplomski": ossDiplomski,
  "oss-specijalisticki": ossSpecijalisticki,
  "oss-zavrsni": ossZavrsni,
  "ozs-diplomski": ozsDiplomski,
  "ozs-zavrsni": ozsZavrsni,
  "par-diplomski": parDiplomski,
  "par-zavrsni": parZavrsni,
  "pbf-diplomski": pbfDiplomski,
  "pbf-doktorski": pbfDoktorski,
  "pbf-zavrsni": pbfZavrsni,
  "pfri-diplomski": pfriDiplomski,
  "pfri-doktorski": pfriDoktorski,
  "pfri-seminarski": pfriSeminarski,
  "pfri-zavrsni": pfriZavrsni,
  "pfst-diplomski": pfstDiplomski,
  "pfst-zavrsni": pfstZavrsni,
  "pmf-biologija-graduate": pmfBiologijaGraduate,
  "pmf-biologija-zavrsni": pmfBiologijaZavrsni,
  "pmf-doktorski": pmfDoktorski,
  "pmf-fizika-graduate": pmfFizikaGraduate,
  "pmf-geofizika-graduate": pmfGeofizikaGraduate,
  "pmf-geografija-diplomski": pmfGeografijaDiplomski,
  "pmf-geologija-graduate": pmfGeologijaGraduate,
  "pmf-geologija-seminarski": pmfGeologijaSeminarski,
  "pmf-geologija-zavrsni": pmfGeologijaZavrsni,
  "pmf-matematika-graduate": pmfMatematikaGraduate,
  "pmfst-diplomski": pmfstDiplomski,
  "pmfst-zavrsni": pmfstZavrsni,
  "pravo-doktorski-pravne-znanosti": pravoDoktorskiPravneZnanosti,
  "pravo-integrirani-diplomski": pravoIntegriraniDiplomski,
  "pravo-javna-uprava-diplomski": pravoJavnaUpravaDiplomski,
  "pravo-javna-uprava-prijediplomski": pravoJavnaUpravaPrijediplomski,
  "pravo-opci-pravni-akademski-rad": pravoOpciPravniAkademskiRad,
  "pravo-porezni-prijediplomski": pravoPorezniPrijediplomski,
  "pravo-socijalna-politika-diplomski": pravoSocijalnaPolitikaDiplomski,
  "pravo-socijalne-djelatnosti-doktorski": pravoSocijalneDjelatnostiDoktorski,
  "pravo-socijalne-djelatnosti-specijalisticki": pravoSocijalneDjelatnostiSpecijalisticki,
  "pravo-socijalni-opci-akademski-rad": pravoSocijalniOpciAkademskiRad,
  "pravo-socijalni-rad-diplomski": pravoSocijalniRadDiplomski,
  "pravo-socijalni-rad-zavrsni": pravoSocijalniRadZavrsni,
  "pravo-specijalisticki-pravni-opci": pravoSpecijalistickiPravniOpci,
  "pravos-diplomski": pravosDiplomski,
  "pravos-doktorski": pravosDoktorski,
  "pravos-radno-pravo-seminarski": pravosRadnoPravoSeminarski,
  "pravos-zavrsni": pravosZavrsni,
  "pravri-diplomski": pravriDiplomski,
  "pravri-doktorski": pravriDoktorski,
  "pravri-opci-akademski-rad": pravriOpciAkademskiRad,
  "pravri-specijalisticki": pravriSpecijalisticki,
  "pravri-zavrsni": pravriZavrsni,
  "ptfos-diplomski": ptfosDiplomski,
  "ptfos-zavrsni": ptfosZavrsni,
  "pvzg-specijalisticki": pvzgSpecijalisticki,
  "pvzg-zavrsni": pvzgZavrsni,
  "radno-socijalno-pravo": radnoSocijalnoPravo,
  "rgnf-diplomski": rgnfDiplomski,
  "rgnf-doktorski": rgnfDoktorski,
  "rgnf-zavrsni": rgnfZavrsni,
  "riteh-diplomski": ritehDiplomski,
  "riteh-doktorski": ritehDoktorski,
  "riteh-zavrsni": ritehZavrsni,
  "rrif-seminarski": rrifSeminarski,
  "rrif-specijalisticki-seminarski": rrifSpecijalistickiSeminarski,
  "rrif-zavrsni": rrifZavrsni,
  "securus-zavrsni": securusZavrsni,
  "sfzg-diplomski": sfzgDiplomski,
  "sfzg-doktorski": sfzgDoktorski,
  "simet-zavrsni": simetZavrsni,
  sociologija: sociologija,
  "sois-ft-vojno-inzenjerstvo-diplomski": soisFtVojnoInzenjerstvoDiplomski,
  "sois-ft-vojno-inzenjerstvo-zavrsni": soisFtVojnoInzenjerstvoZavrsni,
  "sois-ft-vojno-pomorstvo-diplomski": soisFtVojnoPomorstvoDiplomski,
  "sois-ft-vojno-vodjenje-diplomski": soisFtVojnoVodjenjeDiplomski,
  "sois-ft-vojno-vodjenje-zavrsni": soisFtVojnoVodjenjeZavrsni,
  "sumfak-diplomski": sumfakDiplomski,
  "sumfak-doktorski": sumfakDoktorski,
  "sumfak-zavrsni": sumfakZavrsni,
  "tfpu-diplomski": tfpuDiplomski,
  "tfpu-zavrsni": tfpuZavrsni,
  "trgovacko-pravo": trgovackoPravo,
  "ttf-diplomski": ttfDiplomski,
  "ttf-dizajn-diplomski": ttfDizajnDiplomski,
  "ttf-dizajn-zavrsni": ttfDizajnZavrsni,
  "ttf-doktorski": ttfDoktorski,
  "ttf-zavrsni": ttfZavrsni,
  "tvz-diplomski": tvzDiplomski,
  "tvz-zavrsni": tvzZavrsni,
  "uaos-diplomski": uaosDiplomski,
  "uaos-kmm-seminarski": uaosKmmSeminarski,
  "uaos-odnosi-s-javnoscu-specijalisticki": uaosOdnosiSJavnoscuSpecijalisticki,
  "uaos-zavrsni": uaosZavrsni,
  "ufri-diplomski": ufriDiplomski,
  "ufri-katedra-druzstvenih-seminarski": ufriKatedraDruzstvenihSeminarski,
  "ufzg-diplomski": ufzgDiplomski,
  "ufzg-doktorski": ufzgDoktorski,
  "ufzg-zavrsni": ufzgZavrsni,
  "umas-diplomski": umasDiplomski,
  "umas-zavrsni": umasZavrsni,
  "unidu-ekonomija-diplomski": uniduEkonomijaDiplomski,
  "unidu-ekonomija-zavrsni": uniduEkonomijaZavrsni,
  "unidu-elektro-diplomski": uniduElektroDiplomski,
  "unidu-elektro-zavrsni": uniduElektroZavrsni,
  "unidu-fepr-seminarski": uniduFeprSeminarski,
  "unidu-komunikologija-diplomski": uniduKomunikologijaDiplomski,
  "unidu-komunikologija-zavrsni": uniduKomunikologijaZavrsni,
  "unidu-marikultura-diplomski": uniduMarikulturaDiplomski,
  "unidu-povijest-zavrsni": uniduPovijestZavrsni,
  "unidu-sestrinstvo-zavrsni": uniduSestrinstvoZavrsni,
  "unidu-umjetnost-diplomski": uniduUmjetnostDiplomski,
  "unidu-umjetnost-zavrsni": uniduUmjetnostZavrsni,
  "unin-biomedicina-diplomski": uninBiomedicinaDiplomski,
  "unin-biomedicina-zavrsni": uninBiomedicinaZavrsni,
  "unin-doktorski": uninDoktorski,
  "unin-drustveni-diplomski": uninDrustveniDiplomski,
  "unin-drustveni-zavrsni": uninDrustveniZavrsni,
  "unin-tehnicki-diplomski": uninTehnickiDiplomski,
  "unin-tehnicki-zavrsni": uninTehnickiZavrsni,
  "unisb-btho-diplomski": unisbBthoDiplomski,
  "unisb-btho-zavrsni": unisbBthoZavrsni,
  "unisb-odhz-diplomski": unisbOdhzDiplomski,
  "unisb-odhz-zavrsni": unisbOdhzZavrsni,
  "unisb-sfsb-diplomski": unisbSfsbDiplomski,
  "unisb-sfsb-zavrsni": unisbSfsbZavrsni,
  "unisb-teho-diplomski": unisbTehoDiplomski,
  "unisb-teho-zavrsni": unisbTehoZavrsni,
  "unizd-arheologija-diplomski": unizdArheologijaDiplomski,
  "unizd-arheologija-zavrsni": unizdArheologijaZavrsni,
  "unizd-ekologija-diplomski": unizdEkologijaDiplomski,
  "unizd-ekologija-zavrsni": unizdEkologijaZavrsni,
  "unizd-etnologija-diplomski": unizdEtnologijaDiplomski,
  "unizd-filozofija-diplomski": unizdFilozofijaDiplomski,
  "unizd-filozofija-zavrsni": unizdFilozofijaZavrsni,
  "unizd-francuski-diplomski": unizdFrancuskiDiplomski,
  "unizd-francuski-seminarski": unizdFrancuskiSeminarski,
  "unizd-geografija-diplomski": unizdGeografijaDiplomski,
  "unizd-germanistika-diplomski": unizdGermanistikaDiplomski,
  "unizd-germanistika-zavrsni": unizdGermanistikaZavrsni,
  "unizd-hispanistika-diplomski": unizdHispanistikaDiplomski,
  "unizd-informacijske-diplomski": unizdInformacijskeDiplomski,
  "unizd-informacijske-zavrsni": unizdInformacijskeZavrsni,
  "unizd-klasicna-filologija-diplomski": unizdKlasicnaFilologijaDiplomski,
  "unizd-klasicna-filologija-zavrsni": unizdKlasicnaFilologijaZavrsni,
  "unizd-pedagogija-diplomski": unizdPedagogijaDiplomski,
  "unizd-pomorski-diplomski": unizdPomorskiDiplomski,
  "unizd-pomorski-zavrsni": unizdPomorskiZavrsni,
  "unizd-povijest-diplomski": unizdPovijestDiplomski,
  "unizd-povijest-umj-diplomski": unizdPovijestUmjDiplomski,
  "unizd-povijest-umj-zavrsni": unizdPovijestUmjZavrsni,
  "unizd-povijest-zavrsni": unizdPovijestZavrsni,
  "unizd-psihologija-diplomski": unizdPsihologijaDiplomski,
  "unizd-psihologija-zavrsni": unizdPsihologijaZavrsni,
  "unizd-sociologija-diplomski": unizdSociologijaDiplomski,
  "unizd-talijanistika-diplomski": unizdTalijanistikaDiplomski,
  "unizd-tko-diplomski": unizdTkoDiplomski,
  "unizd-turizam-diplomski": unizdTurizamDiplomski,
  "unizd-turizam-zavrsni": unizdTurizamZavrsni,
  "unizd-ucitelji-diplomski": unizdUciteljiDiplomski,
  "unizd-zdravstvo-diplomski": unizdZdravstvoDiplomski,
  "unizd-zdravstvo-zavrsni": unizdZdravstvoZavrsni,
  "vef-diplomski": vefDiplomski,
  "vef-doktorski": vefDoktorski,
  "vef-specijalisticki": vefSpecijalisticki,
  "veleknin-diplomski": velekninDiplomski,
  "veleknin-zavrsni": velekninZavrsni,
  "veleri-diplomski": veleriDiplomski,
  "veleri-zavrsni": veleriZavrsni,
  "vevu-diplomski": vevuDiplomski,
  "vevu-fizioterapija-seminarski": vevuFizioterapijaSeminarski,
  "vevu-zavrsni": vevuZavrsni,
  "vguk-diplomski": vgukDiplomski,
  "vguk-zavrsni": vgukZavrsni,
  "vhzk-zavrsni": vhzkZavrsni,
  "vkjs-diplomski": vkjsDiplomski,
  "vkjs-seminarski": vkjsSeminarski,
  "vkjs-zavrsni": vkjsZavrsni,
  "vnt-diplomski": vntDiplomski,
  "vnt-seminarski": vntSeminarski,
  "vnt-zavrsni": vntZavrsni,
  "vsig-diplomski": vsigDiplomski,
  "vsig-zavrsni": vsigZavrsni,
  "vsite-diplomski": vsiteDiplomski,
  "vsite-zavrsni": vsiteZavrsni,
  "vss-diplomski": vssDiplomski,
  "vss-zavrsni": vssZavrsni,
  "vub-diplomski": vubDiplomski,
  "vub-sestrinstvo-diplomski-seminarski": vubSestrinstvoDiplomskiSeminarski,
  "vub-sestrinstvo-seminarski": vubSestrinstvoSeminarski,
  "vub-zavrsni-sestrinstvo": vubZavrsniSestrinstvo,
  "vub-zavrsni-tehnicki": vubZavrsniTehnicki,
  "vuka-lovstvo-seminarski": vukaLovstvoSeminarski,
  "vuka-lovstvo-zavrsni": vukaLovstvoZavrsni,
  "vuka-poslovni-diplomski": vukaPoslovniDiplomski,
  "vuka-poslovni-opci-akademski-rad": vukaPoslovniOpciAkademskiRad,
  "vuka-poslovni-specijalisticki": vukaPoslovniSpecijalisticki,
  "vuka-poslovni-zavrsni": vukaPoslovniZavrsni,
  "vuka-prehrambena-zavrsni": vukaPrehrambenaZavrsni,
  "vuka-sigurnost-diplomski": vukaSigurnostDiplomski,
  "vuka-sigurnost-zavrsni": vukaSigurnostZavrsni,
  "vuka-strojarski-diplomski": vukaStrojarskiDiplomski,
  "vuka-strojarski-zavrsni": vukaStrojarskiZavrsni,
  "vus-diplomski": vusDiplomski,
  "vus-zavrsni": vusZavrsni,
  "vuv-diplomski": vuvDiplomski,
  "vuv-seminarski": vuvSeminarski,
  "vuv-zavrsni": vuvZavrsni,
  "vvg-diplomski": vvgDiplomski,
  "vvg-zavrsni": vvgZavrsni,
  "zsem-diplomski": zsemDiplomski,
  "zsem-zavrsni": zsemZavrsni,
  "zsem-zavrsni-en": zsemZavrsniEn,
  "zvu-specijalisticki": zvuSpecijalisticki,
  "zvu-zavrsni": zvuZavrsni,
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
