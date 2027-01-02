// SRV-1706, plan M10.4-P02 (PRODUCT §5 rule 17, D-150, DAN-294): every path
// that returns the content of a work or its summary, and the row of
// audit.access_log each writes when someone other than the owner reads. The
// paths are the functions of the main database the web role (ductus_app) may
// execute and that reach a table holding the text of a work, directly or
// through a function they call; the HTTP side is each file of server/ that
// calls one of them.
//
// Two tests hold the list to the code:
// - work-read-paths.pg.integration.test.ts walks the migrated catalogue: the
//   functions that reach a content table are exactly those below, each of
//   WORK_READ_PATHS reaches the writer with its surfaces, and a teacher's read
//   writes the row while the owner's does not;
// - access-log.test.ts checks that the callers in server/ are exactly
//   those named here, so a new adapter over a listed function is not missed.
// A new content read is either added to WORK_READ_PATHS with its row, or to
// NOT_A_PERSON_READ with the reason no person other than the owner reads text.

/** The surfaces audit.access_log allows (20261208100000). */
export type LoggedSurface =
  | "live_view"
  | "process_summary"
  | "fast_path"
  | "replay"
  | "submitted_text"
  | "shared_text"
  | "declaration";

export type WorkReadPath = {
  /** schema.name of the function the web role executes. */
  fn: string;
  returns: "content" | "summary";
  /** The surfaces the read writes. */
  surfaces: readonly LoggedSurface[];
  /** The pgTAP test that proves the row and the owner's silence. */
  proof: string;
  /** The files of server/ that call it (tests left out). */
  callers: readonly string[];
};

export type NotAPersonRead = {
  fn: string;
  /**
   * operator_exit (PRAVO-IZVOZ-USTANOVA, M10.6-P02): the platform operator's
   * export of all data of an institution on its written request (D-274 MQ12),
   * no read of a work by a person; whether it belongs in the student's access
   * log is open for the owner (PR #1530).
   */
  why: "owner_only" | "write" | "no_content" | "operator_exit";
  note: string;
  callers: readonly string[];
};

export const WORK_READ_PATHS: readonly WorkReadPath[] = [
  {
    fn: "collaboration.read_teacher_live_state",
    returns: "content",
    surfaces: ["submitted_text", "shared_text"],
    proof: "db/main/tests/604-named-review.sql",
    callers: ["server/database/live-state.ts"],
  },
  {
    fn: "collaboration.create_shared_suggestion",
    returns: "content",
    surfaces: ["submitted_text", "shared_text"],
    proof: "db/main/tests/604-named-review.sql",
    callers: ["server/database/suggestions/suggestions.ts"],
  },
  {
    fn: "collaboration.create_shared_suggestion_comment",
    returns: "content",
    surfaces: ["submitted_text", "shared_text"],
    proof: "db/main/tests/604-named-review.sql",
    callers: ["server/http/collaboration-comments/store.ts"],
  },

  {
    fn: "collaboration.read_live_state",
    returns: "content",
    surfaces: ["live_view", "submitted_text"],
    proof: "db/main/tests/122-access-log-reader-roles.sql",
    callers: [
      "server/collaboration/live-route.ts",
      "server/database/live-state.ts",
      "server/database/interview-question-suggestions/index.ts",
      "server/database/suggestions/suggestions.ts",
      "server/database/teacher-submitted-version/index.ts",
      "server/http/collaboration-comments/store.ts",
      "server/http/export/read-source.ts",
      "server/http/time-machine/store.ts",
    ],
  },
  {
    fn: "app.read_process_summary_source",
    returns: "summary",
    surfaces: ["process_summary"],
    proof: "db/main/tests/081-audit-access-log-write.sql",
    callers: ["server/projection/process-summary.ts"],
  },
  {
    fn: "app.fast_path_works",
    returns: "content",
    surfaces: ["fast_path"],
    proof: "db/main/tests/085-fast-path-works.sql",
    callers: ["server/database/submitted-works/submitted-works.ts", "server/teacher/fast-path.ts"],
  },
  {
    fn: "app.read_replay_source",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/089-replay-source.sql",
    callers: ["server/database/paragraph-restore/index.ts", "server/database/replay-source.ts"],
  },
  {
    fn: "app.read_replay_checkpoints",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/089-replay-source.sql",
    // F4S-08: the commit reads the owner's own current document; only the
    // owner's session passes the commit context, and an owner's read is not logged.
    // SRV-MOJI-ZADACI-NAPREDAK: the word count reads only the documents
    // app.student_own_work_heads names, the caller's own works or the document
    // their present team shares; only the
    // number leaves the server.
    // SRV-TEMPO-PISANJA-RUTA: the writing pace reads only the checkpoints
    // app.student_own_work_pace_points names, of the same works; only
    // word counts leave the server.
    callers: [
      "server/database/commit-history.ts",
      "server/database/replay-source.ts",
      "server/database/student-assignments-progress.ts",
      "server/database/writing-pace/index.ts",
      "server/http/time-machine/store.ts",
    ],
  },
  {
    fn: "app.read_replay_resolutions",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/289-evidence-revision-resolution.sql",
    callers: ["server/database/replay-source.ts"],
  },
  {
    // SRV-VRACANJE-VERZIJE-DNEVNIK: each segment of the record recorded as a restore.
    fn: "app.read_replay_restores",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/365-replay-restores.sql",
    callers: ["server/database/replay-restores/index.ts"],
  },
  {
    // 3-R19: each segment of the record recorded as the restore of one paragraph.
    fn: "app.read_replay_paragraph_restores",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/589-paragraph-restore.sql",
    callers: ["server/database/paragraph-restore/index.ts"],
  },
  {
    // VR-2b: the same marks for the process summary details; no replay was opened.
    fn: "app.read_process_summary_restores",
    returns: "summary",
    surfaces: ["process_summary"],
    proof: "db/main/tests/509-process-summary-restores.sql",
    callers: ["server/database/replay-restores/index.ts"],
  },
  {
    // OS-2: the client's statements for the process summary and the fast path.
    fn: "app.read_process_summary_steps_not_received",
    returns: "summary",
    surfaces: ["process_summary", "fast_path"],
    proof: "db/main/tests/541-process-summary-steps-not-received.sql",
    callers: ["server/database/replay-steps-not-received/index.ts", "server/teacher/fast-path.ts"],
  },
  {
    // REPRO-SESIJE-SRV: the session and acceptance minute of each segment of the record.
    // Still executable by the web role, now called from SQL by the arrivals reader.
    fn: "app.read_replay_sessions",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/327-replay-sessions.sql",
    callers: [],
  },
  {
    // R-132: the original reader logs the opening before the arrival flags are joined.
    fn: "app.read_replay_sessions_with_arrivals",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/327-replay-sessions.sql",
    callers: ["server/database/replay-source.ts"],
  },
  {
    // IP-13: the author, session and acceptance minute of each segment of the record.
    fn: "app.read_replay_authors",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/508-replay-authors.sql",
    callers: ["server/database/replay-authors.ts"],
  },
  {
    // SRV-PRIJEDLOG-DNEVNIK: the accepted teacher's suggestions the record holds, with their anchor.
    fn: "app.read_replay_suggestions",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/365-replay-suggestions.sql",
    callers: ["server/database/replay-source.ts"],
  },
  {
    // OPORAVAK-SLANJA: each segment of the record with the client's statement.
    fn: "app.read_replay_steps_not_received",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/535-replay-steps-not-received.sql",
    callers: ["server/database/replay-steps-not-received/index.ts"],
  },
  {
    // R-13-SRV: where the comments and the declarations stand in the replay, never their text.
    fn: "app.read_replay_moments",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/540-replay-moments.sql",
    callers: ["server/database/replay-moments/index.ts"],
  },
  {
    fn: "app.read_work_versions",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/152-work-versions.sql",
    callers: [
      "server/database/work-versions/work-versions.ts",
      "server/http/time-machine/store.ts",
    ],
  },
  {
    fn: "app.read_shown_versions",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/426-shown-revision.sql",
    callers: ["server/database/work-versions/work-versions.ts"],
  },
  {
    fn: "app.read_work_export",
    returns: "content",
    surfaces: ["replay"],
    proof: "db/main/tests/153-work-export.sql",
    // SRV-1312: the portable record reads the owner's own submitted text; no teacher, no log row.
    callers: [
      "server/database/portable-record/portable-record.ts",
      // NF-S-REPOZITORIJ-SRV: the student owner's own submitted text for the repository package; no log row.
      "server/database/repository-package/index.ts",
      // SRV-PREDANO-7: the teacher's read of a submitted version; the RPC writes the replay row.
      "server/database/teacher-submission-version/index.ts",
      // DAN-1683: also the teacher's PDF, through readWorkExport; the same row as the Word file.
      "server/database/work-export/work-export.ts",
    ],
  },
  {
    fn: "app.peer_review_work",
    returns: "content",
    surfaces: ["submitted_text"],
    proof: "db/main/tests/249-peer-review.sql",
    // SRV-V19-RECENZIJA-BAZA (OP-V19-6, provisional): the reviewer's reading of an author's
    // submitted text is logged with the real reader and the role peer_reviewer; the author's
    // log (read_my_access_log, the data export) shows that role and no identity.
    // SRV-V19-RECENZIJA-RUTE: the reviewer's work route reaches it through this adapter.
    callers: ["server/database/peer-review/index.ts"],
  },
  {
    fn: "app.teacher_declaration",
    returns: "content",
    surfaces: ["declaration"],
    proof: "db/main/tests/210-teacher-declaration-read.sql",
    // SRV-1213 (#580): the teacher's declaration read route reaches it through this adapter.
    callers: ["server/database/teacher-declaration/index.ts"],
  },
  {
    fn: "app.teacher_declaration_answer",
    returns: "content",
    surfaces: ["declaration"],
    proof: "db/main/tests/232-declaration-question.sql",
    // SRV-IZJAVA-PITANJE: the student's answer bound with the declaration, read in the same
    // transaction as app.teacher_declaration; the read writes the 'declaration' access-log row.
    callers: ["server/database/teacher-declaration/index.ts"],
  },
  {
    fn: "app.teacher_declaration_conversation",
    returns: "content",
    surfaces: ["declaration"],
    proof: "db/main/tests/261-teacher-declaration-conversation.sql",
    // F4-NAS-R04-SRV: the course teacher reads a conversation attached to the bound declaration,
    // up to its throughSeq; the read writes the 'declaration' access-log row.
    callers: ["server/database/teacher-declaration/conversation.ts"],
  },
  {
    fn: "app.teacher_declaration_reflection",
    returns: "content",
    surfaces: ["declaration"],
    proof: "db/main/tests/413-declaration-always-reflection.sql",
    // AI-IZJAVA-UVIJEK-SRV: the student's optional reflection bound with the declaration, read in
    // the same transaction as app.teacher_declaration; the read writes the 'declaration' row.
    callers: ["server/database/teacher-declaration/index.ts"],
  },
];

export const NOT_A_PERSON_READ: readonly NotAPersonRead[] = [
  {
    fn: "collaboration.share_work_revision",
    why: "no_content",
    note: "Checks the checkpoint and returns only the share id, teacher id and revision.",
    callers: ["server/http/live-revision-shares.ts"],
  },
  {
    fn: "app.record_requested_submission",
    why: "write",
    note: "compares the hash of the kept text with the one of the request and records the submission; answers the outcome and the id, never the text (590)",
    callers: ["server/evidence/submission.ts"],
  },
  {
    fn: "collaboration.list_change_criteria",
    why: "no_content",
    note: "OC-60: the caller's own links between a block and a rubric criterion; the segments only say whether a revision is on the versions list, and no text, hash or time of them leaves the function",
    callers: ["server/database/change-criteria/index.ts"],
  },
  {
    fn: "collaboration.save_change_criterion",
    why: "no_content",
    note: "OC-60: writes or removes one such link after the same check of the two revisions; returns only the rubric version",
    callers: ["server/database/change-criteria/index.ts"],
  },
  {
    fn: "app.record_paragraph_restore",
    why: "write",
    note: "compares one paragraph of three revisions of the owner's own work before it records the restore; answers the outcome, never the text (589)",
    callers: ["server/database/paragraph-restore/index.ts"],
  },
  {
    fn: "app.record_refused_transition",
    why: "write",
    note: "checks the owner's own open work through app.evidence_commit_context before it records why a step of the record was refused; answers the outcome or the kind, never the text (596)",
    callers: ["server/database/refused-transition.ts"],
  },
  {
    fn: "app.replay_author_notice",
    why: "no_content",
    note: "D-342: checks replay access and notice coverage over the selected segment hashes. Returns only the template number 4 or NULL, never content, hashes, people or a summary. Opening the names through app.read_replay_authors still logs the replay.",
    callers: [],
  },
  {
    fn: "app.read_replay_drawing_versions",
    why: "no_content",
    note: "R-11: reads the segment hashes of the record only to place the versions of the drawings. Returns the last hash before each version and its title, summary and image description, never the text of the work; the reads of drawings are not logged (work-drawings-v1, Granice).",
    callers: ["server/database/replay-drawing-versions/index.ts"],
  },
  {
    fn: "app.open_student_work",
    why: "owner_only",
    note: "the owner opens their own work to write (principal_id = actor); with a shared document (NF-S-TIM-DOK-SRV-2) a current member opens the team's one work, which belongs to the team and which each member writes as its student (actor_role 'student', as audit.reader_role never logs the owner), so it is no read of another person's work; a former member opens nothing of it",
    callers: ["server/database/open-work.ts", "server/database/student-work/start.ts"],
  },
  {
    fn: "app.read_own_reconstruction_checkpoint",
    why: "owner_only",
    note: "the owner's own earlier text in the time machine; for a shared document every present member of the team reads it as the holder does",
    callers: ["server/http/time-machine/store.ts"],
  },
  {
    fn: "app.read_submission_word_source",
    why: "owner_only",
    note: "IDE-F3-SRV-PREDAJA-BLOK: the text of the revision the caller submits, only for whoever acts for the work as the submission decides (its own student, for a shared document a current member of its team, as app.open_student_work); only its word count is used and only the bounds not met leave the server",
    callers: ["server/database/submission-word-range.ts"],
  },
  {
    fn: "app.read_own_reuse_sources",
    why: "owner_only",
    note: "ED-NOV-05-SRV: the caller's own work and an own earlier submitted work, compared with each other; both must belong to the caller as a student, so a teacher, a mentor and another student get no text; only the passages the two share leave the server",
    callers: ["server/database/own-reuse/index.ts"],
  },
  {
    fn: "app.read_submission_record",
    why: "owner_only",
    note: "the owner's own submission request (principal_id = actor)",
    callers: ["server/evidence/submission-record.ts"],
  },
  {
    fn: "declaration.read_statement",
    why: "owner_only",
    note: "the student's own declaration on their assignment",
    callers: [
      "server/database/portable-record/grade-record.ts",
      "server/database/statement/index.ts",
    ],
  },
  {
    fn: "declaration.submission_gate",
    why: "owner_only",
    note: "PIL-K-IZJAVA-SRV: whether the owner's own declaration is confirmed for the revision they submit; one word, never text; since AI-IZJAVA-UVIJEK-SRV only through submission_gate_for_form",
    callers: [],
  },
  {
    fn: "declaration.submission_gate_for_form",
    why: "owner_only",
    note: "AI-IZJAVA-UVIJEK-SRV: submission_gate, after marking the declaration required where the institution has a published form; one word, never text",
    callers: ["server/database/declaration/index.ts"],
  },
  {
    fn: "declaration.list_conversations",
    why: "owner_only",
    note: "F4-PRE-R02-SRV2: the student's own conversations as declaration candidates; the transfer links of their own document only mark a conversation transferred, never return text",
    callers: ["server/database/statement/index.ts"],
  },
  {
    fn: "app.team_document_changes_since",
    why: "owner_only",
    note: "IP-6: the shared document of the caller's own present team only, for its members; the holder outside a team, a former member and every other relation read not_found",
    callers: ["server/database/team-document-changes.ts"],
  },
  {
    fn: "institution.student_writing_pace",
    why: "owner_only",
    note: "SRV-TEMPO-PISANJA-RUTA: the caller's own work only (principal_id = actor, or the document the caller's present team shares); it names which kept checkpoints end each day and returns no text, the word counts come from app.read_replay_checkpoints",
    callers: ["server/database/writing-pace/index.ts"],
  },
  {
    fn: "app.evidence_commit_context",
    why: "write",
    note: "the state the owner's next commit continues from (principal_id = actor)",
    callers: ["server/database/commit-context.ts"],
  },
  {
    fn: "app.commit_evidence_segment",
    why: "write",
    note: "the owner's commit of evidence (principal_id = actor)",
    callers: ["server/database/commit-evidence.ts"],
  },
  {
    fn: "app.prepare_submission_receipt",
    why: "write",
    note: "the receipt of the owner's own submission (principal_id = actor)",
    callers: ["server/evidence/submission-receipt.ts"],
  },
  {
    fn: "collaboration.publish_live_state",
    why: "write",
    note: "the owner publishes their live text; the answer is an outcome and a write token",
    callers: ["server/collaboration/live-route.ts", "server/database/live-state.ts"],
  },
  {
    fn: "declaration.save_statement",
    why: "write",
    note: "the student saves their own declaration; since SRV-IZJAVA-PITANJE only through save_statement_answer",
    callers: [],
  },
  {
    fn: "declaration.save_statement_answer",
    why: "write",
    note: "the student saves their own declaration and their own answer to the teacher's question; since F4-PRE-R02-SRV2 only through save_statement_explained",
    callers: [],
  },
  {
    fn: "declaration.save_statement_explained",
    why: "write",
    note: "the student saves their own declaration, answer and explanation of a mismatch with the record; since AI-IZJAVA-UVIJEK-SRV only through save_statement_reflected",
    callers: [],
  },
  {
    fn: "declaration.save_statement_reflected",
    why: "write",
    note: "AI-IZJAVA-UVIJEK-SRV: the student saves their own declaration, answer, explanation and optional reflection",
    callers: ["server/database/statement/index.ts"],
  },
  // NF-S-TIM-DOK-SRV-2: the record of a team's shared document (20261223380000).
  {
    fn: "app.team_document_record",
    why: "no_content",
    note: "the revision, the member and the minute of each segment of a team's document; never the text of a segment",
    callers: ["server/database/settings/citation-style.ts", "server/database/work-team/index.ts"],
  },
  // PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: the saved text the Lekta changes are checked against (20261225290000).
  {
    fn: "app.work_lekta_revision_texts",
    why: "owner_only",
    note: "only the student owner of the work and a present member of the team that shares it (ZD403 for the teacher and everyone else) read the text of a revision and the one before, for the server's check of their Lekta changes; the text never leaves the server",
    callers: ["server/database/origin-kind/index.ts"],
  },
  {
    fn: "collaboration.publish_teacher_direct_edit",
    why: "no_content",
    note: "a teacher's direct edit; the answer is an outcome and a write token, never the text",
    callers: ["server/database/direct-edit/direct-edit.ts"],
  },
  // SRV-ED42-PRIJEDLOZI: a teacher's text suggestions (20261220190000).
  {
    // NAS-PROTO-PODRIJETLO-SRV: the evidence commit binds an accepted suggestion's application.
    fn: "collaboration.bind_suggestion_application",
    why: "owner_only",
    note: "only the student owner's evidence commit binds; it compares the hashes of the owner's own revisions and answers 0 or 1, never text",
    callers: ["server/database/commit-evidence.ts"],
  },
  {
    fn: "collaboration.create_suggestion",
    why: "no_content",
    note: "a teacher's suggestion is bound to the hash of the live state; the answer is the new id, never the text",
    callers: ["server/database/suggestions/suggestions.ts"],
  },
  // ED-D-PRIJEDLOG-SRV: a comment with a suggestion (20261221710000).
  {
    fn: "collaboration.create_suggestion_comment",
    why: "no_content",
    note: "a comment and its suggestion bound to the hash of the live state; the answer is the new id, never the text",
    callers: ["server/http/collaboration-comments/store.ts"],
  },
  {
    fn: "collaboration.guard_shown_comment",
    why: "no_content",
    note: "locks and checks the revision and hash before a comment write; returns true or refuses, never content",
    callers: [
      "server/http/collaboration-comments/placed.ts",
      "server/http/collaboration-comments/store.ts",
    ],
  },
  // ED-OGL-18-MJESTO-SRV: a comment on the title or a whole node (20261227280000).
  {
    fn: "collaboration.create_placed_comment",
    why: "no_content",
    note: "publishes the teacher's comment on the work title or a whole node; returns only the new thread id, never the text",
    callers: ["server/http/collaboration-comments/placed.ts"],
  },
  {
    fn: "collaboration.create_typed_comment",
    why: "no_content",
    note: "publishes the teacher's comment with its kind and optional suggestion; returns only the new thread id",
    callers: ["server/http/collaboration-comments/store.ts"],
  },
  {
    fn: "collaboration.decide_suggestion",
    why: "owner_only",
    note: "only the student owner decides; accept answers the owner's own live state to apply the suggestion to",
    callers: ["server/database/suggestions/suggestions.ts"],
  },
  {
    fn: "collaboration.reject_suggestion",
    why: "owner_only",
    note: "E27: only the student owner rejects, with an optional reason; answers nothing",
    callers: ["server/database/suggestions/suggestions.ts"],
  },
  {
    fn: "collaboration.list_direct_edit_record",
    why: "no_content",
    note: "kinds, sources, modes, byte counts and five-minute times of direct edits, never text",
    callers: ["server/database/direct-edit/direct-edit.ts"],
  },
  {
    // NAS-PROTO-PODRIJETLO-SRV: the accept records how the suggestion applies.
    fn: "collaboration.record_suggestion_application",
    why: "owner_only",
    note: "only the student owner, in the transaction of the acceptance; it compares the hash of the owner's own live state and answers nothing",
    callers: ["server/database/suggestions/suggestions.ts"],
  },
  {
    fn: "collaboration.rereview_revision_request",
    why: "no_content",
    note: "the state of a revision request (outcome, sequence, version, state)",
    callers: [
      "server/collaboration/revision-requests.ts",
      "server/http/revision-requests/store.ts",
    ],
  },
  {
    // NAS-PROTO-PODRIJETLO-SRV: collaboration.suggestion-origins.post.
    fn: "collaboration.suggestion_origin_ranges",
    why: "no_content",
    note: "suggestion ids, node ids and UTF-16 offsets bound to one revision, never text",
    callers: ["server/database/suggestions/suggestions.ts"],
  },
  {
    fn: "app.retention_candidates",
    why: "no_content",
    note: "the administrator's retention dry run (SRV-1304): one count per data class, never a text, an id or a time",
    callers: ["server/database/retention-dry-run/index.ts"],
  },
  {
    fn: "app.teacher_declaration_unbound",
    why: "no_content",
    note: "SRV-IZJAVA-AI-UNBOUND: the ids and record hashes of the student's transfer records that no segment with a receipt names, never a text; read in the same transaction as app.teacher_declaration, whose read writes the 'declaration' access-log row",
    callers: ["server/database/teacher-declaration/index.ts"],
  },
  {
    fn: "app.institution_exit_sources",
    why: "no_content",
    note: "PRAVO-IZVOZ-USTANOVA: the constant list of the source tables of an institution's exit with their data class, never a row",
    callers: ["server/database/institution-exit/index.ts"],
  },
  {
    fn: "app.read_work_ai_transfers",
    why: "no_content",
    note: "R-9: reads the record only to find which transfers of the assistant it names; returns the id, the time and the assignment's AI level of each, never the text or the answer",
    callers: ["server/database/ai-transfer/index.ts"],
  },
  {
    fn: "app.work_export_rules",
    why: "no_content",
    note: "app.submission_rules_of checks the eligible submission against its checkpoint; only the outcome, submission ID and rule identifiers leave this function, never the work or its hash",
    callers: [
      "server/database/settings/citation-style.ts",
      "server/database/work-export/format.ts",
    ],
  },
  // LEKTA-IZVOZ-VERZIJE: whether the rules of an exported version are known (DAN-1677).
  {
    fn: "app.work_export_rules_state",
    why: "no_content",
    note: "asks app.work_export_rows only whether the version may be exported; the answer is one of four words (in_force, found, not_recorded, not_found), never text, a profile or a time",
    callers: ["server/database/work-export/state.ts"],
  },
  {
    fn: "app.operator_institution_exit_rows",
    why: "operator_exit",
    note: "PRAVO-IZVOZ-USTANOVA (M10.6-P02, owner decision Ductus#2071 c.7641121757): the platform operator's reader of every row of one institution, only while its exit runs, only behind step 8; the rows go into the package handed to the institution itself, never to a teacher, a mentor or another student. No access-log row: whether the exit counts as an opening of each work (PRODUCT §5 rule 17) is open for the owner",
    callers: ["server/database/institution-exit/index.ts"],
  },
  {
    fn: "institution.my_attachment_blurs",
    why: "no_content",
    note: "asks only whether a submitted version names the picture; answers a boolean, never the text (583)",
    callers: ["server/database/work-attachments/work-attachments.ts"],
  },
  {
    fn: "institution.read_work_attachment",
    why: "no_content",
    note: "asks only whether a submitted version names the picture, to choose the original or its copy; answers the picture's row, never the text (583)",
    callers: ["server/database/work-attachments/work-attachments.ts"],
  },
  {
    fn: "institution.work_attachments",
    why: "no_content",
    note: "the same choice for each picture of the list; answers their rows, never the text (583)",
    callers: ["server/database/work-attachments/work-attachments.ts"],
  },
];
