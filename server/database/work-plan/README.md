# work-plan

Priključak baze za plan rada iza panela „Struktura” (S-14): pitanje rada, svrha svakog poglavlja i pojmovnik. F4-PM2-R15-SRV (Ductus#2059), plan M5.14b, odluke D-234 i D-250, migracija `20261220380000_work_plan.sql`. Jedan poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`get_work_plan`, `put_work_plan`); tko smije odlučuje baza: samo student koji je vlasnik rada, mentor i nastavnici ne vide plan (D-234 točka 2).

Plan nije promjena dokumenta (D-234 točka 1): ne piše dokument, reviziju, segment, potvrdu ni sažetak, nije u evidenciji, prikazu uživo (D-142) ni reprodukciji (D-143). Piše se cijeli (zamjena), prazan plan briše redak. Poglavlje je id bloka naslova, nikad tekst rada. Ode s radom: sweep `collaboration.purge_orphan_work_data` briše plan rada kojeg više nema.

Odgovor je zatvoren status (`unauthenticated`, `not_found`, `invalid`, `unavailable`), nikad poruka baze; redak neočekivanog oblika je `unavailable`.

Verzija plana (SRV-PLAN-VERZIJA, DAN-622, migracija `20261221240000_work_plan_version.sql`): `readVersioned` i `writeVersioned` nose `stateVersion` i `lastClearedVersion` kao decimalne nizove (bigint, nikad JS broj). `writeVersioned` ide kroz `put_work_plan_v` i prihvaća se samo na očekivanoj verziji; inače `conflict` (ZD409), a plan nije dirnut. Svaki prihvaćeni upis, i stari `write`, povećava verziju; pražnjenje postavlja `lastClearedVersion` na novu verziju. Redak verzije ostaje i kad se plan isprazni, pa zakašnjeli upis iza pražnjenja i dalje dobiva sukob. Rad koji nikad nije pisan čita se kao `"0"` i `"0"`. Brisanje i sweep uzimaju redak verzije prvi, kao i upis.

Zatvaranje starog upisa (SRV-PLAN-V1-ZATVORI, DAN-622, migracija `20261223270000_close_work_plan_v1_write.sql`): `write` više nije u priključku, a `ductus_app` više nema EXECUTE nad `collaboration.put_work_plan(text, text, jsonb, jsonb)`. Plan se piše samo kroz `writeVersioned`. `read` ostaje za `work.plan.get` i za provjeru odnosa prije odgovora 410 na `work.plan.put`.
