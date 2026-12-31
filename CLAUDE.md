# ductura/Institution_server: pravila za AI agente

Prije početka ili nastavka razvoja pročitaj [jedini kanonski plan](https://github.com/ductura/.github/blob/main/docs/plan/PLAN.md) na aktualnom mainu. Zabilježi puni SHA, stavku plana i ID zadatka te ih prenesi svakoj sesiji i u predaju. Priloge provjeri na istoj reviziji. Ako izvor nije dostupan, prijavi zapreku i ne određuj prioritete iz kopije. Za neslaganja primijeni §12 plana.

Ovaj dokument je tanki adapter. Ne uvodi nova pravila: pravila rada su [pravila Ducture](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md), a ovdje je samo ono što vrijedi za ovaj repozitorij i putanje (tablica niže). U sukobu vrijede pravila Ducture, a ovaj se dokument ispravlja.

## Izvori pravila

| Što                                                              | Izvor                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tvrda pravila, zabrane, put zadatka, kanal, modeli               | [docs/pravila/CLAUDE.md](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md)                                                                                              |
| Spajanje: što je kritično i tko pregledava                       | [docs/pravila/CLAUDE.md](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md) §4: zelen `ci-ok` na točnom headu, a za kritično i neovisno ODOBRENO; zaseban QA se ne traži |
| Uloge                                                            | [docs/pravila/uloge/](https://github.com/ductura/.github/tree/main/docs/pravila/uloge); čitaj samo svoju                                                                                   |
| Rječnik zabranjenih izraza i pravila koja proizvod nikad ne krši | Ductus [docs/PRODUCT.md](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/PRODUCT.md) §5; vrijedi i ovdje                                                                    |
| Predaja posla i nova sesija                                      | [docs/pravila/CLAUDE.md](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md) §12; PREDAJA ide na `danielrisavi77-create/Ductus#2083`                                      |
| Pisanje koda u ovom repou                                        | [docs/CODE_STYLE.md](docs/CODE_STYLE.md)                                                                                                                                                   |

U Linearu se evidentiraju ID zadatka, prioritet prema planu, nositelj i status (`DAN-xxx`); posao dodjeljuje orkestrator (`claude:b:orchestrator`).

## Tvrda pravila (preslika)

Izvor: [docs/pravila/CLAUDE.md](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md) i Ductus [docs/PRODUCT.md](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/PRODUCT.md) §3.

- Prijava studenata isključivo AAI@EduHr (D-09). Nikad ne dodaji drugi način prijave, ni privremeno, osim lažnog OIDC pružatelja koji radi samo lokalno i u CI-ju.
- Uloga sama ne daje pristup sadržaju; pristup nastaje isključivo iz odnosa (student u kolegiju, nastavnik zadatka, mentor rada). Ustav C-23.
- Pravila iz Ductus `docs/PRODUCT.md` §5 nikad se ne krše. Riječi iz rječnika zabranjenih izraza ne smiju se pojaviti u sučelju.
- Ništa se ne gradi na odluci sa statusom PRIJEDLOG ako bi promjena te odluke bila skupa. U tom slučaju stani i dodaj pitanje u Owner queue.
- Jedan korak (zadatak) po PR-u. Najviše oko 400 promijenjenih redaka koda; veći PR treba obrazloženje u opisu.
- Testovi moraju biti zeleni prije svakog commita. Nikad ne briši, ne preskači i ne stavljaj u karantenu test bez jednakovrijedne zamjene.
- Klijent nikad ne piše izravno u tablice evidencije, predaje ni revizijskog traga; samo kroz RPC.
- Svaka nova tablica ima RLS i retke u pgTAP matrici pristupa.
- Nikad ne koristi stvarne studentske radove ni osobne podatke u testovima i fixtureima.
- Tajne nikad u repou. Migracije se ne primjenjuju na produkciju iz agenta.
- `git add <putanje>`, nikad `git add -A`. Konvencionalni prefiksi: `feat:`, `fix:`, `test:`, `docs:`, `chore:`.

## Putanje: Ductus → ovdje

| U Ductusu                                                                       | U ductura/Institution_server                                                                                                                                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db/migrations/`                                                                | `db/migrations/` (još ne postoji)                                                                                                                                                                         |
| `db/tests/`                                                                     | `db/tests/` (pgTAP; još ne postoji)                                                                                                                                                                       |
| `src/server/db/`                                                                | `server/database/` ([docs/CODE_STYLE.md](docs/CODE_STYLE.md) §9; još ne postoji)                                                                                                                          |
| `infra/fake-oidc/`                                                              | `packages/test-fakes/oidc/` (`@ductura/test-fakes`, U9)                                                                                                                                                   |
| `src/server/`, `app/api/`                                                       | `server/`                                                                                                                                                                                                 |
| `src/lib/i18n/` i tekstovi sučelja                                              | `locales/`                                                                                                                                                                                                |
| `tests/`                                                                        | ne postoji; testovi su uz kod ([docs/CODE_STYLE.md](docs/CODE_STYLE.md) §7)                                                                                                                               |
| `**/*.test.ts`                                                                  | `server/**/*.test.ts` i `test-support/` ([README.md](README.md), „Testovi”)                                                                                                                               |
| issue #1091 za izvještaje sesija u oblaku                                       | `danielrisavi77-create/Ductus#2083`                                                                                                                                                                       |
| issue ovog repoa, labele `ready-for-claude` i `claude:in-progress`, `Closes #N` | issuei i labele su u Ductusu; pisac u oblaku veže `DAN-xxx` i ispravan `Risk:` (Ductus [pisac-oblak.md](https://github.com/danielrisavi77-create/Ductus/blob/main/.claude/uloge/pisac-oblak.md), korak 3) |
| `pnpm orch:overlap`, `pnpm orch:preflight`                                      | još ne postoje (S-0.21); u izvještaju napiši da su preskočeni                                                                                                                                             |
| `scripts/forbidden-terms/scan.ts`                                               | `scripts/forbidden-terms/scan.ts`, samo `locales/**` (niže, „Skener zabranjenih izraza”)                                                                                                                  |

Pravila po putanjama su u [.claude/rules/](.claude/rules/) i podsjetnik su, ne nova pravila. Test `server/agent-rules.test.ts` provjerava da svaka datoteka pravila upućuje na izvor (pravila Ducture ili dokument u Ductusu), da relativna poveznica vodi na postojeću datoteku u repou, a vanjska na dokument s ručno provjerenog popisa u `server/agent-rules.ts`. Da je svaka stavka preslika izvora, provjerava review.

## Skener zabranjenih izraza

`scanLocales` u `scripts/forbidden-terms/scan.ts` čita svaki tekst u `locales/**` i provjerava ga rječnikom zabranjenih izraza obaju jezika (Ductus `docs/PRODUCT.md` §5) i provjerom nečitljivih znakova; u `en` ne smije biti hrvatskog teksta. Pokreće ga `scripts/forbidden-terms/scan.test.ts` u `pnpm test` (CI „Provjere i testovi”, korak „Unit testovi”). Opis je u [scripts/forbidden-terms/README.md](scripts/forbidden-terms/README.md).

- Izraz s popisa ne smije se pojaviti u sučelju.
- Rječnik (`terms.ts`) mijenja se samo u `packages/forbidden-terms/`, a iznimke (`EXCEPTIONS`, `SAME_IN_BOTH`) i popis datoteka u `locales/` samo u `scripts/forbidden-terms/`, uz test.
- Tekst izvan `locales/` i ne-kataloge skener ne čita; njih i dalje provjerava review.
- Poznata granica: katalog se obilazi kao živi JS objekt, pa egzotični oblici (getter, Proxy) nisu zatvoreni do DAN-774.

## Štednja (trajno pravilo)

Odluka vlasnika 26. 12. 2026.; razrada [pravila Ducture](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md) §9 i §10. Vrijedi za svaku sesiju i svakog agenta. Štedi se na potrošnji, nikad na kvaliteti ni na provjerama.

- **Model prema zadatku.** Opus 5.6: kritično (prijava, prava, zapis, predaja, migracije, ugovor, sigurnost, `.github/`) i njegov pregled. Sonnet 5.6: ostali kod, zasloni i testovi. Haiku: čitanje, pretraga i nadzor. Nakon dva promašaja na istom zadatku uzima se razina više.
- **Skripta prije modela.** Čekanje CI-ja, stanje PR-ova, popis zadataka, mjerenja i obradu slika radi Node ili Python skripta, a model čita samo njezin kratak ishod. Radnja ponovljena dvaput postaje skripta. Gotove su u `ductura/.github`: `scripts/straza.mjs` (spaja pregledane PR-ove i skuplja odluke), `scripts/slike-pr.py` (sve nove snimke PR-a u jednoj slici) i `scripts/plan-zadaci.mjs` (zadaci iz plana).
- **Malo konteksta.** Svaki poziv ponovno čita cijeli razgovor, pa je broj poziva puta duljina razgovora najveći trošak. Neovisne naredbe idu u jednom potezu, čitaju se samo potrebni retci, a dugi ispisi idu u datoteku. Sesija dobiva samo repozitorije koje njezin posao traži. Srodan posao radi ista sesija: na oko 300 tisuća tokena, između zadataka, sažme razgovor i nastavi sama. Nova sesija samo za drugo područje, nakon ponovljenih pogrešaka, za neovisan pregled ili nakon mirovanja duljeg od sat vremena ([pravila Ducture](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md) §12).
- **Poruka budi model.** Gotov PR, nova glava i „CI teče” ne javljaju se porukom: PR izlazi iz nacrta, a u opisu ima `Risk:` i putanju snimki. Druga sesija javlja se samo za odluku, zapreku, hitno, TRAŽI IZMJENE i predaju, sve u jednoj poruci na kraju poteza.

## Jezik

Tekst sučelja na hrvatskom. Kod, identifikatori i commit poruke na engleskom. Dokumenti u `docs/` na hrvatskom.
