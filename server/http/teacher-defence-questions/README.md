# teacher-defence-questions

HTTP edge of the mentor's own questions for the defence of a submitted work (SRV-PREDANO-2,
Ductus#2071, LAB-EDITOR c.7667121802): `teacher.defence-questions.get` and
`teacher.defence-questions.post` on `/api/v1/teacher/works/{documentId}/defence-questions`.

- The edge checks only the session cookie (401), the id of the path (one that is not an id is
  404), and for a POST the media type (415), the bounded body (400) and its shape and text rule
  (422). Then it calls the port `createTeacherDefenceQuestions`
  (`server/database/teacher-defence-questions`).
- Who may is decided by the database alone (`collaboration.create_defence_question`,
  `list_defence_questions`; pgTAP `db/main/tests/357-teacher-defence-question.sql`). Only a teacher
  of the work writes and lists, and only their own questions. Another teacher of the same work gets
  an empty list. The student and everyone else get the same 404 as for a work that is not there
  (C-23).
- A question never reaches the work, its comments, the summary, an export or the submission. No
  other route reads it. A listing the contract does not allow is 503, never sent half-checked.
- A throw from the port is 503 and is reported.

Tests: `index.integration.test.ts` checks the edge over a fake port against the contract vectors.
`teacher-defence-questions.pg.integration.test.ts` runs the routes, the port and the RPCs together
on PostgreSQL.
