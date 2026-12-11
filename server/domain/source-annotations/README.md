# server/domain/source-annotations

Oznake i bilješke studenta nad PDF-om izvora vlastitog rada (SRV-PDF-CITAC). Oznaka je označeni odlomak PDF-a: stranica, po želji odlomak na toj stranici i raspon znakova tekstnog sloja stranice, označeni tekst i bilješka. Čitač u editoru (WEB-PDF-CITAC, pdf.js) od nje gradi citat sa stranicom.

- **Samo vlasnik rada.** Oznake čita i piše samo student rada; nastavnik, mentor, suradnik i drugi student dobivaju isti odgovor „nije pronađeno” (C-23). Pristup provodi baza (`institution.source_annotations`, migracija `20261222190000_source_annotation.sql`).
- **PDF ostaje kod studenta.** Pohranjuju se samo položaj i označeni tekst, ne datoteka.
- Ova mapa drži samo granice (`SOURCE_ANNOTATION_LIMITS`) i provjeru ulaza (`checkSourceAnnotationInput`); bez I/O-a. Baza svaku granicu provjerava ponovno.
