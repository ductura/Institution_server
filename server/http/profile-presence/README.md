# profile-presence

HTTP edge of `profile.presence.get` and `profile.presence.put` (SRV-STANJE): the signed-in person
reads and sets their presence, one of `online`, `busy`, `away`, or `null` for none. The rule is in
`server/profile/presence.ts`; the owner alone, from the session, is the database's
(`identity.my_presence`, `identity.set_my_presence`, forced RLS on `identity.user_presence`). The
contract is in `docs/contracts/profile-presence-v1.md`.
