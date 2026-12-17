# server/http/work-team

Jedanaest ruta timova na zadatku (val 19, SRV-V19-GRUPA-RUTE; ugovor [docs/contracts/work-team-v1.md](../../../docs/contracts/work-team-v1.md)): `createWorkTeamRoutesFor(databases.main)`. Rukovatelj provjerava oblik (neispravan id u putanji je 404, neispravno tijelo 415, 400 ili 422), a baza odlučuje tko smije što; tuđe, nepoznato i neispravno je isti 404 (C-23). Doprinos je isto tijelo za studenta i nastavnika i nijedna druga ruta ga ne nosi.

NF-S-TIM-DOK-SRV-2 dodaje dvije rute zapisa zajedničkog dokumenta tima: `student.work-team-document.get` i `teacher.work-team-document.get`. Obje daju isto tijelo, a sastavlja ga `teamDocumentRecord` iz `server/evidence`. Zapis navodi svaku prihvaćenu promjenu jedinog lanca tima, člana koji ju je poslao i minutu, uz napomenu `not_authorship_evidence`. Sam dokument tim otvara (`evidence.open.post`) i piše (`evidence.commit.post`) kao svaki rad, a nastavnik ga čita uživo i u reprodukciji po `documentId`.
