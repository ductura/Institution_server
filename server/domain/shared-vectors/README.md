# server/domain/shared-vectors

Jedan izvor istine za testne vektore koje WEB (`ductura/Institution_front_web_chrome`) drži kao kopije (ARH-R4, plan ARHITEKTURA-ULOGA). Vlasnik ugovora je ovaj repo.

- `web-copies.json`: za svaki zajednički vektor putanja ovdje (`srv`), putanja kopije u WEB-u (`web`) i SHA-256 izvora ovdje, nad tekstom s LF-om.
- `manifest.ts` (izvoz kroz `index.ts`): oblik manifesta (samo tipovi).
- `manifest.test.ts`: čita manifest i računa otiske; pada kad se vektor ovdje promijeni, a otisak u manifestu ne.

WEB drži `web-copies.json` bajt po bajt (`packages/editor-core/src/srv-vectors.json`) i njegov test pada kad se kopija razlikuje od zapisanog otiska. Promjena vektora zato ide ovim redom: vektor i manifest ovdje, pa ista datoteka manifesta i kopija vektora u WEB-u.

Ovaj popis ne mijenja format dokaza ni hash; samo bilježi da su kopije iste.
