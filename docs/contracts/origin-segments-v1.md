# Rasponi podrijetla po odlomku v1

Zadatak: SRV-KARTA-RASPON `podrijetlo-rasponi-odlomaka` (Ductus#2055, nalog c.7140935386; NF-5 PG-2, karta podrijetla). Status: **aditivno, unatrag kompatibilno** (API 1.113.0; `unknownInput` od API 1.257.0, ORIG-VRSTA-SRV; `lektaEdits` od API 1.374.0, PODRIJETLO-LEKTA-SRV; `note` od API 1.503.0, ED-POB-37, uz postavku „Rasponi bilješki” niže). Ovisi o SRV-0910 (`work.origin-composition.get`, migracija `20261213100300`) i SRV-1230 (`work.assistant-match.*`, migracija `20261213100800`).

## Zašto

`work.origin-composition.get` daje samo udio po vrsti (`parts[{kind, percent}]`), a `evidence.origin_change` nema položaj u tekstu. Karta podrijetla (WEB-NF5-KARTA) zato ne može označiti odlomak, a `segmentRef` iz `work.assistant-match.get` ne vodi ni do kakvog raspona. Ovaj ugovor dodaje raspone jedne revizije rada.

## Načela

- Raspon kaže **odakle je tekst došao, nikad tko ga je tipkao**. Nema automatskog zaključka o autorstvu, ni ocjene, ni rangiranja; prikaz uz kartu ostaje napomena „nije dokaz autorstva” (C-6, P-1).
- Iste vrste kao `parts`, zatvoren popis istim redom: `typed`, `assistant_inserted`, `assistant_match`, `imported_file`, `pasted_known`, `pasted_unknown`.
- **Izvor unosa nije potvrđen** (ORIG-VRSTA-SRV, Daniel 9. 12. 2026., API 1.257.0): tekst koji nije potvrđen kao tipkanje, lijepljenje, uvoz ni asistent ima `kind: "pasted_unknown"` i neobvezno `unknownInput: true`. To je novo neobvezno polje, a ne sedma vrijednost `kind`, jer bi ona slomila postojeće klijente (`contracts:breaking`). Klijent koji zna samo šest vrsta takav raspon čita kao neobjašnjeno lijepljenje, nikad kao `typed`. Baza ga čuva kao vrstu `unknown_input`, a na žici se `kind: "unknown_input"` nikad ne pojavljuje.
- **Udjeli i pragovi:** `work.origin-composition.get` i pragovi broje samo `evidence.origin_change` i nikad ne čitaju raspone. Zato ih `unknownInput` ne mijenja: i dalje imaju točno šest vrsta. Posebna sedma vrsta u udjelima došla je nakon F4 u zasebnim rutama druge verzije ([origin-composition-v2.md](origin-composition-v2.md), API 1.328.0); u v1 se promjena `unknown_input` broji kao `pasted_unknown`. Udjele iz samih raspona daje zasebna ruta `work.origin-shares.get` (API 1.453.0, [origin-shares-v1.md](origin-shares-v1.md)); stare rute zato ne kazuju ništa o rasponima, a njihov ishod „u skladu” i osnovica 0 ne znače da je išta provjereno.
- Nema teksta, tipke, vremena unosa, brzine ni izvedene mjere. **Jedina iznimka** su Lektine promjene (`lektaEdits`, niže): uz raspon nose i tekst koji je Lekta zamijenila, jer bez njega Lab ne može tekst vratiti u stanje „bez Lekte”.
- Isti odgovor za studenta vlasnika i za čitatelje rada (nastavnik kolegija, nastavnik seminarske grupe, mentor), kao `work.origin-composition.get` (C-23, `app.origin_work_access`).

## Ruta `work.origin-segments.get`

`GET /api/v1/works/{documentId}/origin-segments[?revision=n]`, pristup `owner_or_course_teacher`.

```
200 {
  revision: integer | null,            // revizija kojoj rasponi pripadaju; null kad nijedna nije zapisana
  segments: [                          // najviše 10000, redom kako su zapisani
    { blockId, start, end, kind, segmentRef, note?, unknownInput? }
  ],
  lektaEdits: [                        // od API 1.374.0, ovaj poslužitelj ga uvijek šalje; promjene Lekte iste revizije
    { blockId, start, end, before }
  ]
}
```

| Polje          | Značenje                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `blockId`      | ID bloka revizije (`isNodeId`, UUID verzije 1 do 8)                                                                                      |
| `start`        | prva točka (code point) raspona u tekstu bloka iz `textBlocksOf`, od 0                                                                   |
| `end`          | točka iza zadnje (isključivo), veća od `start`, najviše 10 000 000                                                                       |
| `kind`         | vrsta iz zatvorenog popisa; raspon vezan uz promjenu koju je student naknadno objasnio čita se kao `pasted_known`                        |
| `segmentRef`   | `segmentRef` koji je klijent poslao u `work.assistant-match.post` za taj tekst, inače `null`                                             |
| `unknownInput` | samo `true`, uz `kind: "pasted_unknown"`: izvor unosa nije potvrđen (od API 1.257.0); inače polja nema                                   |
| `note`         | samo za raspon bilješke: njezin redni broj među bilješkama (fusnotama) tog bloka u toj reviziji, od 0 (od API 1.503.0); inače polja nema |

- **Revizija:** bez `?revision` vraćaju se rasponi zadnje zapisane revizije; s `?revision=n` rasponi zadnje zapisane revizije koja je ≤ n. `revision` u odgovoru kaže koja je to revizija, pa klijent zna odgovaraju li rasponi tekstu koji prikazuje.
- **Razrješavanje nalaza podudaranja:** nalaz iz `work.assistant-match.get` nosi `segmentRef`; svi rasponi s istim `segmentRef` su njegov položaj (jedan `segmentRef` može pokriti više blokova).
- Rasponi istog teksta (bloka ili jedne bilješke) se ne preklapaju (smiju se dodirivati).
- Greške: 401 `unauthorized`; 404 `not_found` (tuđi, nepoznat ili neispravan rad, isti odgovor); 422 `invalid_input` (upit koji nije točno `?revision=n`, n cijeli broj od 0 do 2^53−1); 503 `unavailable` (i za redak koji ugovor ne dopušta).

## Rasponi bilješki (`note`)

ED-POB-37 (API 1.503.0, migracija `20261229140000_origin_segment_note.sql`). Raspon smije pripadati bilješci (fusnoti) bloka.

- `note` je redni broj bilješke u bloku te revizije, od 0 do 999999. Broje se samo bilješke, ne i drugi atomi. Vrijedi samo za reviziju kojoj raspon pripada: kad se bilješka doda ili premjesti, u sljedećoj reviziji ima drugi broj.
- Uz `note` su `start` i `end` točke (code point) u polju `text` te bilješke. Bez `note` sve je kao prije, a atom u tekstu bloka i dalje ima 0 znakova.
- Kad bilješka ima i oblikovani sadržaj (`content`), i dalje se broji njezin `text`. Navod unutar bilješke nema svoj raspon.
- Preklapanje se gleda unutar istog teksta: raspon bloka i raspon njegove bilješke, ili rasponi dviju bilješki, smiju imati iste točke.
- `note` koji nije cijeli broj od 0 do 999999 je 422. Bilješka koje u reviziji nema i `end` iza kraja njezina teksta zapisuju se kao i raspon izvan bloka: revizija tada nema udjela (`mismatch`, [origin-shares-v1.md](origin-shares-v1.md)).
- Provjera ukupne duljine raspona `typed` (D-316) ostaje ista i zbraja i raspone bilješki.
- **Bilješka kojoj način unosa nije zabilježen** (npr. napisana prije nego što je uređivač slao `note`): klijent joj šalje raspon s `kind: "pasted_unknown"` i `unknownInput: true`. Prikaz je tada „način unosa nije zabilježen”, odvojeno od neobjašnjenog lijepljenja.

### Postavka i red objave

Poslužitelj prima i šalje `note` samo uz `ORIGIN_SEGMENT_NOTES=on` (`server/settings/origin-segment-notes.ts`). Zadano je isključeno; u repou nije uključeno ni za jedno okruženje, a uključivanje je radnja pri objavi uz odobrenje vlasnika. Dok je isključeno, raspon s `note` je 422, a odgovori su bajt po bajt kao prije.

1. Objavljen je poslužitelj s isključenom postavkom.
2. Objavljen je web koji čita `note` i `countVersion`. **Prije toga se postavka ne uključuje:** web odbija odgovor s poljem koje ne poznaje.
3. Postavka se uključuje, pa web počinje slati `note`.

Kartica otvorena prije koraka 2 do osvježavanja kartu rada koji ima raspon bilješke čita kao nedostupnu; zapisani podaci se ne mijenjaju. Ako se postavka poslije isključi, zapisani rasponi bilješki ostaju u bazi, a karta ih izostavlja, jer bi bez `note` izgledali kao rasponi bloka. Udjeli tih revizija i dalje broje bilješke i to kazuju (`countVersion: 2`).

Kad revizija ima **samo** raspone bilješki, `work.origin-segments.get` uz isključenu postavku odgovara kao da nijedna nije zapisana (`revision: null`, bez `lektaEdits`), a `work.origin-shares.get` istu reviziju i dalje navodi kao zapisanu. Karta tada tvrdi manje nego što zapis zna; klijent je prikazuje kao da karte nema, ne kao da je tekst bez zapisa. Ponovno uključivanje postavke vraća i kartu.

## Promjene Lekte (`lektaEdits`)

PODRIJETLO-LEKTA-SRV (API 1.374.0, migracija `20261224500000_lekta_edit.sql`). Za svaku promjenu koju je Lekta napravila, a koja stoji u reviziji, bilježe se raspon i tekst koji je zamijenila. To je ulaz za `withoutLekta` u Labu (`ductura/Lab` `shared/paste-sign.ts`, `LektaEdit { blockId, start, end, before }`). Prije mjerenja koliko je student preradio zalijepljeni tekst, Lab vraća svaku Lektinu promjenu, pa se Lektine promjene ne broje kao studentove.

| Polje     | Značenje                                                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `blockId` | ID bloka revizije, kao u rasponu                                                                                                                |
| `start`   | prva točka (code point) Lektinog teksta u tekstu bloka revizije, od 0, kao `start` raspona                                                      |
| `end`     | točka iza Lektinog teksta (isključivo), ≥ `start`, najviše 10 000 000; `start` = `end` znači da je Lekta brisala                                |
| `before`  | tekst koji je Lekta zamijenila, doslovno; najviše 2000 znakova, bez kontrolnih znakova osim prijeloma retka i tabulatora; prazan znači umetanje |

- Promjene istog bloka se ne preklapaju (smiju se dodirivati). Dvije promjene ne smiju počinjati u istoj točki ako je jedna od njih prazan raspon. Promjena koja ništa ne mijenja (prazan raspon i prazan `before`) nije dopuštena.
- Zapisuju se samo zajedno s rasponima iste revizije, u istom pozivu, i nikad naknadno. GET vraća promjene točno one revizije koju vraća (`revision`), a bez revizije praznu listu.
- `before` je tekst rada, pa ga čitaju samo oni koji čitaju i raspone: student vlasnik i čitatelji rada (`app.origin_work_access`). Promjena kaže što je Lekta promijenila, nikad tko je napisao ostatak.
- Poslužitelj prije upisa provjerava svaku promjenu prema spremljenom tekstu (PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV, `server/domain/document/lekta-check.ts`), a ne vjeruje klijentu. Tekst bloka su njegovi tekstni čvorovi bez oznaka, atom (navod, bilješka, unakrsna poveznica, formula) bez znakova, odlomci okvira v4 na svom mjestu. Raspon mora stajati u bloku revizije (blok postoji, `end` ≤ duljina teksta bloka). `before` mora biti tekst koji je ondje stajao, na jedan od dva načina:
  - **nova promjena** (korak iz revizije R−1 u R): kad se poništi svaka nova promjena bloka, `before` leži u dijelu u kojem se tekst bloka u R−1 i R slaže (zajednički početak ili zajednički kraj), pa R−1 ondje ima točno taj tekst;
  - **prenesena promjena**: ista promjena (isti `before`) zabilježena je s revizijom R−1 na mjestu na koje se preslikava, a Lektin tekst leži u dijelu koji se nije mijenjao. Zapis R−1 provjeren je na isti način kad je upisan.

  Sve ostalo je 422 i ne upisuje se ništa, ni rasponi. Zato klijent sprema reviziju prije nego što primijeni Lektinu promjenu: ako je student isti tekst napisao i Lekta ga ispravila unutar jednog spremanja, R−1 taj tekst nema i promjena se odbija.

## Ruta `work.origin-segments.post`

SRV-KARTA-RASPON-RUTA (Ductus#2055, varijanta A; API 1.115.0). `POST /api/v1/works/{documentId}/origin-segments`, pristup `student_owner`, zaštita mutacije kao ostale POST rute (origin, `sec-fetch-site`), `application/json`, tijelo najviše 2 MiB.

```
{ revision: integer,                  // revizija koju je student spremio
  segments: [                         // 1 do 10000
    { blockId, start, end, kind, note?, segmentRef?, unknownInput?, changeId? }
  ],
  lektaEdits?: [                      // od API 1.374.0; 0 do 10000 promjena Lekte ove revizije
    { blockId, start, end, before }
  ] }
201 { revision, recorded }            // recorded = broj zapisanih raspona
```

- Upisuje samo student vlasnik rada. Nastavnik, mentor i bilo tko drugi dobivaju 404 kao za nepoznat rad; rasponi se čitaju samo kroz `work.origin-segments.get`.
- Jedan upis po reviziji; drugi upis iste revizije je 409 `conflict` i ništa ne mijenja.
- 422 `invalid_input`: tijelo koje nije točno ovo, prazan raspon (`end` ≤ `start`), revizija koju student nije spremio, `pasted_known` bez `changeId` ili `changeId` druge vrste ili drugog rada, preklapanje raspona istog bloka ili iste bilješke, `note` koji nije cijeli broj od 0 do 999999 ili je postavka isključena, `unknownInput` uz vrstu koja nije `pasted_unknown` ili uz `changeId`. Za `lektaEdits`: `end` < `start`, prazan raspon s praznim `before`, `before` dulji od 2000 znakova, s kontrolnim znakom (osim prijeloma retka i tabulatora) ili nepotpunim surogatom, te preklapanje promjena istog bloka; promjena koja ne stoji prema spremljenom tekstu revizije i revizije prije nje (gore), i revizija bez spremljenog teksta.
- Ostale greške: 401 `unauthorized`, 415, 400 `invalid_json`, 413, 408, 403 (zaštita mutacije), 503 `unavailable`.

## Pohrana

Migracija `20261218100000_origin_segments.sql`:

- `evidence.origin_segment`: jedna snimka po (rad, revizija), samo dodavanje (okidač odbija `UPDATE`, `DELETE`, `TRUNCATE`), vlasnik uloga evidencije, `ENABLE` i `FORCE ROW LEVEL SECURITY`, nijedna druga uloga nema pravo na tablicu. Strani ključ na `evidence.document_revision`: raspon postoji samo za spremljenu reviziju.
- `app.work_origin_segments_record(document, revision, segments jsonb)`: samo student vlasnik (`app.origin_work_access(…, true)`), jednom po reviziji (drugi put ZD409), za reviziju koju je on spremio. Element je zatvoren skup ključeva `{blockId, start, end, kind, segmentRef?, changeId?}`. `pasted_known` samo uz `changeId` promjene te vrste; `changeId` mora biti promjena istog rada iste vrste. Sve ostalo ZD422.
- `app.work_origin_segments(document, revision)`: vlasnik i čitatelji, ZD403 za sve ostalo, ZD401 bez sesije.
- Migracija `20261221810000_origin_segment_unknown_input.sql` (ORIG-VRSTA-SRV) proširuje provjeru vrste u `evidence.origin_segment` i popis vrsta u `app.origin_segments_add` na `unknown_input`. Postojeći retci ostaju valjani, a potpis i prava funkcije se ne mijenjaju. HTTP sloj preslikava `pasted_unknown` + `unknownInput: true` u `unknown_input` i natrag. `unknown_input` nikad ne ide uz `changeId`, jer nijedna promjena podrijetla nema tu vrstu.
- Migracija `20261223020000_origin_segment_typed_check.sql` (ED-NEMOGUC-UNOS-SRV, odluka D-316) mijenja potpis u `app.work_origin_segments_record(document, revision, segments jsonb, bound integer, reserve integer)` (i `app.origin_segments_add` jednako); stari potpisi su uklonjeni. Granicu i pričuvu daje poslužitelj iz okoline (`ORIGIN_TYPED_BOUND`, `ORIGIN_TYPED_RESERVE`, `server/settings/origin-typed-bound.ts`), a ne klijent. Moraju biti zadane obje ili nijedna, granica 1–100000 i pričuva 1–1000000, inače ZD422. Poslužitelj ukupnu duljinu raspona `typed` uspoređuje s vremenom na vlastitom satu između spremljenih revizija. Kad je ne može objasniti, rasponi `typed` te revizije spremaju se kao `unknown_input`, a odgovor klijentu ostaje isti (201). GET ih zatim vraća kao `pasted_unknown` + `unknownInput: true`. Oblik na žici se ne mijenja. Ranije revizije se nikad ne mijenjaju. Provjera ne sprema ništa novo: nema novog stupca ni spremljenog ishoda provjere, a jedini trag je postojeća vrsta `unknown_input` na rasponima revizije (D-316). Niz revizija izvodi se samo iz vremena spremljenih revizija na satu poslužitelja.
- Migracija `20261224500000_lekta_edit.sql` (PODRIJETLO-LEKTA-SRV) dodaje `evidence.lekta_edit`: jedna snimka promjena Lekte po (rad, revizija), samo dodavanje, `ENABLE` i `FORCE ROW LEVEL SECURITY`, strani ključ na `evidence.document_revision`. Provjere u tablici: `start_at` ≥ 0, `end_at` ≥ `start_at`, `before_text` najviše 2000 znakova bez kontrolnih znakova osim prijeloma retka i tabulatora, i ništa zamijenjeno ničim nije dopušteno. `app.work_origin_segments_record_lekta(document, revision, segments, bound, reserve, lekta jsonb)` u jednoj transakciji zapisuje raspone (kao `app.work_origin_segments_record`) i promjene (`app.lekta_edits_add`: zatvoren skup ključeva `{blockId, start, end, before}`, nepreklapanje, ZD409 za drugi upis). HTTP sloj od API 1.374.0 uvijek zove tu funkciju, a bez promjena joj šalje `[]`. `app.work_lekta_edits(document, revision)` čita promjene točno te revizije, uz isti pristup kao `app.work_origin_segments`.
- Migracija `20261225300000_lekta_revision_texts.sql` (PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV) dodaje `app.work_lekta_revision_texts(document, revision)`: samo student vlasnik (`app.origin_work_access(…, true)`; nastavnik i svi ostali ZD403, ZD401 bez sesije, ZD422 za reviziju izvan 0 do 2^53−1; od migracije `20261227700000` i sadašnji član tima zajedničkog dokumenta, samo čitanje, a zapis podrijetla ostaje vlasniku) čita spremljeni tekst (`evidence.document_checkpoint`) revizije i revizije prije nje, svaki samo dok mu bajtovi daju sažetak revizije. Ne piše ništa. HTTP sloj je zove u istoj transakciji kao upis, prije njega: kad `lektaEdits` nije prazan radi provjere promjena, a od API 1.453.0 pri svakom upisu radi duljine blokova. Uz promjene zatim čita promjene zabilježene s revizijom prije (`app.work_lekta_edits`).
- Migracija `20261227850000_origin_shares.sql` (ORIG-UPIS, OU-1a) dodaje uz snimku duljinu teksta revizije (`text_characters`) i podatak stoje li svi rasponi u svojim blokovima (`fits_text`). HTTP sloj od API 1.453.0 zove `app.work_origin_segments_record_text(document, revision, segments, bound, reserve, lekta, blocks jsonb)`, gdje je `blocks` duljina svakog bloka spremljenog teksta koju je izbrojio poslužitelj. Tijelo zahtjeva i odgovor se ne mijenjaju: raspon izvan teksta i dalje se zapisuje, ali revizija tada nema udjela ([origin-shares-v1.md](origin-shares-v1.md)).
- Migracija `20261229140000_origin_segment_note.sql` (ED-POB-37) dodaje stupce `note` i `count_version` (način brojanja: `NULL` samo blokovi, 2 i bilješke). Prijašnji retci ostaju kakvi jesu. Uz uključenu postavku HTTP sloj zove `app.work_origin_segments_record_notes(…, blocks, notes jsonb)` i `app.work_origin_segments_notes(document, revision)`, a duljine bilješki broji poslužitelj iz spremljenog teksta. Bez nje zove iste funkcije kao prije. Pristup je isti; nema nove tablice ni politike.
- pgTAP: `db/main/tests/534-origin-segment-note.sql`, `db/main/tests/508-origin-shares.sql`, `db/main/tests/337-origin-typed-check.sql`, `db/main/tests/246-origin-segments.sql`, `db/main/tests/398-lekta-edit.sql`, `db/main/tests/409-lekta-revision-texts.sql` i retci u `030-institution-access-matrix.sql`.

## Poznate granice

- Rasponi su ono što je klijent zabilježio, kao i `work_origin_record` (SRV-0910): poslužitelj provjerava oblik, vlasništvo, spremljenu reviziju i nepreklapanje, a od API 1.453.0 i stoje li u tekstu revizije (`fits_text`). Ne uspoređuje vrstu raspona s potpisanim zapisom rada.
- Upis raspona ide rutom `work.origin-segments.post` (SRV-KARTA-RASPON-RUTA). Upis promjena podrijetla iz SRV-0910 ima HTTP rute od API 1.328.0 (`work.origin-changes.post`, `work.origin-change-explanation.post`, [origin-composition-v2.md](origin-composition-v2.md)), pa klijent dobiva `changeId` i objašnjenjem lijepljenja i `pasted_known`.
- Promjene Lekte poslužitelj od PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV provjerava prema spremljenom tekstu (gore). Ne može provjeriti da je promjenu napravila baš Lekta, a ne student: tvrdnja da je Lekta napravila studentovu promjenu ide protiv studenta, jer Lab tu promjenu poništava prije mjerenja dorade. Promjene upisane prije te provjere (prenesene u novu reviziju) poslužitelj uzima kakve jesu.
- Ako revizija prije nema spremljen tekst (npr. nakon prorjeđivanja kontrolnih točaka, 4.10 t. 5), promjene se ne mogu provjeriti i upis s njima je 422.
- Tijelo je ograničeno na 2 MiB, pa 10000 raspona stane samo kad su kratki (oko 200 bajtova po rasponu).
- Prazna revizija nema snimku (najmanje jedan raspon), pa za nju čitanje vraća prethodnu zapisanu reviziju; `revision` u odgovoru to pokazuje.
