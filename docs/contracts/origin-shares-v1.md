# Udjeli podrijetla iz raspona v1

Zadatak: ORIG-UPIS, korak OU-1a (plan napada Ductus#2106). Status: **aditivno, unatrag kompatibilno** (API 1.453.0; `countVersion` od API 1.503.0, ED-POB-37). Ovisi o [origin-segments-v1.md](origin-segments-v1.md).

## Zašto

Uređivač uz svako spremanje zapisuje raspone podrijetla (`work.origin-segments.post`), a rute sastava i pragova ([origin-composition-v2.md](origin-composition-v2.md)) broje promjene iz `work.origin-changes.post`, koje uređivač ne šalje. Zato su njihovi udjeli prazni i kad je podrijetlo cijelog teksta zapisano. Ova ruta daje udjele iz samih raspona i uz njih uvijek kaže koliko teksta rasponi pokrivaju. Stare rute ostaju kakve jesu, s istim odgovorom.

## Ruta `work.origin-shares.get`

`GET /api/v1/works/{documentId}/origin-shares[?revision=n]`, pristup `owner_or_course_teacher` (isti kao rasponi, C-23; student i čitatelji rada dobivaju isti odgovor).

```
200 {
  shownRevision: integer,              // revizija o kojoj odgovor govori
  revision: integer | null,            // zapisana revizija čiji su rasponi; najviše shownRevision
  state,                               // kako se udjeli smiju čitati, niže
  basisCharacters: integer,            // osnovica postotaka
  textCharacters: integer | null,      // duljina teksta revizije shownRevision; null kad nije poznata
  parts: [ { kind, percent, characters } × 7 ],
  comparedWithSignedRecord: false,     // rasponi nisu uspoređeni s potpisanim zapisom
  countVersion?: 1 | 2                 // što je ušlo u brojanje, niže
}
```

- **Revizija:** `?revision=n` ako je zadana. Inače predana revizija dok je predaja ovog rada na snazi (nije povučena), a bez predaje zadnja.
- **Vrste** su uvijek svih sedam, redom kao u `work.origin-composition-second.get`. Raspon vezan uz promjenu koju je student objasnio čita se kao `pasted_known`.
- Znakovi su točke (code point), kao u rasponima. `percent = round(100 × characters / basisCharacters, 1)`.
- Greške: 401 `unauthorized`; 404 `not_found`; 422 `invalid_input` (upit koji nije točno `?revision=n` ili revizija koje rad nema); 503 `unavailable`.

| `state`          | Kad                                                                          | Udjeli                                                                |
| ---------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `complete`       | svaki znak teksta ima raspon                                                 | od cijelog teksta                                                     |
| `partial`        | dio teksta nema raspon                                                       | od cijelog teksta, pa zbroj nije 100; ostatak je „bez zapisa”         |
| `older_revision` | rasponi pripadaju ranijoj reviziji                                           | samo od zapisanog teksta; pokrivenost nije poznata                    |
| `unknown_length` | duljina teksta nije zapisana (zapisi prije API 1.453.0, revizija bez teksta) | samo od zapisanog teksta; pokrivenost nije poznata                    |
| `mismatch`       | neki raspon stoji izvan teksta svoje revizije                                | nema ih (sve 0)                                                       |
| `shared_work`    | u toj reviziji ili prije nje pisao je još netko iz tima                      | nema ih (sve 0), `revision` je `null`, `textCharacters` ako je poznat |
| `none`           | ništa nije zapisano                                                          | nema ih (sve 0), `revision` je `null`                                 |

## Način brojanja (`countVersion`)

ED-POB-37. Način brojanja zapisuje se uz raspone i poslije se ne mijenja:

- **1**: broji se samo tekst blokova. Tako su brojani svi zapisi prije API 1.503.0 i svi zapisani dok je postavka bilješki isključena ([origin-segments-v1.md](origin-segments-v1.md), „Rasponi bilješki”).
- **2**: broji se i tekst bilješki, u brojniku i u osnovici.

Stari zapisi se ne preračunavaju. Polje se šalje kad je postavka uključena i uvijek uz način 2; nema ga dok je `revision` `null`. Kad ga uz zapisanu reviziju nema, način je 1.

## Obveze klijenta

- Udjeli načina 1 i 2 imaju različitu osnovicu i **ne uspoređuju se kao isti**, ni između revizija ni između radova.
- Uz način 1 klijent smije reći samo da bilješke u toj reviziji nisu brojane. Ne prikazuje to kao propust studenta ni nastavnika.
- Bilješka bez raspona uz način 2 je tekst „bez zapisa” (`partial`), ne propust studenta.
- Nula u stanjima `none`, `shared_work` i `mismatch` znači **nema podatka**, nikad „0 %”.
- U stanjima `older_revision` i `unknown_length` udio se ne prikazuje kao udio teksta.
- Udio s ove rute **ne prikazuje se uz prag, zastavicu ni prosjek razreda** starih ruta. One ne čitaju raspone, pa bi „u skladu” uz udio s ove rute bila netočna tvrdnja. Pragovi iz raspona dolaze zasebno (OU-1b).
- Udio kaže odakle je tekst došao, nikad tko ga je pisao, i nije ocjena ni dokaz (C-6, P-1).

## Zajednički rad

O tome čiji je tekst odlučuje revizija koja se gleda, a ne današnji tim. Revizije iz vremena kad je rad bio samostalan zadržavaju svoje udjele, i kad je rad poslije postao zajednički. Čim je u reviziji ili prije nje pisao drugi član, raspon ne kaže tko je pisao blok, pa je cijeli tekst bez udjela. To vrijedi i za svaku kasniju reviziju. Karta podrijetla (`work.origin-segments.get`) za isti rad i dalje prikazuje raspone koje je student zapisao; razlika je namjerna: karta pokazuje što je zapisano, a udio bi to pripisao jednoj osobi.

## Pohrana

Migracija `20261227850000_origin_shares.sql`:

- `evidence.origin_segment` dobiva stupce `text_characters` i `fits_text`, isti u svim retcima jedne snimke, `NULL` za sve prijašnje zapise. Nema nove tablice; RLS, prava i pravilo „samo dodavanje” ostaju.
- Duljine blokova broji poslužitelj iz spremljenog teksta revizije, a ne iz zahtjeva. Bez spremljenog teksta duljina ostaje nepoznata i rasponi se zapisuju kao i prije.
- `app.work_origin_shares(document, revision)`: `STABLE`, vlasnik i čitatelji rada; ZD403 za sve ostale, ZD401 bez sesije, ZD422 za reviziju koje rad nema.
- Migracija `20261229140000_origin_segment_note.sql` (ED-POB-37): `app.work_origin_shares_counted(document, revision)` daje isti odgovor i način brojanja, s istim pristupom; `app.work_origin_shares` ostaje.
- pgTAP: `db/main/tests/534-origin-segment-note.sql`, `db/main/tests/508-origin-shares.sql`, retci u `030-institution-access-matrix.sql`.

## Poznate granice

- Rasponi su ono što je uređivač zabilježio. Poslužitelj provjerava da stoje u tekstu, ali ih ne uspoređuje s potpisanim zapisom rada; zato `comparedWithSignedRecord: false`.
- Naslovi iz predloška i umetnuti navodi nemaju raspon pa broje kao tekst bez zapisa. Dok ih poslužitelj ne odvoji, rad s predloškom ostaje `partial`.
- Tekst bilješki ulazi u duljinu i u raspone samo uz način brojanja 2. Drugi atomi (navod, unakrsna poveznica, formula) nemaju znakova ni u jednom, ni navod unutar bilješke.
