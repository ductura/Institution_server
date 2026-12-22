# work-defence

HTTP edge of the live defence of a work (STUDIO-15-SRV, Ductus#2074, "Ductura Studio 60" functions
55, 56 and 57): `work.defence.get` on `/api/v1/works/{documentId}/defence`, `teacher.defence.post` on
`/api/v1/teacher/works/{documentId}/defence` and `student.defence.post` on
`/api/v1/student/works/{documentId}/defence`.

- The edge checks only the session cookie (401), the id of the path (one that is not an id is 404),
  and for a POST the media type (415), the bounded body (400) and its shape and text rule (422).
  Then it calls the port `createWorkDefence` (`server/database/work-defence`).
- Who may and whose turn it is are decided by the database alone (`collaboration.read_work_defence`,
  `act_in_work_defence`; pgTAP `db/main/tests/384-work-defence.sql`). A teacher of the work opens,
  asks and closes; its student answers with evidence. A step out of turn or from a stale tab is 409.
  Everyone else gets the same 404 as for a work that is not there (C-23).
- The read groups the steps by round; a round's state comes from its last step. A reading the
  contract does not allow is 503, never sent half-checked. A throw from the port is 503 and is
  reported.

Tests: `index.integration.test.ts` checks the edge over a fake port against the contract vectors.
`work-defence.pg.integration.test.ts` runs the routes, the port and the RPCs together on PostgreSQL.

ARH-C1: `teacher.defence.post` prima neobavezni `expectedSubmissionId`, id predaje koju je nastavnik vidio (`null`: rad bez predaje). Druga predaja daje 409 i korak se ne upisuje; bez polja ruta radi kao prije.
