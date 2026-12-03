# Potvrda i primjedba na zapisnik konzultacija v1

**Status: PRIMIJENJEN** u SRV-ED-ZAPISNIK-POTVRDA `srv-ed-zapisnik-potvrda` (`Risk: critical`), API 1.224.0.

Izvori:

- Nalog vlasnika od 3. 12. 2026. („Ode prije F4”, Ductus#2063, c.7379910174): serverski dio ED-CIJELI, stavka 9 (D17), potvrda i primjedba na zapisnik sastanka uz postojeće rute `work.consultation-records.get|post` i `work.consultation-additions.post`.
- Nalaz `docs/nalazi/paritet-editor-3.md` (red D17) i klijent `packages/app/src/host/editor/work/consult/ConsultRecords.tsx` na grani `ed/cijeli-editor` u `ductura/Institution_front_web_chrome`. Tamo su gumbi „Potvrđujem” i „Imam primjedbu” zasad onemogućeni s tekstom „čeka Poslužitelja”.
- Prototip (`docs/prototip/INVENTAR-editor.md`, mentor2 „Zapisnik”): druga strana zapis potvrđuje („Potvrđujem”) ili upisuje primjedbu („Imam primjedbu”, polje „Što se ne slaže”).
- Ustav C-23: pristup nastaje samo iz odnosa (student vlasnik rada, nastavnik rada), nikad iz same uloge.
- Baza: migracija `db/main/migrations/20261221450000_consultation_record_confirmation.sql`, pgTAP `db/main/tests/163-consultation-record-access.sql` i retci u `002-matrix-coverage.sql` i `030-institution-access-matrix.sql`.
- Ugovor: `server/contracts/routes/consultation-records.ts`; vektori `server/contracts/vectors/work.consultation-confirmation.post.json` i `work.consultation-records.get.json`.

## Načelo: samo dodavanje

Postojeće rute zadržavaju oblik zahtjeva, pristup i odbijanja. Zapis u odgovoru dobiva jedno neobvezno polje `confirmation`. Klijent koji ga ne čita ne vidi razliku. Zapis i dopune i dalje piše samo nastavnik rada (odluka 1 od 24. 11. 2026., `mentorship-consultations-v1.md`). Nova je samo radnja druge strane, studenta vlasnika rada: potvrda ili primjedba.

## Rute

| Ruta                                  | Metoda i putanja                                                               | Tko                                | Uspjeh                 |
| ------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------- | ---------------------- |
| `work.consultation-records.get`       | `GET /api/v1/works/{documentId}/consultation-records`                          | student vlasnik ili nastavnik rada | 200, zapis s odgovorom |
| `work.consultation-confirmation.post` | `POST /api/v1/works/{documentId}/consultation-records/{recordId}/confirmation` | student vlasnik                    | 201 odgovor            |

### Odgovor u zapisu

Svaki zapis u `work.consultation-records.get` (i u odgovoru `post`) nosi `confirmation`:

- `null` dok student nije odgovorio;
- `{ state: "confirmed", objection: null, answeredAt }` za potvrdu;
- `{ state: "objected", objection, answeredAt }` za primjedbu, gdje je `objection` tekst onoga što se ne slaže.

`answeredAt` je cijela UTC minuta (D-24). Tko je odgovorio ne piše u tijelu: odgovara uvijek student vlasnik rada. Nastavnik i student čitaju isti odgovor.

### Potvrda ili primjedba

Tijelo je `{ state: "confirmed" }` ili `{ state: "objected", objection }`, najviše 8 KiB. Primjedba ima 1 do 2000 znakova i nije prazna, u NFC obliku, bez kontrolnih znakova osim novog retka i tabulatora i bez znakova za smjer teksta (isto pravilo kao dopuna).

- 201: odgovor, isti oblik kao `confirmation` u zapisu.
- 404: nastavnik (i autor zapisa), drugi student, druga ustanova, nepostojeći ili neispravan rad, zapis drugog rada ili zapis koji je napisao sam student (prije SRV-MENTOR-1). Odbijanje se ne razlikuje od nepostojećeg zapisa (C-23).
- 409 `conflict`: zapis je već dobio odgovor. Odgovor se ne mijenja ni ne briše. Potvrđeni zapis ne može dobiti primjedbu, a zapis s primjedbom ne može dobiti potvrdu. Pri istodobnom slanju prolazi točno jedan odgovor (primarni ključ tablice).
- 422: potvrda s tekstom, primjedba bez teksta ili s tekstom koji ne prolazi pravilo, nepoznato stanje, dodatno polje.
- 401, 415, 400, 413, 408 i 403 (zaštita mutacije) kao ostale rute zapisnika; 503 kad baza nije dostupna.

## Baza

- `collaboration.consultation_confirmation`: jedan redak po zapisu (`record_id` je primarni ključ), `state` u `confirmed|objected`, `objection` samo uz primjedbu, autor iz sesije, vrijeme `clock_timestamp()`. Prisilni RLS, pravilo samo za vlasničku ulogu `ductus_identity`; web uloga nema nikakvo pravo na tablici.
- `collaboration.answer_consultation_record(text, uuid, text, text)`: SECURITY DEFINER, prazan `search_path`. Odnos provjerava `collaboration.actor_role` pri svakom pozivu i mora vratiti `student`. Zapis mora pripadati radu i ne smije ga biti napisao sam pozivatelj. Ulaz se provjerava prije tablice (ZD422). Drugi odgovor daje ZD409 (`ON CONFLICT DO NOTHING`).
- `collaboration.list_consultation_confirmations(text)`: isti pristup kao `list_consultation_records`. Adapter ga čita u istoj transakciji kao popis zapisa.
- Obje funkcije izvršava samo `ductus_app`.

## Otvoreno za vlasnika

- Nalaz NF6-MK4 u `INVENTAR-editor.md` kaže da su „Potvrđujem” i „Imam primjedbu” uklonjeni sa studentske strane (odluka 1). Nalog od 3. 12. 2026. izričito traži potvrdu i primjedbu (D17), pa je ruta izgrađena. Ako vrijedi starija odluka, ruta se ne montira u WEB-u, a podaci ostaju prazni.
- Prototip nudi potvrdu samo dok rad „nije predan”. Ruta zasad ne gleda stanje predaje. Zabrana nakon predaje bila bi nova provjera u istoj funkciji, bez promjene ugovora.
