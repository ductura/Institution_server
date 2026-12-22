# server/dictation

Diktiranje (DIKTAT-GOVOR-SRV, Ductus#2077): zvučni odsječak u hrvatski tekst, samo u našoj mreži. Ugovor: [docs/contracts/dictation-v1.md](../../docs/contracts/dictation-v1.md).

- **`config.ts`**: `DUCTURA_DICTATION_ENABLED` (samo `1` uključuje) i `DUCTURA_DICTATION_ORIGIN` (povratna ili privatna adresa, ili ime bez točke). Javna adresa ili ime zaustavlja pokretanje.
- **`wav.ts`**: `isDictationWav`, je li datoteka točno WAV iz ugovora; duljina se računa iz bajtova.
- **`recognizer.ts`**: priključak `SpeechRecognizer` i jedini adapter, `POST /inference` u obliku whisper.cpp poslužitelja. Neuspjeh je jedna zatvorena riječ, bez uzroka i bez sadržaja.
- **`limits.ts`**: odsječci po osobi u minuti i istodobno, te istodobna prepoznavanja cijelog procesa; brojači su u memoriji jednog procesa.

Ne sprema i ne bilježi ni zvuk ni tekst. `fetch` ubacuje `server/http/dictation`, jedini pozivatelj.
