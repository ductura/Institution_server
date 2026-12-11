# Ugovor: čitanje dnevnika radnji (action-log-v1)

KONZ-CITANJE-SRV (Ductus#2064, nalog c.7602262170). Čitanje zapisa radnji operaterske konzole (`public.action_record` u bazi zapisa, KONZ-ZAPIS-SRV, #1415). API 1.282.0.

## Rute

| Ruta                                                                                  | Tko                                                                                      | Što vidi                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/ops/action-log` (`ops.action-log.get`)                                   | operater (korak 8 cjevovoda i redak u `identity.platform_operator` za vlastitu ustanovu) | radnje osoblja vlastite ustanove (svaka uloga osim studentske, s prijavama i sesijama) i poslovi sustava bez predmeta ili na ustanovi                                                                                                                          |
| `GET /api/v1/institution/action-log` (`institution.action-log.get`)                   | potvrđeni administrator ustanove                                                         | isto, za svoju ustanovu                                                                                                                                                                                                                                        |
| `GET /api/v1/teacher/courses/{courseId}/action-log` (`teacher.course-action-log.get`) | nastavnik tog kolegija                                                                   | radnje osoblja i sustava nad kolegijem, njegovim zadacima i radovima; bez studentskih radnji, odbijanja, ID-a zahtjeva i sesije                                                                                                                                |
| `GET /api/v1/student/action-log` (`student.action-log.get`)                           | svaki račun o sebi                                                                       | vlastite prijave i sesije (s ID-em sesije); što je drugi račun ili sustav napravio nad njegovim računom, sesijama ili radovima (tko je otvorio rad, tko je opozvao sesiju, tko je mijenjao ocjenu kad se to bude bilježilo); drugi student nikad nije imenovan |

Upit: `from`, `to` (UTC, `from` < `to`, najviše 31 dan), `after` (seq, zadano 0). Stranica: najviše 1000 zapisa redom `seq`; `next` je zadnji `seq` pune stranice, inače `null`. Neispravan prozor ili nepoznat/ponovljen parametar: 422 bez čitanja.

Zapis: `seq`, `at`, `actorKind` (`account` | `system`), `actorId`, `actorRole`, `actorName` (`{givenName, familyName}` samo za osoblje vlastite ustanove), `systemJob`, `action`, `subjectKind`, `subjectId`, `requestId`, `sessionId`, `deviceLabel` (oznaka uređaja koju je poslužitelj izdao za sesiju, KONZ-UREDJAJ-SRV; maskira se kao `sessionId`). Sve su kodovi zatvorenih popisa, ID-evi ili vrijeme; tekst rada nema mjesto.

## Pravila

- Pristup samo iz odnosa (Ustav C-23): opseg daje `app.action_log_scope` u glavnoj bazi, nikad parametar klijenta; tuđi kolegij je 404 kao nepostojeći.
- Filtar i maske su u bazi zapisa (`public.scoped_action_records`), a čitač ih ponovno provjerava; sumnjiv redak daje 503, nikad kraću stranicu.
- Nije praćenje studenata: nema brojača, postotaka ni oznaka po osobi (D-105); radnja u ulozi studenta nikad nije u pogledu ustanove, operatera ni kolegija, a odbijeni pokušaji (`access_denied`) nisu ni u jednom pogledu osim ustanove za osoblje (P-4).
- Svaki pogled u tuđe podatke i sam je zapis: operater, administrator i nastavnik nakon odgovora 200 dobivaju zapis `log_read` (predmet `institution` ili `course`); vlastiti pogled se ne bilježi.
- Čitanje živih sesija (`docs/contracts/operator-sessions-live.md` §5) uz zapis `sessions_viewed` za ustanovu ili bez predmeta ostavlja po jedan zapis `sessions_viewed` s predmetom `account` za svaki drugi račun čije su sesije bile na stranici, pa ga taj račun vidi u vlastitom pogledu. Ti zapisi s predmetom `account` ne ulaze u pogled ustanove (logs `20261118120000`, odluka vlasnika 11. 12. 2026.): ustanova vidi samo zapis samog čitanja, a cijeli zapis ostaje u čitanju cijelog dnevnika za operatera.
- Zatvoreni popis predmeta dobiva `course` (migracija baze zapisa `20261118110000`) iza `assignment` (KONZ-NASTAVA-SRV, #1429).
- Popis radnji `action` jednak je popisu zapisa (`ACTION_RECORD_ACTIONS`), s radnjama nastave iz #1429 (zadatak, rok, mjerila, ocjena, vraćanje predaje); pogled kolegija ih pokazuje nad zadacima i radovima kolegija, a vlastiti pogled studentu nad njegovim radom (tko je dao ili mijenjao ocjenu).

## Otvoreno

- Prijava i odjava još ne pišu zapise (vidi #1415, „Otvoreno za vlasnika”), pa su vlastite prijave zasad prazne.
