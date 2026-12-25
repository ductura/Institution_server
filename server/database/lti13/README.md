# Port alata LTI 1.3 (LTI13-SRV)

`createLti13Store(withActor)` nad migracijom `20261226260000`:

- bez sesije (platforma šalje, ne prijavljena osoba): `putAttempt` (`app.lti_attempt_put`), `takeAttempt` (`app.lti_attempt_take`, jednokratno), `recordLaunch` (`app.lti_launch_record`, što je rekao provjereni token);
- kao prijavljeni račun: `claim` (`app.lti_launch_claim`, veže korisnika platforme uz račun nakon prijave AAI@EduHr, samo kad launch navodi AAI@EduHr identitet tog računa; inače `conflict`), `linkResource` (`app.lti_link_resource`), `deepLinkTarget` (`app.lti_deep_link_target`, jednokratno; potpisani odgovor nastaje u istoj transakciji), `beginScore` (`app.lti_score_begin`: ciljevi s događajima `pending`, potvrđeni prije slanja; s ključem zahtjeva `app.lti_score_begin_with_key`, a ponovljen ključ vraća `repeated` bez ciljeva, pa se ništa ne šalje) i `recordScoreOutcome` (`app.lti_score_outcome`: ishod jednog cilja, jednom, u vlastitoj transakciji; platforma se zove bez otvorene transakcije; dok su imena zadatka skrivena, `beginScore` je `not_found` i ne bilježi ništa), `membersTarget` (`app.lti_members_target`).

U bazu idu samo sažetci (SHA-256) stanja i ručke, nikad same vrijednosti. Ocjena ne ide u bazu (PG-10).

Odbijanja su ishodi: ZD401 `unauthenticated`, ZD403/ZD404 `not_found`, ZD422 `invalid`, ZD409 `conflict`, sve ostalo `unavailable`. Redak izvan očekivanog oblika je `unavailable`.

Testovi: `lti13.test.ts` (lažni `withActor`), `lti13.pg.integration.test.ts` (prava baza).
