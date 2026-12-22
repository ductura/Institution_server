# Ugovor: bilješka studenta uz znak (paste-sign-note-v1)

ZNAK-BILJESKA-IZVOZ-SRV (nalog Ductus#2077 c.7926346441; prijedlog LAB-SIGURNOST Ductus#2074 c.7840615219; odluke Daniela 18. 12. 2026. o znaku, c.7840075476). Bez migracije i bez promjene `openapi/v1.json`: koristi postojeće rute `work.event-explanations.get` i `work.event-explanations.post`.

## Što je bilješka

Znak „Dio dodan odjednom” stoji uz mjesto u radu. Bilješka uz njega je objašnjenje događaja (`evidence.event_explanation`, samo dodavanje) čiji `eventId` imenuje to mjesto:

`paste-sign/<id bloka>`

`<id bloka>` je id bloka dokumenta (`isNodeId`), malim slovima. Kad dio obuhvaća više blokova, klijent uzima prvi. Ostala polja su kao kod svakog objašnjenja: `context` iz zatvorenog popisa, `text` do 1000 kodnih točaka, `supersedes` za izmjenu.

## Prazna bilješka ne gasi znak

- Bilješka uz znak mora imati `text` s barem jednim vidljivim slovom ili znamenkom, uz svaki `context`. Bez teksta, s `null`, sa samim razmacima, nevidljivim znakovima ili interpunkcijom odgovor je 422 `invalid_input` i ne zapisuje se ništa. Isto vrijedi za izmjenu, pa se postojeća bilješka ne može isprazniti.
- `paste-sign/` bez valjanog bloka je 422: bilješka bez mjesta ne postoji.
- Klijent gasi znak uz blok samo kad trag sadrži bilješku s točno tim `eventId`. Objašnjenje lijepljenja (`pastes/0`) bez teksta i dalje je dopušteno, ali ne gasi znak.

## Tko čita

| Tko                                                    | Prije predaje             | Dok predaja vrijedi | Nakon povlačenja          |
| ------------------------------------------------------ | ------------------------- | ------------------- | ------------------------- |
| student vlasnik                                        | cijeli trag               | cijeli trag         | cijeli trag               |
| nastavnik kolegija, nastavnik seminarske grupe, mentor | trag bez bilješki uz znak | cijeli trag         | trag bez bilješki uz znak |
| svi ostali                                             | 404                       | 404                 | 404                       |

Odgovor ne kaže da je bilješka izostavljena. Stanje predaje dolazi iz `app.teacher_work_get`; kad ga baza čitatelju ne da, bilješke se izostavljaju.

## Izvoz

`student.evidence-export.get` nosi cijeli trag bilješki u `napomene.json` (mjesto u `eventId`, tekst, `supersedes`, vrijeme na minutu), u svakom trenutku, i prije predaje i kad rad još nema potvrđen odsječak. `procitaj-me.txt` ih navodi. Datoteka je u manifestu sa svojim SHA-256.

## Poznate granice

- Poslužitelj ne provjerava postoji li blok u reviziji: trag ostaje i kad student taj dio kasnije obriše.
- Nastavnik koji rad čita samo iz ranijeg odnosa (student je ispisan, mentorstvo je završilo) ne dobiva stanje predaje, pa ni bilješke uz znak.
- Prenosivi zapis predaje (`student.portable-record.get`) i paket svih radova ne nose objašnjenja događaja. Za paket svih radova treba nova funkcija baze za radni proces.
