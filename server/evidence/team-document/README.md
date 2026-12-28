# server/evidence/team-document

Zajednički dokument tima, korak 2 (NF-S-TIM-DOK-SRV-2, Ductus#2071): evidencija i sinkronizacija. Dio područja `evidence` iz [Karte servera](../../../docs/server-map.md); ugovor je [docs/contracts/work-team-v1.md](../../../docs/contracts/work-team-v1.md), „Zajednički dokument”.

## Što radi

Tim sa zajedničkim dokumentom piše jedan lanac evidencije. To je vlastiti rad člana koji ga je izričito započeo (nositelj); rad za koji je predaja ikad zatražena ne postaje dokument tima. Lanac zadržava jednog principala, nositelja, u svakom retku i u svakoj potpisanoj potvrdi, pa rekonstrukcija rada, izvoz i provjera bez mreže ostaju iste. Autor svakog odsječka je član čija ga je sesija poslala; baza ga upisuje u `evidence.segment_author` pri prihvaćanju i nikad ga ne uzima od klijenta. Pravila pristupa su u bazi (migracije `20261223380000_team_document_evidence.sql` i `20261227376500_team_document_explicit_start.sql`, pgTAP `348-team-document-evidence.sql` i `442-team-document-start.sql`).

- `teamDocumentRecord(rows)` od redaka `app.team_document_record` gradi zapis dokumenta: svaka prihvaćena promjena redom lanca, s članom koji ju je poslao i minutom prihvaćanja, uz obveznu napomenu `not_authorship_evidence`. Bez retka je `none`. Praznina u lancu, drugi dokument, autor bez imena ili vrijeme sa sekundama bacaju grešku (ruta odgovara 503), nikad djelomičan zapis.
- `attributeChain(chain, authors)` svakom segmentu rekonstruiranog lanca pridružuje člana iz zapisa. Kad se lanac i zapis ne slažu, vraća `null`: autor se ne pogađa.
- `teamDocumentParts(input)` za karticu doprinosa (`assembleContribution`) broji iz istih događaja. Svaka točka koda dokumenta ima kategoriju izvora događaja koji ju je umetnuo (provenance-share-v1 §1.3). Ovdje uz to ima i člana koji je poslao odsječak tog događaja. Za svakog člana računaju se dva prolaza: jednom su događaji svih ostalih `unattributed`, a jednom `editor`. Kategorija ovisi samo o izvoru, pa su brojevi točni. Nema udjela, ranga ni usporedbe članova (§5 pravilo 2). Kad se autori i događaji ne poklapaju ili udio nije izračunljiv, svi dijelovi su `failed`.
- `readTeamChangesPage(options, request, signal)` (IP-6) čita stranicu promjena nakon zadane revizije: točne bajtove svakog odsječka, njegov hash i člana koji ga je poslao. Stranica ima najviše 256 promjena i 8 MiB, a zatvara se na veličini iz baze prije čitanja spremišta. Odsječak koji nedostaje ili nije onaj iz zapisa znači da stranice nema; djelomične stranice nema nikad.
- `boundedPayloadReads(payloads)` drži broj istodobnih čitanja spremišta za cijeli poslužitelj u granici. Stvara se jednom po poslužitelju.

## Tko ga zove

`server/http/team-changes.ts` (`evidence.team-changes.post`) za stranicu promjena. `server/http/work-team` (`student.work-team-document.get`, `teacher.work-team-document.get`). `teamDocumentParts` je čista funkcija za izvor doprinosa. Izvor zapisa po predaji (SRV-1222) u ovoj bazi još ne postoji, pa ga ruta doprinosa još ne zove (vidi „Poznate granice”).

## Koje podatke dira

Ništa izravno: retke čita adapter `server/database/work-team`. Stranicu promjena čita adapter `server/database/team-document-changes.ts`, a bajtove odsječaka spremište odsječaka (`InstitutionEvidencePayloadReader`).

## Poznate granice

- Rad dokumenta v4 (svi novi radovi) udio još ne računa (`computeProvenanceShare` za v4 vraća `unsupported_format`, F4-V18-22-R05). Kartica takvog tima je `failed`, kao i svaki udio v4.
- Kartica navodi sadašnje članove. Tekst bivšeg člana ostaje u dokumentu i u zapisu pripisan njemu, ali se ne pribraja nikome od sadašnjih članova.
