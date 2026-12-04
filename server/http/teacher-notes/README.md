# teacher-notes

HTTP edge of the mentor's own notes on a work (ED-CIJELI-SRV-PRIVATNE-BILJESKE, D-130):
`work.teacher-notes.get` and `work.teacher-notes.post` on `/api/v1/works/{documentId}/teacher-notes`,
and `teacher.note.delete` on `/api/v1/teacher-notes/{noteId}`.

- The edge checks only the session cookie (401), the id of the path (one that is not an id is
  404), and for a POST the media type (415), the bounded body (400) and its shape and text rule
  (422). Then it calls the port `createTeacherNotes` (`server/database/teacher-notes.ts`, SRV-8B).
- Who may is decided by the database alone (`collaboration.create_teacher_note`, `list_teacher_notes`,
  `delete_teacher_note`; pgTAP `db/main/tests/158-teacher-notes-access.sql`). Only a teacher of the
  work writes and lists, and only their own notes. Another teacher of the same work gets an empty
  list. The student and everyone else get the same 404 as for a work that is not there (C-23),
  and so does a DELETE of another person's note.
- A note never reaches the work, its comments, the summary, an export or the submission. No
  other route reads it.
- A throw from the port is 503 and is reported.

Tests: `index.integration.test.ts` checks the edge over a fake port against the contract vectors.
`teacher-notes.pg.integration.test.ts` runs the routes, the port and the RPCs together on PostgreSQL.
