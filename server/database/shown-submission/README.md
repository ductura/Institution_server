# shown-submission

`holdShownSubmission` provjerava da je predaja koju je nastavnik vidio i dalje važeća (ARH-C1). Poziva ga svaka radnja nastavnika koja prima `expectedSubmissionId`, u istoj transakciji i prije upisa.

- `undefined`: klijent nije poslao polje. Ništa se ne provjerava i radnja se ponaša kao prije.
- `null`: nastavnik je vidio rad bez predaje. Ako predaja u međuvremenu postoji, baza vraća `ZD409`.
- id predaje: vrijedi samo dok je ta predaja važeća; novija, povučena ili vraćena predaja daje `ZD409`.

Provjeru radi `collaboration.hold_shown_submission` u bazi: prvo odnos prema radu, zatim zaključavanje zadatka i rada, pa usporedba. Zaključavanje traje do kraja transakcije, pa predaja ne može stići između provjere i upisa. Radnje nad više radova pozivaju je redom po id-u rada, da se dva poziva ne zaključaju međusobno.

Kako radnja prevodi `ZD409` u svoj ishod `conflict` opisano je u području te radnje. Test je `shown-submission.test.ts`; ponašanje baze pokrivaju `db/main/tests/428-assessment-expected-submission.sql` i testovi utrka u `tests/db/`.
