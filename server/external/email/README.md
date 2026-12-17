# server/external/email

Područje iz [karte servera](../../../docs/server-map.md). Od POG-EMAIL-TRANSAKCIJSKI ima sučelje za slanje i lažni prijenosnik; stvarnog pružatelja uključuje vlasnik ([docs/pogon/posta.md](../../../docs/pogon/posta.md)).

## Što radi

Slanje e-pošte: lokalno Mailpit, u produkciji usluga u EU-u. Servis (`createEmailService`) provjerava poruku (jedna adresa primatelja, naslov bez prijeloma retka, tekst do 100 000 znakova), šalje uvijek s `noreply@ductura.org` i predaje je prijenosniku. Bez prijenosnika, odnosno bez `EMAIL_API_KEY` u okolini, slanje je isključeno: svaki poziv vraća `EMAIL_DISABLED` i ništa ne izlazi iz servera. Druge sklopke nema. Greške su zatvoreni kodovi bez adrese i teksta pružatelja.

## Tko ga zove

`legal`, `deletion` i `http`. Adapter stvara `http` i predaje ga područjima kao port; ona ga uvoze samo s `import type`. Ruta obavijesti ustanovi (`http/institution-announcements`, NF-A-OBAVIJEST-SRV) šalje kroz `sendAnnouncementEmail`.

## Koje podatke dira

Ništa trajno. Adresa i predložak postoje samo tijekom slanja.

## Što izvozi

- `EMAIL_ROUTES`, `EMAIL_SCHEMAS`: prazni, područje nema vlastitu HTTP rutu (`routes.ts`, `schemas.ts`);
- `createEmailService`, `createEmailServiceFromEnv`, `EmailService`, `EmailMessage`, `EMAIL_SENDER` i granice duljina (`service.ts`);
- `EmailTransport`, `OutgoingEmail` i lažni prijenosnik za testove `createFakeEmailTransport` (`transport.ts`);
- `sendAnnouncementEmail`, `AddressBook`, `ANNOUNCEMENT_EMAIL_MAX` (`announcement.ts`): obavijest ustanove svakoj adresi koju daje imenik, jedna poruka po adresi, najviše 5000; isključeno slanje staje na prvom odgovoru, odbijena adresa ne zaustavlja ostale;
- `EMAIL_ERRORS`: šest kodova (`errors.ts`), tekstovi u `locales/hr.json`, odjeljak `email`.

## Što ne smije uvoziti

Smije uvoziti samo `settings`, `log` i `metrics`. Ne uvozi druge adaptere iz `external/` ni feature područja. Popis je u [karti servera, §2](../../../docs/server-map.md#2-dopušteni-uvozi); provjeru u CI-ju uvodi S-1A-b.
