# server/http/collaboration-comments

Postavlja rutu `POST /api/v1/comments/{action}`. Kolačić određuje sesiju, a postojeće funkcije baze provjeravaju odnos prema radu i ovlasti za pojedinu radnju.

Pri stvaranju komentara uz tekst koristi spremljeni prikaz rada (predanu reviziju ako postoji). Opći komentar ima `anchor: null` i ne treba tekst rada. Rukovatelj čita i upisuje samo zajedničke niti komentara, odvojene od dokumenta, zapisa procesa i privatnih bilježaka.

Nit komentara veže se uz reviziju rada (INT-15-SRV): `create` prima `revision` (cijeli broj od 1). Nastavnik je mora navesti, student vlasnik rada smije. Funkcija `collaboration.create_revision_comment` provjerava odnos prema radu prije revizije, pa netko izvan rada dobiva isti odgovor kao za nepostojeći rad. Revizija mora postojati, a nastavnik smije komentirati svaku reviziju do najnovije predane (prije predaje do trenutačne), ne samo zadnju. Inače je odgovor 422. Odgovor na komentar pripada niti, pa ima njezinu reviziju. `list` uz svaku stavku vraća `revision` (null za starije niti). Sidro komentara i dalje se provjerava prema tekstu koji nastavnik trenutačno vidi.

`list` uz svaku stavku vraća i dva izvedena polja (ED-KOM-OBAVEZNO-KRUG), bez migracije i bez novog SQL-a nad tablicama:

- `mandatory` (D43, D62): `true` kad je vrsta komentara `must`, inače `false`.
- `round` (D53): 1 + broj predaja rada s revizijom manjom od revizije niti; `null` kad nit nema reviziju ili kad čitač ne poznaje predaje rada. Predaje dolaze iz postojećih funkcija: nastavnik `app.teacher_work_get` pa `app.teacher_submission_history`, student vlasnik `app.student_workspace`, a za mentorirani rad (kad ga ondje nema) `app.student_mentored_workspace`, pa `app.my_submission_history`. Predaja se broji jednom po reviziji i kad je kasnije povučena (redak `withdrawal` ima istu reviziju; predana je bila), kao u `comment-delay`. Redak koji nije predaja ni povlačenje, ili revizija ispod 1, daje 503. Čitanje ne ulazi u dnevnik pristupa. Ako nijedna nit nema reviziju, predaje se ne čitaju.

Pristup je isti kao prije: popis niti odlučuje `collaboration.list_comments`; tuđi rad čitaču nije poznat, pa je `round` tada `null`, a ne greška.

## Kad student smije riješiti komentar (OC-40)

Nastavnik rada rješava nit kao i prije (`collaboration.resolve_thread`). Student vlasnik rada rješava je istom radnjom `resolve`, ali samo ako vrijedi jedno od ovoga:

- označeni tekst je izmijenjen: nijedan citat niti (prvo sidro i dodatna mjesta) više ne stoji u svom odlomku trenutačnog prikazanog teksta ili tog odlomka nema;
- zadnja je studentova riječ: odgovor na nastavnikov komentar, koji nastavnik čita u niti, ili vlastito pitanje na koje nastavnik još nije odgovorio.

Inače je odgovor 422 `invalid_input`, a nit ostaje otvorena. Komentar na cijeli rad, naslov ili čvor nema citat, pa uvijek traži odgovor. Nakon ponovnog otvaranja ili vraćanja staro objašnjenje ne vrijedi. Ponovno otvara samo nastavnik (403 studentu). Obavezni komentar i dalje čeka nastavnikovu potvrdu.

Ruta čita `collaboration.own_thread_to_resolve` (za nastavnika nema retka), uspoređuje citate s provjerenim tekstom i zove `collaboration.resolve_own_thread` (migracija `20261231210000_komentar_rijesen_uz_objasnjenje.sql`), koja objašnjenje provjerava sama, pod zaključanom niti.

## Potvrda obaveznog komentara (SRV-ED-KOM-POTVRDA, D47)

`confirmation.ts` postavlja rutu `POST /api/v1/comment-confirmation/{action}` (`collaboration.comment-confirmation.post`), zasebnu uz rutu komentara jer bi nova radnja promijenila postojeće sheme (`contracts:breaking`). Zatvaranje obaveznog komentara ide u dva koraka:

- `confirm` `{threadId}`: nastavnik rada potvrđuje rješenje razriješene niti koju je otvorio objavljeni nastavnički komentar vrste `must`. Odgovor 204.
- `send-back` `{note, threadId}`: nastavnik vraća takvu nit studentu. Nit se ponovno otvara (red je na studentu), a napomena (tekst komentara ili `null`) postaje nastavnikov odgovor u niti, odmah objavljen. Odgovor 204.

Funkcije baze su `collaboration.confirm_comment_thread` i `collaboration.send_back_comment_thread` (migracija `20261221500000_komentar_potvrda.sql`). Pristup je kao za razrješenje i ponovno otvaranje: odlučuje odnos prema radu (`collaboration.actor_role`) pri svakom pozivu. Student vlasnik rada dobiva 403, svi ostali, nit iz druge ustanove i nepostojeća nit 404. Nit koja nije razriješena, nije nastavnička `must` nit ili je već potvrđena daje 409. Svaka promjena stanja niti (razrješenje, ponovno otvaranje, vraćanje) briše raniju potvrdu.

`list` uz svaku stavku vraća i `confirmed`: `true` kad je nastavnik potvrdio rješenje niti, inače `false`. Polje je isto za studenta i nastavnika i ne otkriva tko je ni kada potvrdio.

## Komentar na više mjesta (SRV-ED-KOM-VISE-MJESTA, D56)

`place.ts` postavlja rutu `POST /api/v1/comment-places` (`collaboration.comment-place.post`), zasebnu uz rutu komentara jer bi nova radnja promijenila postojeće sheme (`contracts:breaking`). Tijelo `{anchor, documentId, threadId}`: nastavnik rada dodaje niti još jedno mjesto u tekstu. Odgovor 204.

U jednoj transakciji ruta prvo poziva `collaboration.add_comment_thread_place` (migracija `20261221520000_komentar_vise_mjesta.sql`), koja odlučuje odnos (student vlasnik 403, svi ostali, drugi rad i nepostojeća nit 404) i stanje niti (409), a zatim sidro provjerava prema trenutačnom tekstu rada istim `checkAnchor` kao za novu nit (422 ili 409). Odbijeno sidro baca grešku, pa se mjesto vraća s transakcijom.

`list` na prvom komentaru niti vraća i `also`: dodatna mjesta redom kojim su dodana; na ostalim komentarima prazan niz. Ugovor: `docs/contracts/comment-place-v1.md`.

## Komentar s prijedlogom (ED-D-PRIJEDLOG-SRV)

`create` s nekim sidrom prima i neobavezno polje `suggestion`: tekst koji zamjenjuje citat sidra. Tekst ima 0 do 2000 znakova; prazan tekst briše citat. Mora biti u NFC-u, bez kontrolnih i bidi znakova (rub vraća 422). Šalje ga samo nastavnik rada.

Ruta prvo provjerava sidro prema trenutačnom tekstu (`checkAnchor`) i pamti sažetak tog stanja. Zatim jednim pozivom zove `collaboration.create_suggestion_comment` (migracija `20261221710000_komentar_prijedlog.sql`). Funkcija piše nit, a onda prijedlog s istim sidrom i tim sažetkom, i povezuje ih (`suggestion.thread_id`). Svaka greška vraća cijeli poziv, pa ne ostaje nit bez prijedloga. Student 403; tekst jednak citatu 422; predan rad, promijenjeno stanje i 500. prijedlog 409.

`list` na prvom komentaru niti vraća `suggestion`: `{suggestionId, text, state}`, i nakon što student odluči. Na ostalim komentarima i na niti bez prijedloga vraća `null`. Studentova odluka ide kroz postojeće rute `/api/v1/suggestions/accept` i `/reject`. Prijedlog vrijedi samo za sidro s kojim je nit stvorena, ne za dodatna mjesta.

Brisanje: nijedna funkcija ne briše nit s prijedlogom. `delete_comment` samo označava komentar obrisanim, a nacrt se ne može povezati s prijedlogom. Ključ zato nema `CASCADE` ni `SET NULL` (033).

## Vrsta odmah objavljenog komentara

Nastavnik rada pri otvaranju niti s poljem `revision` može dodati `kind` (`must`, `sugg`, `q` ili `praise`). To vrijedi za opći komentar, komentar sa sidrom i komentar s prijedlogom zamjene citata. Funkcija `collaboration.create_typed_comment` zapisuje vrstu samo uz početni komentar u istoj transakciji. Odgovori je ne nasljeđuju. Na popisu obje strane vide `kind` i `mandatory` (istinito za `must`). Vlasniku rada kao studentu nije dopušteno zadati vrstu (403), a nepoznata vrsta ili izostavljena revizija uz vrstu daju 422. Pozivi bez vrste ostaju nepromijenjeni.

## Komentar na naslov ili cijeli čvor (ED-OGL-18-MJESTO-SRV)

`placed.ts` postavlja rutu `POST /api/v1/placed-comments` (`collaboration.placed-comment.post`), zasebnu uz rutu komentara jer bi novi oblik sidra promijenio postojeće sheme (`contracts:breaking`). Tijelo `{body, documentId, place, revision, kind?}`: nastavnik rada otvara objavljenu nit na naslovu rada (`place` je `{type: "title", quote}`) ili na jednom cijelom čvoru teksta (`{type: "node", nodeId, quote}`). Odgovor je 200 `{id}`.

U jednoj transakciji ruta zaključava prikazano stanje ako je klijent poslao zaglavlje `ductus-shown-state`, zatim poziva `collaboration.create_placed_comment` (migracija `20261227280000_comment_named_place.sql`), a čvor provjerava prema trenutačnom tekstu rada (`nodeQuote`). Baza odlučuje odnos (svi osim nastavnika rada 403) i naslov (409 ako rad nema taj naslov). Čvor koji nije u tekstu ili ima drugi tekst baca grešku, pa se nit vraća s transakcijom (409).

`list` na prvom komentaru takve niti vraća `place`, a `anchor` je `null`; na ostalim komentarima i nitima `place` je `null`. Ugovor: `docs/contracts/comment-named-place-v1.md`.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../../database/work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

Neobvezni `requestKey` (ARH-S9b) čini ponovljeno slanje sigurnim: isti ključ i isti sadržaj vraćaju ishod prvog poziva bez novog zapisa, a isti ključ s drugim sadržajem je 409. Vrijedi za komentar, odgovor na komentar i komentar na naslov ili čvor. Ključ se bazi predaje malim slovima. Obrazac: [server/database/README.md](../../database/README.md), „Ključ zahtjeva”.

## Kriterij uz komentar (OC-22)

`criterion.ts` postavlja rutu `POST /api/v1/comment-criteria` (`collaboration.comment-criterion.post`). Tijelo `{criterion, documentId, threadId}`: nastavnik rada veže nit, i svoj nacrt, uz jedan kriterij važeće rubrike ili vezu uklanja (`criterion` je `null`). Odgovor 204. Odnos, kriterij i stanje niti odlučuje `collaboration.set_comment_thread_criterion` (migracija `20270102030000_comment_thread_criterion.sql`). `list` vraća `criterion` na prvom komentaru niti. Ugovor: `docs/contracts/comment-criterion-v1.md`.

Rub za `place.ts` i `criterion.ts` je zajednički, u `thread-write.ts`.
