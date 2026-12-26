# server/http/work-retention

`GET /api/v1/works/{documentId}/retention` čitaju student koji ima pristup predaji, nastavnik ili mentor rada te administrator ustanove. Vrijedi postavka drugog faktora za obje službene uloge. Bez sesije odgovor je 401. Tuđi rad, nepoznati rad i neispravna oznaka daju 404.

`retention.state` razlikuje rad bez predaje (`not_submitted`), predaju bez određenog roka (`not_set`) i pravilo vezano uz predaju (`bound`). Uz godine se navodi početak roka, uključujući `not_stated` kad ga popis ne navodi. Naziv popisa i oznaka retka opisuju izvor. Po ovom pravilu ništa se ne briše (`deletionByRule` je uvijek `false`).

Dok su imena skrivena, nastavnik čita rok preko anonimne oznake, a student svoj rad preko vlastitog identifikatora. Sama administratorska uloga tada ne daje pristup ni preko oznake ni preko stvarnog identifikatora. Ruta slijedi postojeća pravila [razrješavanja oznake rada](../../database/work-ref/README.md).
