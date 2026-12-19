# profile-away

HTTP edge of `profile.away.get` and `profile.away.put` (POST-SRV-ODSUTNOST): the signed-in person
reads and sets their away period, `{away: {startsAt, endsAt, note} | null, active}`; `{away: null}`
clears it. The owner alone, from the session, is the database's (`identity.my_away`,
`identity.set_my_away`, forced RLS on `identity.user_away`, migration 20261225330000); the port is
`createAwayPort` in `server/database/messages/away.ts`. While the period holds, the note is shown
to whoever writes to the person, at most once a day per conversation and never to the person
themselves (`awayNotices` of `messages.conversation-messages.get`), and the other members read the
person in `awayMemberIds` of `messages.conversations.get`. The server sends a state; the words
"Odsutan" and "Odsutna" are the front's.
