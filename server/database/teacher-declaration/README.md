# Izjava studenta za nastavnika

`createTeacherDeclarationReader` poziva `app.teacher_declaration` i vraća izjavu vezanu uz živu predaju studenta ili stanje `none` kad žive predaje nema. Pristup provjerava baza prema odnosu nastavnika sa zadatkom; odbijen pristup i nepostojeći rad izgledaju jednako (`not_found`).

Dok se zadatak ocjenjuje anonimno, `studentId` je oznaka studenta, a uspješan odgovor nosi `withheld: true`. Vezana izjava tada je sastavljena iz popisa dopuštenih polja (`withheld.ts`): novo polje izjave ostaje izostavljeno dok se ne doda na popis i u ugovor.

Dok se zadatak ocjenjuje anonimno, razgovor priložen uz izjavu je `not_found` do otkrivanja imena (`namesWithheld` u [work-ref](../work-ref/README.md)).
