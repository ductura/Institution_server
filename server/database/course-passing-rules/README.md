# Pravila polaganja kolegija (baza)

Port `createCoursePassingRulesPort` nad funkcijama `institution.course_rules_editor` i `institution.set_course_passing_rules` (migracija 20261221730000, KOL-SRV-PRAVILA, Ductus#2064).

- Tko smije odlučuje baza iz odnosa (C-23): otvoreni nositelj ili član nastavnog tima kolegija vlastite ustanove, s potvrđenom ulogom nastavnika. Svatko drugi iz ustanove dobiva `forbidden` (ZD403), kolegij izvan ustanove, nepoznat ili `null` `not_found` (ZD404).
- Pisanje zamjenjuje sva pravila odjednom i idempotentno je: ista pravila ne mijenjaju ništa, ni tko ih je unio ni kada. Prazna pravila (bez dijelova i ocjena, sve ostalo `null`) brišu pravila.
- Baza provjerava pravila (ZD422 je `invalid_input`): udjeli 0 do 100 i zbroj najviše 100 kad svaki dio ima udio, prag u bodovima najviše bodovi dijela, prag prolaza u bodovima najviše zbroj bodova, postotak najviše 100, najviše dvije decimale, ljestvica rastuća. Tekst se broji dvaput: u znakovima (`is_plain_label`, `is_course_rule_text`) i u UTF-16 jedinicama (`maxLength` ugovora), pa ono što je zapisano uvijek prolazi i ugovor čitatelja.
- Pravila se nakon gate-a ili pisanja čitaju kroz `institution.course_page` u istoj transakciji, isto kako ih vidi student (`../course-page`).
