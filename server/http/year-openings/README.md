# Otvaranje akademske godine (HTTP)

Dvije rute NF-A-NOVA-GODINA-SRV (Ductus#2064, odluka orkestratora c.7606102037) nad portom `server/database/admin-courses.ts` (migracija 20261222100000):

- `POST /api/v1/institution/admin/year-openings/preview` (`institution.admin-year-opening-preview.post`): administrator ustanove vidi pregled razlika za novu akademsku godinu. Pregled ništa ne upisuje. Sadrži kolegije prošle godine (naziv, nositelj, grupe, pravilo AI-ja) s radnjom za svaki (`create`, `exists`, `same_name`, `no_holder`) te zadnje verzije pravila i predložaka fakulteta, koji vrijede za ustanovu i prelaze u novu godinu nepromijenjeni.
- `POST /api/v1/institution/admin/year-openings` (`institution.admin-year-openings.post`): administrator potvrđuje odabrane kolegije iz pregleda. U jednoj transakciji pregled se čita ponovno, a kolegiji s radnjom `create` nastaju postojećim `admin_create_course` i `create_seminar_group` (nositelj i prazne grupe). Studenti, radovi, zadaci i kodovi za upis se ne kopiraju. Ponovljena potvrda daje isti odgovor i ništa ne stvara.

Ovdje je samo HTTP rub: tijelo prema ugovoru i isti kolegij dvaput daju 422, kolegij koji nije u pregledu daje 404, a redak s radnjom `same_name` ili `no_holder` daje 409. Odgovor izvan ugovora ili iznimka je 503 i prijavljuje se.
