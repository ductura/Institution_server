# Poruke među ulogama (baza)

Port `createMessagesPort` nad funkcijama migracije 20261223330000 (PORUKE-SRV, Ductus#2071): `institution.start_conversation`, `post_conversation_message`, `my_conversations`, `conversation_messages` i `read_conversation`.

- Razgovor je izravan (točno dva člana, najviše jedan po paru) ili grupni (2 do 100 članova, neobavezan naslov). Počinje prvom porukom; izravni razgovor koji već postoji prima poruku umjesto novog.
- Pristup daje samo članstvo (C-23): samo član čita, piše i označava razgovor pročitanim. Član može biti svaki račun iste ustanove, bez obzira na ulogu; račun druge ustanove isti je kao nepostojeći (`not_found`).
- Tko smije započeti razgovor s osobom određuje njezin `messages.allow_from` (POST-SRV-PORUKE-POSTAVKE, migracija 20261225310000): cijela ustanova (zadano), moji kolegiji i mentori ili samo osoblje. Obvezni putevi ostaju otvoreni: mentor i vlastiti student, nastavnik i student istog kolegija te službena poruka administratora i referade. Odbijen pošiljatelj dobiva isti `not_found` kao za nepostojećeg primatelja, na istom mjestu puta. Izravni razgovor koji dvoje već imaju prima poruku kao prije.
- Odbijanja su ishodi: ZD401 `unauthorized`, ZD404 `not_found`, ZD422 `invalid_input`, ZD429 `too_many_attempts` (20 poruka u minuti, 500 u 24 sata, 30 novih razgovora u 24 sata po korisniku).
- Poruke se ne mijenjaju i ne brišu; čuvaju se trajno. Nakon upisa port u istoj transakciji čita upisani redak natrag.
- Stranica ima 50 redaka; baza daje najviše 51, a 51. samo javlja da ih ima još (`nextBefore` je id 50.).
- Obavijesti ostalim članovima čita `listConversationMessages` u `../notifications`.
- Utišavanje i arhiviranje (POST-SRV-PORUKE-UTISAJ, migracija 20261225290000): `mute` i `archive` nad `institution.mute_conversation` i `archive_conversation`, stanje je samo člana koji ga postavlja. Popis razgovora uz svaku stranicu jednim pozivom `institution.my_conversation_settings` dodaje `muted`, `mutedUntil` i `archived`; razgovor bez retka nije utišan ni arhiviran. Utišan razgovor ne stvara obavijest (dok utišavanje traje), a poruke ostaju i broje se kao nepročitane.
