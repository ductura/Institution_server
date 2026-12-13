# server/http/work-conclusion

Rute završnog osvrta mentora na predani rad (SRV-PREDANO-4, Ductus#2071 c.7667121802).

- `GET /api/v1/teacher/works/{documentId}/conclusion` vraća `{draft, published}`: vlastiti nacrt pozivatelja (`{text, updatedAt}` ili `null`) i zadnju objavu rada (`{text, publishedAt}` ili `null`).
- `PUT` istog puta prima `{text}` i zamjenjuje nacrt; `null` ga briše. Tekst: NFC, barem jedan znak koji nije razmak, bez kontrolnih znakova osim novog retka i tabulatora, bez dvosmjernih znakova, najviše 8000 znakova; inače 422.
- `POST .../conclusion/publish` objavljuje vlastiti nacrt (bez tijela). Bez nacrta ili za nepredan rad 409.
- `GET /api/v1/works/{documentId}/conclusion` daje studentu vlasniku rada zadnju objavu `{text, publishedAt}`; prije objave 404.
- Student, drugi korisnik, nepoznat rad i nevaljan ID dobivaju isti 404; nevaljana sesija 401.
- Nema ocjene; ništa ne dira predaju, dokument ni dnevnik pristupa.
