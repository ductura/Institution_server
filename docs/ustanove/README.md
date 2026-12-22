# AAI oznake hrvatskih visokih učilišta

[`aaieduhr-hr.csv`](aaieduhr-hr.csv) je radni popis za unos ustanova u Ducturu, pregledan 1. prosinca 2026. Obuhvaća 125 zapisa iz javnog ISVU imenika i 10 dodatnih zapisa iz izvora AZVO-a i MZOM-a. Uz naziv i sjedište navodi izvor za svaki zapis. AAI oznake preuzete su iz Srčeva popisa matičnih ustanova i povezane s učilištem po nazivu, sastavnici i sjedištu. Brojevi u ISVU poveznicama identifikatori su ISVU-a.

| Status                | Zapisa | Primjena                                                                                                                                            |
| --------------------- | -----: | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vlastita_oznaka`     |    104 | Učilište ima uparenu oznaku u registru AAI@EduHr. Prije aktivacije potvrditi važeći identitet, pristup resursu i isporuku atributa.                 |
| `sastavnica_provjera` |     27 | Katalog daje oznaku nadređene ustanove kao trag. Za prostor sastavnice potreban je potvrđeni zaseban identitet ili potvrđeno članstvo u sastavnici. |
| `provjera_statusa`    |      3 | Stariji zapis MZOM-a s podudarnom oznakom AAI. Prije unosa potvrditi aktualni status učilišta.                                                      |
| `oznaka_nepotvrdena`  |      1 | Učilište je u izvoru, a njegova važeća AAI oznaka nije potvrđena.                                                                                   |

Izvori — [ISVU popis visokih učilišta](https://www.isvu.hr/visokaucilista/hr/pretrazivanje), [otvoreni podaci MZOM-a](https://data.gov.hr/ckan/hr/dataset/ustanove-iz-sustava-visokog-obrazovanja), [AZVO podaci o visokim učilištima](https://www.azvo.hr/broj-studenata-po-akademskoj-godini-i-nazivu-ustanove-nositelja-2022-23/), [Srce popis matičnih ustanova](https://www.aaiedu.hr/ustanove).

## Unos ustanove

Prijava čita ustanove iz baze preko `identity.institution.aai_home_org`. Za dogovorenu ustanovu postojeći interni postupak dodavanja (`POST /internal/v1/institutions`) prima `slug`, `displayName` i `aaiHomeOrg` iz provjerenog retka, uz dopušteni `oidcIssuer` i dogovorene kapacitete računa po ulogama, te račun operatera koji ustanovu osniva (`operatorSubject`) i referencu zahtjeva (`requestRef`). Ustanovu osniva samo operater platforme. Ako je ustanova već dodana, njezin postojeći `slug` ima prednost nad prijedlogom u katalogu. Za stvarne prijave treba registrirani resurs s atributima `hrEduPersonHomeOrg`, `hrEduPersonUniqueID` i `hrEduPersonAffiliation` te proba s odobrenim AAI klijentom. CSV sam po sebi ne aktivira pristup.

Oznaka poput `uniri.hr` može predstavljati korisnike više sastavnica Sveučilišta u Rijeci. Budući da današnji model povezuje jednu oznaku s jednom ustanovom, iz same oznake može odabrati prostor Sveučilišta. Zaseban prostor sastavnice traži izvor potvrđenog članstva. Podatak iz korisničke poveznice nije izvor članstva. [Upute SIC-a za AAI identitet Sveučilišta u Rijeci](https://sic.uniri.hr/files/Dokumenti/Upute/aai-identitet.pdf).

Prije promjene popisa pregledati i redove s novim nazivom, spajanjem ili različitom AAI oznakom za starije račune. Provjeriti da su oznake i predloženi identifikatori jedinstveni te potvrditi pripadnost kroz AAI prije stvarnog unosa. Nacionalni katalog radni je presjek navedenih izvora i služi kao polazište za provjeru potpunosti s Ministarstvom i Srcem.
