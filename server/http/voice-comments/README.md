# voice-comments

`GET` i `POST /api/v1/works/{documentId}/voice-comments`, `GET .../{voiceCommentId}/audio` i `DELETE .../{voiceCommentId}` (`work.voice-comments.get`, `work.voice-comments.post`, `work.voice-comment-audio.get`, `work.voice-comment.delete`; GLASOVNI-KOMENTAR-SRV, Ductus#2074, N-04). Tanki HTTP rub nad `server/database/voice-comments`: sesija, oblik zahtjeva, zatvoreni odgovori i čitanje zvuka iz bajtova (potpis spremnika, do 2 MiB, do dvije minute); tko smije odlučuje baza. Ugovor: `docs/contracts/voice-comment-v1.md`.

Neobvezni `requestKey` (ARH-S9b) čini ponovljeno slanje sigurnim: isti ključ i isti sadržaj vraćaju ishod prvog poziva bez novog zapisa, a isti ključ s drugim sadržajem je 422 `invalid_input`. Vrijedi za stvaranje glasovnog komentara. Ključ se bazi predaje malim slovima. Obrazac: [server/database/README.md](../../database/README.md), „Ključ zahtjeva”.
