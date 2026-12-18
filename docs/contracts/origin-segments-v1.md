# Rasponi podrijetla po odlomku v1

Zadatak: SRV-KARTA-RASPON `podrijetlo-rasponi-odlomaka` (Ductus#2055, nalog c.7140935386; NF-5 PG-2, karta podrijetla). Status: **aditivno, unatrag kompatibilno** (API 1.113.0; `unknownInput` od API 1.257.0, ORIG-VRSTA-SRV; `lektaEdits` od API 1.374.0, PODRIJETLO-LEKTA-SRV). Ovisi o SRV-0910 (`work.origin-composition.get`, migracija `20261213100300`) i SRV-1230 (`work.assistant-match.*`, migracija `20261213100800`).

## Zašto

`work.origin-composition.get` daje samo udio po vrsti (`parts[{kind, percent}]`), a `evidence.origin_change` nema položaj u tekstu. Karta podrijetla (WEB-NF5-KARTA) zato ne može označiti odlomak, a `segmentRef` iz `work.assistant-match.get` ne vodi ni do kakvog raspona. Ovaj ugovor dodaje raspone jedne revizije rada.

## Načela

- Raspon kaže **odakle je tekst došao, nikad tko ga je tipkao**. Nema automatskog zaključka o autorstvu, ni ocjene, ni rangiranja; prikaz uz kartu ostaje napomena „nije dokaz autorstva” (C-6, P-1).
- Iste vrste kao `parts`, zatvoren popis istim redom: `typed`, `assistant_inserted`, `assistant_match`, `imported_file`, `pasted_known`, `pasted_unknown`.
- **Izvor unosa nije potvrđen** (ORIG-VRSTA-SRV, Daniel 9. 12. 2026., API 1.257.0): tekst koji nije potvrđen kao tipkanje, lijepljenje, uvoz ni asistent ima `kind: "pasted_unknown"` i neobvezno `unknownInput: true`. To je novo neobvezno polje, a ne sedma vrijednost `kind`, jer bi ona slomila postojeće klijente (`contracts:breaking`). Klijent koji zna samo šest vrsta takav raspon čita kao neobjašnjeno lijepljenje, nikad kao `typed`. Baza ga čuva kao vrstu `unknown_input`, a na žici se `kind: "unknown_input"` nikad ne pojavljuje.
- **Udjeli i pragovi:** `work.origin-composition.get` i pragovi broje samo `evidence.origin_change` i nikad ne čitaju raspone. Zato ih `unknownInput` ne mijenja: i dalje imaju točno šest vrsta. Posebna sedma vrsta u udjelima došla je nakon F4 u zasebnim rutama druge verzije ([origin-composition-v2.md](origin-composition-v2.md), API 1.328.0); u v1 se promjena `unknown_input` broji kao `pasted_unknown`.
- Nema teksta, tipke, vremena unosa, brzine ni izvedene mjere. **Jedina iznimka** su Lektine promjene (`lektaEdits`, niže): uz raspon nose i tekst koji je Lekta zamijenila, jer bez njega Lab ne može tekst vratiti u stanje „bez Lekte”.
- Isti odgovor za studenta vlasnika i za čitatelje rada (nastavnik kolegija, nastavnik seminarske grupe, mentor), kao `work.origin-composition.get` (C-23, `app.origin_work_access`).

## Ruta `work.origin-segments.get`

`GET /api/v1/works/{documentId}/origin-segments[?revision=n]`, pristup `owner_or_course_teacher`.

```
200 {
  revision: integer | null,            // revizija kojoj rasponi pripadaju; null kad nijedna nije zapisana
  segments: [                          // najviše 10000, redom kako su zapisani
    { blockId, start, end, kind, segmentRef, unknownInput? }
  ],
  lektaEdits: [                        // od API 1.374.0, ovaj poslužitelj ga uvijek šalje; promjene Lekte iste revizije
    { blockId, start, end, before }
  ]
}
```

| Polje          | Značenje                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `blockId`      | ID bloka revizije (`isNodeId`, UUID verzije 1 do 8)                                                               |
| `start`        | prva točka (code point) raspona u tekstu bloka iz `textBlocksOf`, od 0                                            |
| `end`          | točka iza zadnje (isključivo), veća od `start`, najviše 10 000 000                                                |
| `kind`         | vrsta iz zatvorenog popisa; raspon vezan uz promjenu koju je student naknadno objasnio čita se kao `pasted_known` |
| `segmentRef`   | `segmentRef` koji je klijent poslao u `work.assistant-match.post` za taj tekst, inače `null`                      |
| `unknownInput` | samo `true`, uz `kind: "pasted_unknown"`: izvor unosa nije potvrđen (od API 1.257.0); inače polja nema            |

- **Revizija:** bez `?revision` vraćaju se rasponi zadnje zapisane revizije; s `?revision=n` rasponi zadnje zapisane revizije koja je ≤ n. `revision` u odgovoru kaže koja je to revizija, pa klijent zna odgovaraju li rasponi tekstu koji prikazuje.
- **Razrješavanje nalaza podudaranja:** nalaz iz `work.assistant-match.get` nosi `segmentRef`; svi rasponi s istim `segmentRef` su njegov položaj (jedan `segmentRef` može pokriti više blokova).
- Rasponi istog bloka se ne preklapaju (smiju se dodirivati).
- Greške: 401 `unauthorized`; 404 `not_found` (tuđi, nepoznat ili neispravan rad, isti odgovor); 422 `invalid_input` (upit koji nije točno `?revision=n`, n cijeli broj od 0 do 2^53−1); 503 `unavailable` (i za redak koji ugovor ne dopušta).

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

## Ruta `work.origin-segments.post`

SRV-KARTA-RASPON-RUTA (Ductus#2055, varijanta A; API 1.115.0). `POST /api/v1/works/{documentId}/origin-segments`, pristup `student_owner`, zaštita mutacije kao ostale POST rute (origin, `sec-fetch-site`), `application/json`, tijelo najviše 2 MiB.

```
{ revision: integer,                  // revizija koju je student spremio
  segments: [                         // 1 do 10000
    { blockId, start, end, kind, segmentRef?, unknownInput?, changeId? }
  ],
  lektaEdits?: [                      // od API 1.374.0; 0 do 10000 promjena Lekte ove revizije
    { blockId, start, end, before }
  ] }
201 { revision, recorded }            // recorded = broj zapisanih raspona
```

- Upisuje samo student vlasnik rada. Nastavnik, mentor i bilo tko drugi dobivaju 404 kao za nepoznat rad; rasponi se čitaju samo kroz `work.origin-segments.get`.
- Jedan upis po reviziji; drugi upis iste revizije je 409 `conflict` i ništa ne mijenja.
- 422 `invalid_input`: tijelo koje nije točno ovo, prazan raspon (`end` ≤ `start`), revizija koju student nije spremio, `pasted_known` bez `changeId` ili `changeId` druge vrste ili drugog rada, preklapanje raspona istog bloka, `unknownInput` uz vrstu koja nije `pasted_unknown` ili uz `changeId`. Za `lektaEdits`: `end` < `start`, prazan raspon s praznim `before`, `before` dulji od 2000 znakova, s kontrolnim znakom (osim prijeloma retka i tabulatora) ili nepotpunim surogatom, te preklapanje promjena istog bloka.
- Ostale greške: 401 `unauthorized`, 415, 400 `invalid_json`, 413, 408, 403 (zaštita mutacije), 503 `unavailable`.

## Pohrana

Migracija `20261218100000_origin_segments.sql`:

- `evidence.origin_segment`: jedna snimka po (rad, revizija), samo dodavanje (okidač odbija `UPDATE`, `DELETE`, `TRUNCATE`), vlasnik uloga evidencije, `ENABLE` i `FORCE ROW LEVEL SECURITY`, nijedna druga uloga nema pravo na tablicu. Strani ključ na `evidence.document_revision`: raspon postoji samo za spremljenu reviziju.
- `app.work_origin_segments_record(document, revision, segments jsonb)`: samo student vlasnik (`app.origin_work_access(…, true)`), jednom po reviziji (drugi put ZD409), za reviziju koju je on spremio. Element je zatvoren skup ključeva `{blockId, start, end, kind, segmentRef?, changeId?}`. `pasted_known` samo uz `changeId` promjene te vrste; `changeId` mora biti promjena istog rada iste vrste. Sve ostalo ZD422.
- `app.work_origin_segments(document, revision)`: vlasnik i čitatelji, ZD403 za sve ostalo, ZD401 bez sesije.
- Migracija `20261221810000_origin_segment_unknown_input.sql` (ORIG-VRSTA-SRV) proširuje provjeru vrste u `evidence.origin_segment` i popis vrsta u `app.origin_segments_add` na `unknown_input`. Postojeći retci ostaju valjani, a potpis i prava funkcije se ne mijenjaju. HTTP sloj preslikava `pasted_unknown` + `unknownInput: true` u `unknown_input` i natrag. `unknown_input` nikad ne ide uz `changeId`, jer nijedna promjena podrijetla nema tu vrstu.
- Migracija `20261223020000_origin_segment_typed_check.sql` (ED-NEMOGUC-UNOS-SRV, odluka D-316) mijenja potpis u `app.work_origin_segments_record(document, revision, segments jsonb, bound integer, reserve integer)` (i `app.origin_segments_add` jednako); stari potpisi su uklonjeni. Granicu i pričuvu daje poslužitelj iz okoline (`ORIGIN_TYPED_BOUND`, `ORIGIN_TYPED_RESERVE`, `server/settings/origin-typed-bound.ts`), a ne klijent. Moraju biti zadane obje ili nijedna, granica 1–100000 i pričuva 1–1000000, inače ZD422. Poslužitelj ukupnu duljinu raspona `typed` uspoređuje s vremenom na vlastitom satu između spremljenih revizija. Kad je ne može objasniti, rasponi `typed` te revizije spremaju se kao `unknown_input`, a odgovor klijentu ostaje isti (201). GET ih zatim vraća kao `pasted_unknown` + `unknownInput: true`. Oblik na žici se ne mijenja. Ranije revizije se nikad ne mijenjaju. Provjera ne sprema ništa novo: nema novog stupca ni spremljenog ishoda provjere, a jedini trag je postojeća vrsta `unknown_input` na rasponima revizije (D-316). Niz revizija izvodi se samo iz vremena spremljenih revizija na satu poslužitelja.
- Migracija `20261224500000_lekta_edit.sql` (PODRIJETLO-LEKTA-SRV) dodaje `evidence.lekta_edit`: jedna snimka promjena Lekte po (rad, revizija), samo dodavanje, `ENABLE` i `FORCE ROW LEVEL SECURITY`, strani ključ na `evidence.document_revision`. Provjere u tablici: `start_at` ≥ 0, `end_at` ≥ `start_at`, `before_text` najviše 2000 znakova bez kontrolnih znakova osim prijeloma retka i tabulatora, i ništa zamijenjeno ničim nije dopušteno. `app.work_origin_segments_record_lekta(document, revision, segments, bound, reserve, lekta jsonb)` u jednoj transakciji zapisuje raspone (kao `app.work_origin_segments_record`) i promjene (`app.lekta_edits_add`: zatvoren skup ključeva `{blockId, start, end, before}`, nepreklapanje, ZD409 za drugi upis). HTTP sloj od API 1.374.0 uvijek zove tu funkciju, a bez promjena joj šalje `[]`. `app.work_lekta_edits(document, revision)` čita promjene točno te revizije, uz isti pristup kao `app.work_origin_segments`.
- pgTAP: `db/main/tests/337-origin-typed-check.sql`, `db/main/tests/246-origin-segments.sql`, `db/main/tests/398-lekta-edit.sql` i retci u `030-institution-access-matrix.sql`.

## Poznate granice

- Rasponi su ono što je klijent zabilježio, kao i `work_origin_record` (SRV-0910): poslužitelj provjerava oblik, vlasništvo, spremljenu reviziju i nepreklapanje, ali ne uspoređuje raspone s tekstom revizije (granice bloka nisu provjerene na poslužitelju).
- Upis raspona ide rutom `work.origin-segments.post` (SRV-KARTA-RASPON-RUTA). Upis promjena podrijetla iz SRV-0910 ima HTTP rute od API 1.328.0 (`work.origin-changes.post`, `work.origin-change-explanation.post`, [origin-composition-v2.md](origin-composition-v2.md)), pa klijent dobiva `changeId` i objašnjenjem lijepljenja i `pasted_known`.
- Promjene Lekte su ono što je klijent zabilježio. Poslužitelj ne uspoređuje `before` ni raspon s tekstom revizije, jer tekst revizije ovdje nema. Izmišljeni `before` može smanjiti udio koji Lab vidi kao zadržan.
- Tijelo je ograničeno na 2 MiB, pa 10000 raspona stane samo kad su kratki (oko 200 bajtova po rasponu).
- Prazna revizija nema snimku (najmanje jedan raspon), pa za nju čitanje vraća prethodnu zapisanu reviziju; `revision` u odgovoru to pokazuje.
