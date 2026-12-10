# profile-photo

HTTP edge of the signed-in person's own profile photo (SRV-SLIKA), for every role:
`me.profile-photo.get`, `me.profile-photo-image.get`, `me.profile-photo.put` and
`me.profile-photo.delete`. WEB shows `photo.url` as the face of the avatar menu
(`SideShellPerson.photo`) and keeps the initials when `photo` is null.

The image of a `PUT` is read from its bytes as a whole PNG or JPEG with the same reading as work
attachments (`server/http/attachments`, `imageDetails`), bounded to 2 MiB and 4096 pixels a side,
and kept without its location and other metadata (`withoutMetadata`). The bytes are served only
under their SHA-256, with nosniff and an immutable cache. The owner alone, from the session, is the
database's (`identity.my_profile_photo`, `identity.my_profile_photo_bytes`,
`identity.set_my_profile_photo`, `identity.delete_my_profile_photo`, forced RLS on
`identity.profile_photo`). The contract is in `docs/contracts/profile-photo-v1.md`.
