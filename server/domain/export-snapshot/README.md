# server/domain/export-snapshot

Dio domene izvoza prema [karti servera](../../../docs/server-map.md) i planu M8.0-S2 i M8.4-P01.

## Što radi

`freezeExportSnapshot` odvojeno kopira i duboko zamrzava odabranu reviziju V4, vrstu revizije, postavke stranice, naslovnicu i rok. `canonicalJson` je JCS zapis tih podataka, identifikatora revizije i karte sposobnosti. `sha256` je heksadekadski SHA-256 tog zapisa u UTF-8.

Karta obuhvaća sve vrste čvorova V4 prema mogućnostima postojećeg DOCX pisca. Formule se ispisuju kao TeX, natuknice kao tekstualne oznake, a okviri i kod u pojednostavljenom obliku (`degraded`). Tablice, slike, fusnote, unakrsne poveznice i nepoznate vrste čvorova označene su kao `omitted`. Navodi su `exported` kad pozivatelj traži stil (`citationStyle` u snapshotu, samo za rad koji navodi), a inače `omitted`. Svi čvorovi ostaju u dokumentu snapshota.

## Portfelj procesa (NF-PORTFELJ)

`buildProcessPortfolioFiles` (`process-portfolio.ts`) od već izgrađenih prenosivih zapisa i podataka arhive gradi datoteke portfelja kroz cijeli studij, uvijek istim redom: `manifest.json` (JCS, format `ductura.process-portfolio.v1`: po radu putanja zapisa, id predaje, kolegij, akademska godina, naslov, vrsta, vrijeme predaje i potpisa, `afterDeadline`, `evidenceRecord`, `artifactSha256` i digest potvrde; svaka druga datoteka s veličinom i SHA-256), `radovi/NN/prenosivi-zapis.zip`, `europass.json` (format `ductura.process-portfolio.europass.v1`, odjeljak „Projekti” profila Europass), `dodatak-diplomi.txt` (retci za dodatak diplomi) i `procitaj-me.txt`. Riječi daje pozivatelj (`PortfolioLabels`, katalog `evidenceExport.portfolio`). Isti odabir daje iste bajtove.

Ono što paket dokazuje dolazi iz zapisa: svaki nosi potvrdu potpisanu ključem ustanove i provjerava se s `scripts/evidence-verify --record`. Manifest veže datoteke otiscima (D-173); to je studentov odabir i ustanova ga ne potpisuje. `verifyProcessPortfolio` provjerava manifest prema datotekama bez mreže i baze (zatvoreni razlozi: `manifest_missing`, `manifest_malformed`, `file_missing`, `file_mismatch`, `file_unlisted`, `record_unlisted`).

`buildGradeRecordFiles` (`grade-record.ts`, OC-83) gradi datoteke zapisa jedne objavljene ocjene, uvijek istim redom: `manifest.json` (JCS, format `ductura.grade-record.v1`: rad, ocjena, verzija rubrike i popis svih ostalih datoteka s veličinom i SHA-256), `zapis-ocjene.txt` (sve riječima), `ocjena.json`, `rubrika.json`, `komentari.json`, `izjava.json`, `rad.json` (samo uz važeću predaju) i `procitaj-me.txt`. Što nedostaje piše riječima. Bez objavljene ocjene vraća `no_grade`, a kad tekst nije onaj iz potvrde predaje `text_mismatch`. `verifyGradeRecord` provjerava popis i otiske bez mreže. Manifest nije potpisan; potpisana potvrda je u prenosivom zapisu. Popis datoteka i otiske dijeli s portfeljem (`package-files.ts`).

## Tko ga zove

Pozivatelj koji je odabrao spremljenu (`saved`) ili predanu (`submitted`) reviziju predaje njezin dokument i identifikator te zadaje `expiresAt` kao ISO 8601 niz u UTC-u. Pozivatelj utvrđuje je li artefakt istekao.

## Koje podatke dira

Samo predani JSON. Preuzimanje revizije, spajanje naslovnice s podacima ustanove, provedba roka, povezivanje s DOCX piscem i manifest D-173 pripadaju pozivateljima.

## Što izvozi

`freezeExportSnapshot`, `ExportSnapshot`, `buildProcessPortfolioFiles`, `verifyProcessPortfolio`, `buildGradeRecordFiles`, `verifyGradeRecord`, konstante portfelja i zapisa ocjene i pripadne tipove kroz `index.ts`.

## Što ne smije uvoziti

Druga poslužiteljska područja prema [karti servera](../../../docs/server-map.md).
