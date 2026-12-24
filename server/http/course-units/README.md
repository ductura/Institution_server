# Fakultet kolegija (HTTP)

Dvije rute FAK-15-SRV (plan [FAKULTET-AUTOMATSKI](https://github.com/ductura/.github/blob/main/docs/plan/FAKULTET-AUTOMATSKI.md), odluke O3, O4 i O6) nad portom `server/database/course-units`:

- `GET /api/v1/institution/admin/course-units?academicYear=2026/2027` (`institution.admin-course-units.get`): administrator ustanove vidi kolegije jedne akademske godine, tko ih izvodi i može li se to još promijeniti (`changeable`), te sastavnice među kojima bira (`units`). `universityMayRun` kaže smije li odabrati i samo sveučilište.
- `PUT /api/v1/institution/admin/courses/{courseId}/unit` (`institution.admin-course-unit.put`): upis ili ispravak, `{unitId, runByUniversity}`.

`unitId: null` uz `runByUniversity: false` znači da još nitko nije odlučio; uz `true` znači da kolegij izvodi samo sveučilište. Odlučen kolegij ne može se vratiti na „nije određeno” (422), a ispravlja se samo do prve predaje u njemu (poslije 409); neodlučen se može odrediti uvijek. Neispravan, tuđ ili nepostojeći kolegij je isti 404 (C-23). Upis ulazi u admin trag kao `manage_courses_and_members`, a tko je što promijenio u `audit.course_unit_event`. Dnevnik radnji administratora (`institution.admin-actions-second.page.get`) ga ne prikazuje: nova vrsta radnje mijenja zatvoreni ugovor te rute.
