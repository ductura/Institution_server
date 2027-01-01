# teacher-sources (baza)

Port baze za nastavnikove izvore (SRV-1605, 20261213100500): preporuka izvora na radu, obvezna
literatura kolegija, zahtjev za potvrdu izvora s rokom, oznaka pregledane literature i čitanje
potvrda izvora. Jedan RPC po operaciji kroz `withActor`; odbijanja su ishodi, ne iznimke. Piše samo
nositelj kolegija (ili mentor rada); suradnik i ostali čitatelji samo čitaju. `guidanceRecords` čita sve izvore rada, i nepotpune (`app.teacher_source_guidance_records`,
20261229070000); tijelo te funkcije izvedeno je iz `app.teacher_source_guidance`, a pgTAP 205 čuva
da se razlikuju samo u izvorima koje druga izostavlja. `guidanceEntries` čita i dodane vrste
(`app.teacher_source_guidance_entries`, 20261231030000).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.
