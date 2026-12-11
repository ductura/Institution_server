# HTTP za potrošnju ustanove

`GET /api/v1/ops/institutions/{institutionSlug}/usage` (NF-O-POTROSNJA-SRV) daje operateru potrošnju jedne ustanove za jedan kalendarski mjesec (Europe/Zagreb; upit `month=YYYY-MM`, bez njega tekući mjesec): mjesta po ulozi (dopuštena i zauzeta), broj zahtjeva AI pomoćniku i procjenu troška po pružatelju (mikroeuri), odbijene zahtjeve i pohranu.

Putanja je operaterska (`/api/v1/ops`), pa je korak 8 cjevovoda pušta samo računu s popisa operatera s potvrđenim drugim faktorom, a baza operatera provjerava i sama (`identity.platform_operator`; inače 403). Odgovor ima samo zbrojeve ustanove: nijedan broj po studentu ili nastavniku, nijedan identifikator osobe ni tekst. Mjesec se broji do početka tekućeg dana (Zagreb). Mjesta i pohrana nemaju povijest, pa su samo za tekući mjesec; za raniji su `null`. `serverDatabaseBytes` je veličina cijele zajedničke baze, ne udio ustanove; pohrana objekata još nema izvor (`objectBytes: null`, `objectSource: "not_available"`).

Odgovori: nepoznat ili neispravan slug 404; neispravan ili budući mjesec i svaki drugi upit 422; čitanje koje nije same-origin ili račun koji baza ne drži operaterom 403; bez sesije 401; neispravan odgovor baze 503. Odgovor nosi `Cache-Control: no-store`. Zbrojeve provjerava `server/metrics/institution-usage.ts`.
