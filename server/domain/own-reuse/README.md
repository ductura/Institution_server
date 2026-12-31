# server/domain/own-reuse

Mjesta na kojima studentov tekst ponavlja tekst njegova vlastitog ranije predanog rada (ED-NOV-05-SRV).

`findOwnReuse(current, earlier)` prima tekstove blokova obaju radova i vraća samo mjesta: blok i odmake (UTF-16) u jednom i u drugom tekstu.

- Mjesto je niz od najmanje 12 istih riječi (`OWN_REUSE_MIN_WORDS`) unutar jednog bloka. Velika slova, interpunkcija, razmaci i nevidljivi znakovi ne čine razliku.
- Mjesta idu redom trenutnog teksta i ne preklapaju se. Vraća se najviše 200; `more` kaže da ih ima još.
- Tekst dulji od 100 000 riječi ne uspoređuje se (`too_large`).
- Ako se isti početak u ranijem radu ponavlja više od osam puta, gleda se prvih osam.
- Ne računa se udio, broj riječi ni ocjena sličnosti, pa ih nijedan odgovor ne može prenijeti.

Pristup radovima i čitanje zapisa su u `server/evidence/own-reuse`.
