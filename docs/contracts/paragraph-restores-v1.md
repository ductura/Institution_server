# Vraćeni odlomci u reprodukciji v1

Kartica R-205. Student iz ranije verzije može vratiti samo jedan odlomak. Dvije rute zapisuju da je odlomak vraćen i iz koje verzije, a reprodukcija taj korak može nazvati „vraćeno”. Vraćanje cijele verzije ostaje na `work.restore.post` i polju `restores` ([replay-restores-v1.md](replay-restores-v1.md)).

Kod: `server/contracts/routes/paragraph-restores.ts`, `server/http/revision-restore/paragraphs.ts`, `server/database/paragraph-restore/`. Baza je iz migracije `20270102060000_paragraph_restore.sql` (pgTAP `589`) i ovdje se ne mijenja.

## `POST /api/v1/works/{documentId}/paragraph-restores`

Tijelo je točno `{fromRevision, revision, blockId}`: ranija revizija iz koje je odlomak, spremljena revizija koja ga ponovno ima i oznaka odlomka. Šalje ga samo student kojem rad pripada, nakon provjerene potvrde te revizije.

Poslužitelj ne vjeruje nijednom od tri podatka. Zapisuje samo ako vrijedi sve:

- potvrda točno te revizije je potpisana;
- odlomak stoji u objema revizijama s istim sadržajem;
- revizija neposredno prije ciljne tog odlomka nema.

| Odgovor                                 | Značenje                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 200 `{outcome: "recorded", revision}`   | vraćanje je zapisano                                                                                      |
| 200 `{outcome: "already_recorded", …}`  | isti je zapis već postojao                                                                                |
| 200 `{outcome: "no_matching_revision"}` | ništa nije zapisano: uvjet ne vrijedi, tekst se više ne čuva ili je odlomak već zapisan iz druge revizije |
| 422                                     | tijelo nije točno ovakvo ili `revision` nije kasnija od `fromRevision`                                    |
| 404                                     | tuđi, nepostojeći i neispravan rad, jednako                                                               |

Zapis se samo dodaje i nikad se ne preimenuje. Odbijeni zapis ne dira spremljeni tekst.

## `GET /api/v1/works/{documentId}/paragraph-restores`

Odgovor je `{restores: [{segmentHash, revision, blockId, restoredFromRevision}]}`, redom zapisa. `segmentHash` je korak reprodukcije čija je promjena vratila odlomak. Teksta nema.

- Čitaju isti ljudi kao reprodukciju: student i nastavnik zadatka, s istim odgovorom i istim krajem na predaji. Nastavnikovo čitanje upisuje se u dnevnik pristupa kao reprodukcija.
- Dok su imena skrivena, zapis je zatvoren kao i njegova reprodukcija (404).
- Odlomak bez zapisa nije naveden. To ne govori ništa o njemu: klijent vraćanje možda nije javio.
- Nova ruta umjesto polja u `evidence.replay.post`: klijenti taj odgovor čitaju strogo.

## Granice

- Lažni razvojni poslužitelj provjerava i pamti zapis, a popis je uvijek prazan jer nema reviziju po segmentu (kao `restores`).
- Sučelje radi zaseban PR u webu.
