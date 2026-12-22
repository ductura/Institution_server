# test-support/work-ref

`withRefs(withActor, oznake, uskraćeno)` omata lažni `withActor` testa tako da transakcija odgovara i na upite priključka [`server/database/work-ref`](../../server/database/work-ref/README.md). Test priključka tada navodi samo svoje upite. Bez drugog argumenta svaki id imenuje sam sebe; `{ oznaka: stvarniId }` glumi zadatak koji se ocjenjuje anonimno. Treći argument `true` glumi pozivatelja kojem se imena u zadatku ne kazuju. Sama pravila razrješivača provjeravaju pgTAP i `tests/db/`.
