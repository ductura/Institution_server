# Dnevnik pristupa radu (SRV-1706, plan M10.4)

- `index.ts`: čitač za `work.access.get`. Jedno čitanje `app.read_my_access_log` kroz postojeći port `../my-access-log.ts` (DAN-294), koji provjerava vlasnika, kursor i svaki redak. Redci po 5 minuta grupiraju se u dane po zagrebačkom vremenu (`days.ts`); dan nosi samo datum i retke, nikad broj posjeta ni trajanje (D-274 MQ10). Površina `declaration` (20261208100000) čuva se iz samog retka, jer port još zna samo površine do `submitted_text`.
- `work-read-paths.ts`: popis M10.4-P02. Svaka funkcija glavne baze koju web uloga (`ductus_app`) smije pozvati i koja, izravno ili preko funkcije koju zove, dohvaća tablicu s tekstom rada, nalazi se ili u `WORK_READ_PATHS` (piše redak u `audit.access_log` kad rad ne čita vlasnik, s površinama i pgTAP dokazom) ili u `NOT_A_PERSON_READ` (samo vlasnik, pisanje ili odgovor bez sadržaja, s razlogom). Uz svaku su datoteke `server/` koje je zovu.
- `work-read-paths.pg.integration.test.ts` obilazi katalog migrirane baze: skup funkcija koje dohvaćaju sadržaj jednak je popisu, svaka s popisa `WORK_READ_PATHS` dolazi do `audit.record_work_opening` s navedenim površinama, a čitanje nastavnika piše redak dok čitanje vlasnika i drugog studenta ne piše ništa.
- `access-log.test.ts` drži pozivatelje u `server/` jednakima popisu i provjerava da navedeni pgTAP dokaz čita `audit.access_log`.

Nova funkcija koja vraća tekst ili sažetak rada ne prolazi test dok se ne upiše u jedan od dva popisa.

- `trail.ts` (NF-A-TRAG-PRISTUPA-SRV): čitač za `institution.work-access.get`, revizijski trag otvaranja radova za potvrđenog administratora ustanove. Jedan poziv `app.institution_work_access` (20261223040000), koji odlučuje tko čita (ZD401, ZD403), provjerava ulaz (ZD422) i filtre (ZD404 za rad ili osobu druge ustanove i nepostojeće), pa u istoj transakciji `app.current_actor()` za zapis čitanja (`log_read`). Dok zadatak administratoru koji ga predaje ne pokazuje imena, rad u retku i u filtru ide pod oznakom, a ime vlasnika je `null`. Stranica se traži za redak dulja, pa odgovor kaže samo postoji li sljedeća, nikad koliko redaka ima (D-274 MQ10). Recenzent ostaje bez identiteta; uloga ili površina koju poslužitelj ne zna čita se kao `unknown`, bez čitatelja. Redak u koji čitanje ne može jamčiti daje `unavailable` za cijeli odgovor.

## Otvaranje i spremljena revizija (R-98)

[Usporedba](revision-consistency.ts) je interna provjera već odobrenog, potpunog presjeka jednog rada. Nije spojena na čitanje dnevnika. Ne dohvaća podatke niti mijenja ovlasti.

- Dnevnik otvaranja može povezati ustanovu, rad, zadatak i nositelja. Ne sadrži ključ pročitane revizije. Ni podudaranje tih polja ni zaokruženo vrijeme ne otkrivaju koju je reviziju netko otvorio. `openedRevision` zato ostaje `unprovable`. Promjena nositelja ne osporava povijesni pristup. Izostanak retka ne dokazuje odbijanje.
- Glava rada i zahtjev za predaju izričito upućuju na broj revizije i otisak sadržaja. Samo se te reference provjeravaju u `references`. Kod potpunog presjeka nepostojeća ili proturječna referenca znači kvar evidencije (`system_fault`). Nalaz ne određuje čitatelja ili autora i ne tereti studenta.
- Ako je rad izbrisan, čitanje je nedostupno ili djelomično, ili su pomiješani zapisi različitih radova, provjera ostaje nedokaziva. Prije uporabe potrebno je osigurati jedinstveni presjek i izričito provjeriti obuhvat. Provjera ne povezuje broj otvaranja s brojem verzija.

[Provjera baze](../../../db/main/tests/552-access-revision-separation.sql) obuhvaća dopušteno, ponovljeno i odbijeno čitanje, čitanje vlasnika te točnu reviziju zahtjeva za predaju.
