# Povijesni prikaz izgubljenog sidra komentara, procjena v1

**Status: PRIJEDLOG, čeka odluku vlasnika.** Zadatak `V11-POVIJESNO-SIDRO-SRV-UGOVOR` (`Risk: critical`), ovisi o `V11-PREMJESTENO-SRV` (spojeno, #1184). Vlasnik je proizvodnu odluku donio 2. 12., a zadatak odobrio 4. 12. Ovo je dokumentacijska procjena zaštite podataka i prijedlog odluke. Nema implementacije, nove rute, novog prava, migracije ni druge produkcijske izmjene.

Opis funkcije V11 nije u ovom repou. Procjena zato pretpostavlja ovo: kad editor ne može smjestiti sidro komentara u trenutačni tekst, korisnik može otvoriti povijesni prikaz, to jest vidjeti gdje je i uz koji tekst komentar izvorno stajao. Ako V11 traži više od toga, procjenu treba ponoviti.

## Načela

- Pristup dolazi iz odnosa prema radu, pri svakom pozivu, nikad samo iz uloge (C-23). Tuđi i nepostojeći rad daju isti odgovor.
- Povijesni prikaz ne otkriva ništa što ista osoba već nije smjela vidjeti.
- Izvorna povijest se ne prepisuje. Prikaz samo čita.
- Bez izvoza, sažetka i novih osobnih podataka.

## Što je danas „izgubljeno sidro”

- Sidro je zapis klijenta sa šest polja: `nodeId`, `quote`, `prefix`, `suffix`, `startHint`, `endHint` (`collaboration.is_text_anchor`, `db/main/migrations/20261017120000_collaboration_comment.sql`). Poslužitelj ga sprema i ne razrješava prema sadržaju (isti komentar u toj migraciji i u `20261221520000_komentar_vise_mjesta.sql`).
- Poslužitelj provjerava sidro samo kad nit ili dodatno mjesto nastaje. Citat mora točno stajati u tekstu koji nastavnik trenutačno vidi (`checkAnchor` u `server/http/collaboration-comments/store.ts`, od #1190 nad dokumentom v4). Poslije toga klijent sam premješta sidro dok se tekst mijenja (komentar u istoj funkciji).
- Stanje „izgubljeno” (`lost`) postoji samo u klijentu: mjesto koje editor više ne može smjestiti prikazuje se kao izgubljeno (`docs/contracts/comment-place-v1.md`, odjeljak „Kad nit prima mjesto”). Poslužitelj nema takvo stanje ni polje.
- Nit od INT-15-SRV pamti reviziju na kojoj je napisana (`collaboration.comment_thread.revision`, `db/main/migrations/20261214140000_comment_revision.sql`). Starije niti i nacrti imaju `null`. Dodatna mjesta niti (`collaboration.comment_thread_place`) nemaju vlastitu reviziju (`20261221520000_komentar_vise_mjesta.sql`).

### Što je dodao V11-PREMJESTENO-SRV

- `work.changes-since-review.get` dobio je neobavezno polje `moves`: blokove istog `nodeId`-a koji su premješteni (`moved`) ili izmijenjeni (`changed`), s mjestom (`position`, najbliži naslov) u objema predanim revizijama (`server/contracts/routes/comments.ts`, `BlockMove`; `server/evidence/compare/README.md`, `moveSummary`).
- Usporedba je uvijek između dviju predanih revizija, nikad prema živom tekstu (`work.changes-since-review.get`, opis odgovora; komentar „the round” na vrhu `server/contracts/routes/comments.ts`).
- Ruta je samo za nastavnika rada (`access: "course_teacher"`). Studentova ruta `work.submitted-round.get` (`access: "student_owner"`) nema `moves` i ne čita nastavnikovu oznaku pregleda (`server/contracts/routes/comments.ts`; `db/main/migrations/20261221290000_student_submitted_round.sql`).
- Sidra komentara nisu dirana. `moves` ne zna za komentare.

## Prijedlog odluke

1. **Prva razina, bez novog otkrivanja (predlaže se odmah).** Povijesni prikaz izgubljenog sidra pokazuje samo ono što `list` već vraća objema stranama: spremljeni `quote`, `prefix` i `suffix`, reviziju niti (`revision`) i krug (`round`) (`server/http/collaboration-comments/store.ts`, `LIST`; `server/http/collaboration-comments/README.md`). Ako je nastavnik blok s istim `nodeId`-em već vidio među `moves`, klijent smije uz to reći da je blok premješten ili izmijenjen. Ništa od ovoga ne treba novu rutu ni pravo.
2. **Druga razina, tekst oko sidra iz izvorne revizije (samo uz posebnu odluku vlasnika).** Prikaz cijelog bloka iz revizije niti traži novo čitanje teksta revizije. Ono smije proći samo kroz vrata opisana niže („Koju verziju teksta smije vidjeti”) i s retkom dnevnika pristupa za nastavnika. To je posao kasnije implementacije, ne ovog zadatka.
3. **Nit bez revizije** (starija nit, `revision` `null`) dobiva samo prvu razinu.
4. Povijesni prikaz nikad ne mijenja sidro, citat, reviziju niti ni dodatna mjesta.
5. Nema izvoza, ispisa, sažetka ni brojanja izgubljenih sidara po studentu.

## Tko smije vidjeti

- **Student vlasnik rada** i **nastavnik toga rada**, nitko drugi. Odnos se odlučuje pri svakom pozivu funkcijom `collaboration.actor_role` (`db/main/migrations/20261113090000_course_team_earlier_work.sql`, dio `migrate:up`), kao za sve rute komentara. Netko bez odnosa dobiva isti odgovor kao za nepostojeći rad (zaglavlje `20261214140000_comment_revision.sql`).
- „Nastavnik rada” u kodu nije samo mentor. `actor_role` vraća `teacher` za nastavnika kolegija zadatka (uz granicu članstva u timu kolegija, `institution.actor_course_work`), za nastavnika mentorskog zadatka i za nastavnika seminarske grupe (`institution.actor_group_work`). Dnevnik pristupa ih razlikuje kao `teacher`, `mentor` i `seminar_teacher` (`audit.reader_role`, ista migracija). Vidi otvoreno pitanje 1.
- **Recenzent** u krugu recenzije ne dobiva komentare ni sidra. Komentari postoje samo između nastavnika i studenta, a recenzent čita samo anonimizirane blokove `{kind, text}` (`docs/contracts/peer-review-v1.md`, uvod i odjeljak o anonimnosti). Povijesni prikaz to ne mijenja.
- **Nacrt** nastavnikova komentara vidi samo njegov autor. Student ga ne dobiva ni kroz jednu rutu (`server/contracts/routes/comments.ts`, komentar „a draft”). Povijesni prikaz vrijedi samo za objavljene komentare, kao `list`.

## Koju verziju teksta smije vidjeti

Pravilo: samo reviziju koju ista osoba već smije čitati, i samo reviziju istog rada.

- Postojeća vrata za reviziju niti su `collaboration.comment_revision_visible` (`20261214140000_comment_revision.sql`). Student vlasnik smije svaku svoju reviziju. Nastavnik smije reviziju do zadnje predaje koja nije povučena, a prije prve predaje do trenutačne revizije.
- Druga razina mora ta vrata provjeriti **pri prikazu**, ne samo pri stvaranju niti. Ako se nastavnikov rez pomaknuo (na primjer nakon povlačenja predaje), vrijedi rez u trenutku prikaza.
- Tekst revizije smije se čitati samo kroz izvor reprodukcije iz evidencije, s istim pristupom, rezom na predanoj reviziji i retkom dnevnika pristupa nastavnika kao usporedba verzija (`app.read_replay_source`, `db/main/migrations/20261028121000_replay_source.sql`; `server/evidence/compare/README.md`). Nikad iz teksta koji pošalje klijent.
- Tuđi rad nikad: `nodeId` se traži samo u revizijama rada kojemu nit pripada (`comment_thread.document_id`).
- Danas nastavnik prije prve predaje komentira trenutačnu reviziju (`server/http/collaboration-comments/README.md`, odlomak INT-15-SRV). Dakle tvrdnja „nastavnik nikad ne vidi nepredan tekst” nije opis današnjeg stanja. Prijedlog za drugu razinu je uži: nastavnik dobiva tekst samo iz predane revizije. Vidi otvoreno pitanje 2.

## Očuvanje izvorne povijesti

- Nijedna funkcija baze ne mijenja `comment_thread.anchor` nakon upisa (pretraga migracija ne nalazi `UPDATE` stupca `anchor` niti; jedina izmjena retka niti uz mjesta je `updated_at`, `20261221520000_komentar_vise_mjesta.sql`). To je svojstvo današnjih funkcija, ne okidač baze.
- Tablice niti, komentara i mjesta imaju prisilni RLS samo s vlasničkom politikom, a web uloga do njih dolazi samo kroz funkcije (`20261017120000_collaboration_comment.sql`; `20261221520000_komentar_vise_mjesta.sql`).
- Dodatna mjesta se ne brišu i ne mijenjaju (`docs/contracts/comment-place-v1.md`, odjeljak „Kad nit prima mjesto”).
- Obrisan studentov komentar zadržava redak, mjesto, ulogu autora i sidro; nestaje samo tekst (`20261111120000_comment_student_thread_delete.sql`).
- Komentar ni nit nikad ne pišu dokument, reviziju, segment, potvrdu ni hash (D-266; zaglavlja `20261214140000_comment_revision.sql` i `20261221520000_komentar_vise_mjesta.sql`).
- Prijedlog: povijesni prikaz ne uvodi „ispravljeno sidro” na poslužitelju. Ako se kasnije zatraži premještanje sidra, to je novi zapis uz stari (samo dodavanje), nikad prepisivanje. Vidi otvoreno pitanje 4.

## Što je isključeno

- Izvoz, ispis i preuzimanje povijesnog prikaza.
- Sažetak, statistika ili usporedba izgubljenih sidara među studentima.
- Novi osobni podaci: nema novog imena, vremena ni identiteta autora. Vremena ostaju u prozorima koje `list` već daje.
- Nova ruta, pravo, migracija ili promjena postojećeg ugovora u ovom zadatku.

## Prijetnje i pokrivenost

| Prijetnja                                   | Danas pokriveno                                                                                  | Kasnija implementacija mora dodati                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Osoba bez odnosa čita sidro ili tekst       | `collaboration.list_comments` i `actor_role` pri svakom pozivu; isti odgovor kao nepostojeći rad | isto vrijedi za svako novo čitanje                                         |
| Student vidi nastavnikov nacrt              | nacrt se ne vraća studentu (`server/contracts/routes/comments.ts`)                               | prikaz samo za objavljene niti                                             |
| Nastavnik vidi nepredan tekst kroz povijest | usporedbe idu samo između predanih revizija                                                      | provjera `comment_revision_visible` pri prikazu i rez na predanoj reviziji |
| Tekst drugog rada preko `nodeId`-a          | `checkAnchor` traži čvor u tekstu istog rada                                                     | tražiti `nodeId` samo u revizijama rada niti                               |
| Klijent podmetne tekst revizije             | usporedba rekonstruira tekst iz evidencije, ne iz klijenta                                       | isti izvor (`app.read_replay_source`)                                      |
| Nastavnikovo čitanje ostaje bez traga       | `app.read_replay_source` zapisuje red dnevnika pristupa nastavnika                               | redak dnevnika za svako čitanje druge razine                               |
| Student sazna nastavnikovu oznaku pregleda  | `work.submitted-round.get` je ne čita                                                            | prikaz za studenta ne smije ovisiti o `reviewedRevision`                   |
| Izvorna povijest se prepiše                 | nema funkcije koja mijenja `anchor`; mjesta se ne mijenjaju                                      | samo dodavanje; pgTAP koji to provjerava, ako se ikad doda pisanje         |

## Otvorena pitanja za vlasnika

1. Nalog kaže „student autor i mentor toga rada”. Kod daje isti pristup komentarima nastavniku kolegija i nastavniku seminarske grupe. Vrijedi li povijesni prikaz za sve nastavnike rada (kao `list`) ili samo za mentora?
2. Smije li nastavnik u drugoj razini vidjeti tekst revizije napisane prije prve predaje, na kojoj je komentirao? Prijedlog: ne, samo predane revizije.
3. Treba li druga razina uopće (tekst oko sidra), ili je prva razina (spremljeni citat i kontekst) dovoljna za V11?
4. Treba li ikad spremiti premješteno sidro na poslužitelju? Ako da, prijedlog je novi zapis uz izvorni, nikad prepisivanje, kao zaseban kritični zadatak.
5. Kako se ponaša prikaz kad je predaja revizije niti kasnije povučena: vrijedi li trenutačni nastavnikov rez (prijedlog) ili rez u trenutku pisanja komentara?
