# Tjedni plan kolegija (baza)

Port `createCourseWeeklyPlanPort` nad funkcijama migracije 20261221920000 (NF-KOL-TJEDNI-SRV, Ductus#2064): `institution.course_weekly_plan`, `set_course_week`, `add_course_week_material`, `remove_course_week_material` i `read_course_week_material`.

- Čitanje odlučuje baza iz odnosa (C-23): otvoreni student kolegija, otvoreni nositelj ili član nastavnog tima, unutar vlastite ustanove. Port služi jednu stranu odjednom: nastavnik na studentskoj strani i student na nastavničkoj dobivaju `not_found`.
- Pisanje smije samo otvoreni nositelj ili nastavnik samog kolegija (`institution.course_rules_role`); svatko drugi iz ustanove dobiva `forbidden` (ZD403), kolegij izvan ustanove ili nepoznat `not_found` (ZD404), loš unos ili dosegnuta granica `invalid_input` (ZD422).
- Bajtovi datoteke nisu u bazi. Pri dodavanju se `store` poziva tek kad baza prihvati redak, a prije potvrde transakcije, pa pogreška pohrane poništava redak.
- Uklonjeni materijal ostaje kao redak (`removed_at`), ali ga plan i preuzimanje više ne vide.
