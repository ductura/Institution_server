# Studentov Studio na poslužitelju (STUDIO-UGR-S7)

Zadatak: STUDIO-UGR-S7 (`Risk: critical`). Plan je u ductura/.github `docs/plan/STUDIO-UGRADNJA.md`, §5 t. 2 i §6. Daniel ga je odobrio 19. 12. 2026. Nalog orkestratora je na Ductus#2077.

**Status: POTVRĐENO 20. 12. 2026.** (Daniel: „Može sve” na preporuke S-1 do S-6 na kraju dokumenta; zapis na SRV#1834). Ovo je ugovor bez koda; implementacija ide zasebnim PR-om prema njemu.

## Problem

Studio (`packages/app/public/studio60/` u Institution_front_web_chrome) sve bilješke drži u jednoj bilježnici. To je JSON objekt s jednim podobjektom po alatu: dnevnik odluka, karta argumenata, matrica literature, pojmovnik, bilješke uz izvore, priprema obrane i drugo.

- **Kod nastavnika** bilježnica već ide na poslužitelj. Ugrađeni `review.html` šalje `studio-save`, a aplikacija to sprema rutom `teacher.studio.put` (`collaboration.teacher_studio`, migracija 20261223840000). Tako je jedno stanje po nastavniku i radu, do 256 KiB, s revizijom i opsegom računa.
- **Kod studenta** Studio ulazi u aplikaciju tek korakom S3. Ogledne stranice danas spremaju u `localStorage` (`ductura.studio30.v1.<izdanje>`), bez id-a rada i osobe. U pilotu bi bilješke ostale na jednom uređaju i u istom pregledniku bile bi zajedničke svim radovima.

Cilj je da student ima svoju privatnu bilježnicu Studija po radu, na poslužitelju, istim mostom i istim oblikom kao nastavnik.

## Načela

- **Bilježnica je studentova privatna radna bilješka, ne dio rada.** Ne ulazi u evidenciju, predaju, izvoz rada, sastav podrijetla ni u bilo što što vidi nastavnik. Ništa iz nje ne ulazi u rad samo od sebe (plan §5 t. 1). Prijenos teksta u rad je S4 i ide kroz evidenciju.
- **Pristup nastaje iz odnosa (C-23).** Bilježnicu čita i piše samo student kojem je rad njegov, i to dok je u tom odnosu prema radu. Nastavnik, mentor, administrator i operater je ne čitaju nijednom rutom. Dijeljenje s mentorom ide samo kroz postojeći `work.studio-exchange` (trake `portfolio`, `audio`, `mentors`), kao izričita radnja studenta.
- **Isti oblik kao nastavnička bilježnica.** Klijent koristi isti `studio-sync` i isti most (`studio-save`). Razlikuje se samo put rute i uloga.
- **Bez zvuka i slika.** Glasovne bilješke imaju svoju traku (`studio-exchange/audio`). Klijent ih već uklanja prije `studio-save`; poslužitelj odbija stanje koje ih ipak nosi.

## Rute

| Ruta                 | Put                                     | Pristup                                                                                  |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `student.studio.get` | `GET /api/v1/works/{documentId}/studio` | student kojem je rad njegov (`access`: `student_owner`; u bazi `actor_role` = `student`) |
| `student.studio.put` | `PUT /api/v1/works/{documentId}/studio` | isto, uz zaštitu promjene (`MUTATION_GUARD`)                                             |

Oblik je bajt po bajt kao `teacher.studio.*` (`server/contracts/routes/teacher-studio.ts`):

- Odgovor: `{revision, state, scope}`. `state` je JSON objekt zapisan kao niz, najviše 256 KiB u UTF-8 (`STUDIO_STATE_BYTES`). `scope` je `^[0-9a-f]{64}$`: opseg računa, kao kod nastavnika.
- Prvo čitanje daje `revision` 0 i `"{}"`.
- `PUT` šalje `{revision, state, scope}`: zadnju pročitanu reviziju i opseg. Zastarjela revizija ili promijenjen račun daju 409. Tijelo je najviše `2 × 256 KiB + 1024` bajtova.
- Greške za `GET`: 401; 404 za tuđ, nepoznat i neispravan rad, uvijek isti; 503 (kao `teacher.studio.get`).
- Greške za `PUT`: iste, uz 409, 415, 400, 422 i `MUTATION_GUARD`.

**Granice stanja (422).** Uz granice nastavničke bilježnice (JSON objekt, 256 KiB) poslužitelj odbija i stanje koje sadrži `data:` URL s base64 sadržajem (zvuk, slika, PDF). Provjera je podniz `;base64,` iza `data:` bilo gdje u stanju, nad vrijednostima nakon dekodiranja JSON escapea i bez obzira na velika i mala slova, pa je `data\u003aaudio/webm\u003bbase64,…` također 422. Klijent je već uklanja za `creative.voice` (`core.js`), pa ova provjera samo osigurava da se medij ne spremi tim putem.

## Baza (implementacijski PR)

- `collaboration.student_studio (institution_id, document_id, assignment_id, owner_id, revision, state)`, s ključem `(document_id, institution_id, owner_id)`. `owner_id` je osoba koja radi (`actor.user_id` iz sesije), ne vlasnik rada (`scope.principal_id`): tako svaki član tima ima svoju bilježnicu (S-1), a čišćenje briše sve bilježnice rada po `document_id`. Isti CHECK-ovi kao `teacher_studio`: revizija, `octet_length(state) <= 262144` i `state IS JSON OBJECT`. Dodaje se CHECK bez `data:…;base64,`.
- Forsirani RLS, samo vlasnikova politika (`ductus_identity`), bez izravnog pristupa za `ductus_app`. Redci idu u pgTAP matricu (002, 030).
- `collaboration.get_student_studio(text)` i `collaboration.save_student_studio(text, bigint, text)`: `SECURITY DEFINER`, `search_path = ''`, EXECUTE samo za `ductus_app`. Ustanova, rad i vlasnik dolaze iz `document_scope` i sesije (`require_actor`), nikad iz zahtjeva. Usporedba revizije i zapis su atomarni, kao u `save_teacher_studio`.
- Čuvanje prati rad: `collaboration.delete_student_studio(text, uuid)` za `ductus_retention`. Proširenje `collaboration.purge_orphan_work_data()` treba i ovu tablicu, sa zaštitom za pravni zastoj (legal hold).
- Bilježnica ulazi u studentov izvoz vlastitih podataka (`profile.my-data-exports.post`) kao zaseban dio, jer je osobni podatak studenta (S-4).
- Nijedna postojeća funkcija ne mijenja odgovor.

## Testovi koje implementacija mora imati (prije koda)

| Oznaka | Test                                                                                                                                                                                          |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1     | Prvo čitanje: `revision` 0 i `"{}"`; `PUT` s revizijom 0 daje 1; drugi `PUT` s 0 je 409; s 1 daje 2.                                                                                          |
| T2     | Matrica pristupa: student vlasnik čita i piše. Nastavnik rada, mentor, kolega iz kolegija, administrator ustanove i student druge ustanove dobivaju 404, isti odgovor kao nepoznat rad.       |
| T3     | Nastavnička i studentska bilježnica istog rada ne vide jedna drugu (`teacher.studio.get` ne vraća studentovu i obrnuto).                                                                      |
| T4     | Granice: 256 KiB prolazi, jedan bajt više je 422; niz koji nije JSON objekt je 422; `data:audio/webm;base64,…` bilo gdje u stanju, i u obliku s JSON escapeom, je 422 i ništa se ne zapisuje. |
| T5     | Promijenjen račun (`scope`) je 409.                                                                                                                                                           |
| T6     | Predaja, evidencija, izvoz rada i sastav podrijetla bajt su isti sa spremljenom bilježnicom i bez nje.                                                                                        |
| T7     | Brisanje rada i čišćenje siročadi brišu bilježnicu; pravni zastoj je čuva.                                                                                                                    |
| T8     | Izvoz vlastitih podataka sadrži bilježnicu studenta i ničiju drugu.                                                                                                                           |
| T9     | Vektori ugovora za obje rute sa svim kodovima grešaka; scenarij dev-servera.                                                                                                                  |

## Pitanja za vlasnika i preporuke

- **S-1 (potvrđeno). Čija je bilježnica u timskom radu?** Preporuka: **svaki član tima ima svoju**, s ključem po osobi kao kod nastavnika (`author_id`). Zajednička bilježnica traži spajanje istodobnih izmjena, a to Studio danas ne radi. Ako `actor_role` članu tima ne daje `student`, timski rad ostaje izvan opsega do zasebnog koraka, a ruta tada daje 404.
- **S-2 (potvrđeno). Vidi li je nastavnik?** Preporuka: **ne.** Bilježnica je kao `work.self-note`: studentovo privatno razmišljanje. Što student želi pokazati, dijeli kroz `studio-exchange`.
- **S-3 (potvrđeno). Šifrirati na klijentu, kao zapečaćene bilješke (`work.sealed-self-note`)?** Preporuka: **ne za pilot.** Studio mora raditi i na drugom uređaju bez ključa, a nastavnička bilježnica također nije šifrirana. Zaštita su RLS, nikakav pristup osim vlasnika i brisanje s radom. Moguć je kasniji korak.
- **S-4 (potvrđeno). Izvoz vlastitih podataka.** Preporuka: **da, zaseban dio izvoza.** To je studentov osobni zapis.
- **S-5 (potvrđeno). Nakon predaje.** Preporuka: **bilježnica ostaje upisiva** dok rad postoji i student je u odnosu, jer nije dio predanog rada. Predani rad ostaje samo za čitanje (plan §5 t. 3).
- **S-6 (potvrđeno). Rečenica u prozoru.** Plan §5 t. 2 za pilot predviđa „Bilješke Studija čuvaju se na ovom uređaju”. Kad S7 bude spojen, tekst postaje „Bilješke Studija čuvaju se uz tvoj rad i vidiš ih samo ti.” Tekst sučelja je posao WEB-a, uz provjeru rječnika.
