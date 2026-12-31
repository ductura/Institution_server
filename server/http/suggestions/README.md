# server/http/suggestions

Postavlja šest ruta prijedloga izmjene teksta nastavnika (SRV-ED42-PRIJEDLOZI, PITANJE ED-42; D-34, C-9, D-266 t. 1), sve `POST`, pa ID rada nikad nije u adresi:

- `POST /api/v1/suggestions/list` (`collaboration.suggestions-list.post`): prijedlozi rada, isti za studenta vlasnika i nastavnike;
- `POST /api/v1/suggestions/list-with-reasons` (`collaboration.suggestions-list-reasons.post`, E27): isti popis, a odbijeni prijedlog uz razlog nosi i `rejectReason`; zasebna je ruta jer web odbija nepoznato polje u odgovoru koji već čita;
- `POST /api/v1/suggestions` (`collaboration.suggestions.post`): nastavnik rada predlaže tekst za sidreni citat stanja uživo;
- `POST /api/v1/suggestions/accept` (`collaboration.suggestion-accept.post`): student vlasnik prihvaća; odgovor nosi točne JCS bajtove za njegov `live.document.put` i zabilježenu promjenu s izvorom `teacher-suggestion`;
- `POST /api/v1/suggestions/reject` (`collaboration.suggestion-reject.post`): student vlasnik odbija, uz neobvezni `reason` (E27): jedan redak od 1 do 300 znakova koji i nastavnik i student čitaju kao `rejectReason` u `suggestions/list-with-reasons`; neispravan razlog je 422 i prijedlog ostaje otvoren;
- `POST /api/v1/suggestions/origins` (`collaboration.suggestion-origins.post`, NAS-PROTO-PODRIJETLO-SRV): rasponi prihvaćenih prijedloga vezani uz točno jednu reviziju (`{documentId, revision}`), isti za studenta vlasnika i nastavnike; raspon postoji samo ako je ta revizija došla podržanim segmentom v2, v3 ili v4 čiji su kanonski hashevi prije i poslije točno stanje na kojem je prijedlog prihvaćen i bajtovi koje je prihvaćanje vratilo.

Rukovatelj provjerava kolačić, vrstu sadržaja, tijelo i oblik ugovora; tko smije i stanje prijedloga odlučuje baza kroz `server/database/suggestions`. Tuđi, nepostojeći i neispravan rad je 404, nastavnik ne može odlučiti (403), druga odluka i promijenjeno stanje su 409. Prijedlog sam ne mijenja rad ni njegovu evidenciju. Stvaranje i prihvaćanje provjeravaju kanonske dokumente v1–v4 uz točan hash; odgovor zadržava shemu izvornog dokumenta. Shema segmenta određena je njegovim događajima: obična izmjena editora koristi v2 i na dokumentu v4. Miješani segment s drugim izmjenama ne dobiva oznaku prijedloga.

Prihvaćen prijedlog koji je studentovo spremanje evidencije vezalo uz reviziju pojavljuje se u reprodukciji (`evidence.replay.post`, polje `suggestions`) kao zaseban događaj dnevnika pisanja s verzijom „prije prijedloga” (SRV-PRIJEDLOG-DNEVNIK, [ugovor](../../../docs/contracts/suggestion-writing-log-v1.md)). Ove rute se zbog toga ne mijenjaju.

Neobvezni `requestKey` (ARH-S9b) čini ponovljeno slanje sigurnim: isti ključ i isti sadržaj vraćaju ishod prvog poziva bez novog zapisa, a isti ključ s drugim sadržajem je 409. Vrijedi za stvaranje prijedloga. Ključ se bazi predaje malim slovima. Obrazac: [server/database/README.md](../../database/README.md), „Ključ zahtjeva”.
