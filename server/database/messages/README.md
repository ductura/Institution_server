# Poruke među ulogama (baza)

Port `createMessagesPort` nad funkcijama migracije 20261223300000 (PORUKE-SRV, Ductus#2071): `institution.start_conversation`, `post_conversation_message`, `my_conversations`, `conversation_messages` i `read_conversation`.

- Razgovor je izravan (točno dva člana, najviše jedan po paru) ili grupni (2 do 100 članova, neobavezan naslov). Počinje prvom porukom; izravni razgovor koji već postoji prima poruku umjesto novog.
- Pristup daje samo članstvo (C-23): samo član čita, piše i označava razgovor pročitanim. Član može biti svaki račun iste ustanove, bez obzira na ulogu; račun druge ustanove isti je kao nepostojeći (`not_found`).
- Odbijanja su ishodi: ZD401 `unauthorized`, ZD404 `not_found`, ZD422 `invalid_input`, ZD429 `too_many_requests` (20 poruka u minuti, 500 u 24 sata, 30 novih razgovora u 24 sata po korisniku).
- Poruke se ne mijenjaju i ne brišu; čuvaju se trajno. Nakon upisa port u istoj transakciji čita upisani redak natrag.
- Stranica ima 50 redaka; baza daje najviše 51, a 51. samo javlja da ih ima još (`nextBefore` je id 50.).
- Obavijesti ostalim članovima čita `listConversationMessages` u `../notifications`.
