# me-pins

HTTP edge of `me.pins.get` and `me.pins.put` (SRV-ME-PINS): the signed-in person reads and
replaces their pinned places, up to five `{href, label}`. The rule of a list is in
`server/profile/pins.ts`; the owner alone, from the session, is the database's
(`identity.my_pins`, `identity.set_my_pins`, forced RLS on `identity.user_pins`). The codes of a
refused list are in `docs/contracts/me-pins-v1.md`.
