# voice-comments

`GET` i `POST /api/v1/works/{documentId}/voice-comments`, `GET .../{voiceCommentId}/audio` i `DELETE .../{voiceCommentId}` (`work.voice-comments.get`, `work.voice-comments.post`, `work.voice-comment-audio.get`, `work.voice-comment.delete`; GLASOVNI-KOMENTAR-SRV, Ductus#2074, N-04). Tanki HTTP rub nad `server/database/voice-comments`: sesija, oblik zahtjeva, zatvoreni odgovori i čitanje zvuka iz bajtova (potpis spremnika, do 2 MiB, do dvije minute); tko smije odlučuje baza. Ugovor: `docs/contracts/voice-comment-v1.md`.
