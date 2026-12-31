# Nacrt: obostrano poravnanje u izvozu

Zakrpa `izvoz-poravnanje.patch` nije primijenjena i ova grana nije za spajanje. Čuva početak posla za sljedeću sesiju; primjenjuje se s `git apply docs/nacrti/izvoz-poravnanje.patch` na main `df5900e4`.

- Čita provjereno pravilo `<profil>--justify` (i inačice `justify-2026`, `justify-predlozak-2026`) i poravnava odlomke bez vlastitog poravnanja u DOCX-u i ODT-u.
- **Nedostaje vezanje uz verziju pravila.** Zakrpa mijenja i izvoz već predanih radova, pa pada `tests/unit/lekta/first-release-page.test.ts`. Taj se test ne slabi: novo poravnanje smije vrijediti samo za izvoze po novoj verziji pravila, uz dokaz da su stari bajt po bajt isti.
- Ostala je jedna greška tipa u `faculty-page.test.ts`, oko retka 200.
- Sadržaj rada (kazalo) u izvozu za FPZG nije obuhvaćen.
