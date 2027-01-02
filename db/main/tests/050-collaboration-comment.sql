-- B-10 / DAN-86: comments on a paragraph (docs/BACKEND.md 4.11). Attacks 1
-- to 12 of issue #177 are the acceptance criteria; every person, course and
-- text below is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- One document of Ana on Z1 (fak-a) and one of Tomo on Z3 (fak-b), with a
-- revision, a package and a segment each, as the evidence role writes them.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-b', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 'project-b', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 0, pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.package (
  id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes
) VALUES
  ('pkg-a', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-a', 'project-a', pg_temp.id('ana'), 'standard-v1', 2097152);
INSERT INTO evidence.segment (
  id, evidence_package_id, institution_id, document_id, principal_id, session_id, sequence_from, sequence_to,
  event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at
) VALUES
  ('segment-a', 'pkg-a', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'synthetic-session-a', 1, 1, 1,
   jsonb_build_object('segmentHash', repeat('b', 64), 'payloadBytes', 123), repeat('b', 64), 123,
   'synthetic://pkg-a/segment-a', now());
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Everything the evidence schema holds, as one value (attack 6).
CREATE FUNCTION pg_temp.evidence_print() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(string_agg(r, '|' ORDER BY r)) FROM (
    SELECT 'd' || row_to_json(x)::text FROM evidence.document x UNION ALL
    SELECT 'r' || row_to_json(x)::text FROM evidence.document_revision x UNION ALL
    SELECT 'p' || row_to_json(x)::text FROM evidence.package x UNION ALL
    SELECT 's' || row_to_json(x)::text FROM evidence.segment x UNION ALL
    SELECT 'c' || row_to_json(x)::text FROM evidence.receipt x
  ) AS t (r)
$$;
CREATE TEMP TABLE print_before AS SELECT pg_temp.evidence_print() AS v;

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}'),
  ('anchor_b', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000002","quote":"odlomak","prefix":"","suffix":"","startHint":0,"endHint":7}');

-- Catalogue: ownership, RLS and who may do what.
SELECT has_schema('collaboration');
SELECT is_empty(
  $$ SELECT relname FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind IN ('r', 'p')
      AND (relowner <> 'ductus_identity'::regrole OR NOT relrowsecurity OR NOT relforcerowsecurity) $$,
  'the identity role owns every collaboration table and RLS is forced on each');
SELECT is_empty(
  $$ SELECT c.relname || ' ' || a.grantee::regrole::text FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.relnamespace = 'collaboration'::regnamespace AND a.grantee <> c.relowner $$,
  'no role but the owner has any privilege on a collaboration table or sequence');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['comment', 'comment_thread']) AS t
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r
  WHERE has_table_privilege(r, 'collaboration.' || t, p)
), 'no runtime role reads or writes a collaboration table directly');
SELECT bag_eq(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace AND has_function_privilege('ductus_app', p.oid, 'EXECUTE') $$,
  $$ VALUES ('collaboration.create_comment(text,text,jsonb)'), ('collaboration.reply_comment(uuid,text)'),
            ('collaboration.resolve_thread(uuid)'), ('collaboration.reopen_thread(uuid)'),
            ('collaboration.list_comments(text)'), ('collaboration.delete_comment(uuid)'),
            ('collaboration.create_general_comment(text,text)'),
            ('collaboration.list_consultation_records(text)'),
            ('collaboration.create_consultation_record(text,date,bigint,text,text)'),
            -- F4 wave 2 #2 (163): the consultation record with the time it was held.
            ('collaboration.create_consultation_record_v2(text,date,bigint,text,text,timestamp with time zone)'),
            ('collaboration.add_consultation_addition(text,uuid,text)'),
            -- ARH-S9b (460): the consultation record, addition and task with the request key.
            ('collaboration.create_consultation_record_with_key(text,uuid,date,bigint,text,text,timestamp with time zone)'),
            ('collaboration.add_consultation_addition_with_key(text,uuid,uuid,text)'),
            ('collaboration.add_consultation_task_with_key(text,uuid,uuid,text,text,date)'),
            -- ARH-S9b (461): comments, replies, suggestions and revision requests with the request key.
            ('collaboration.take_work_request_key(text,text,uuid,jsonb)'),
            ('collaboration.record_work_request_key(text,text,uuid,uuid)'),
            ('collaboration.reply_comment_with_key(uuid,uuid,text)'),
            ('collaboration.create_revision_request_with_key(text,uuid,jsonb,text,bigint,timestamp with time zone)'),
            -- ARH-S9b (462): voice comments and revision plans with the request key.
            ('collaboration.create_voice_comment_with_key(text,uuid,jsonb,bytea,text,integer)'),
            ('collaboration.create_revision_plan_with_key(text,uuid,bigint,jsonb)'),
            ('collaboration.create_marked_revision_plan_with_key(text,uuid,bigint,jsonb)'),
            ('collaboration.publish_live_state(text,uuid,text)'),
            ('collaboration.read_live_state(text,text)'),
            ('collaboration.read_teacher_live_state(text,text)'),
            ('collaboration.work_revision_share_recipients(text)'),
            ('collaboration.work_revision_shares(text)'),
            ('collaboration.share_work_revision(text,bigint,uuid,uuid)'),
            ('collaboration.revoke_work_revision_share(text,uuid)'),
            ('collaboration.create_shared_suggestion(text,bigint,jsonb,text,text)'),
            ('collaboration.create_shared_suggestion_comment(text,text,jsonb,bigint,text,text,text)'),
            ('collaboration.create_revision_request(text,jsonb,text,bigint)'),
            ('collaboration.list_revision_requests(text)'),
            -- SRV-8D (304): the due date of a revision request.
            ('collaboration.create_revision_request(text,jsonb,text,bigint,timestamp with time zone)'),
            ('collaboration.list_revision_requests_due(text)'),
            ('collaboration.respond_revision_request(uuid,bigint,text,text,bigint)'),
            ('collaboration.accept_revision_request(uuid,bigint,bigint,text,jsonb)'),
            ('collaboration.reopen_revision_request(uuid,bigint,text,bigint)'),
            ('collaboration.withdraw_revision_request(uuid,bigint)'),
            ('collaboration.rereview_revision_request(uuid,bigint)'),
            ('collaboration.create_teacher_note(text,text,jsonb)'),
            ('collaboration.list_teacher_notes(text)'),
            ('collaboration.delete_teacher_note(uuid)'),
            -- SRV-BILJESKE-RAD (365): a note on a paragraph or a comment.
            ('collaboration.create_teacher_note_v2(text,text,jsonb,uuid,uuid)'),
            ('collaboration.list_teacher_notes_v2(text)'),
            -- R-3 (576): a note on a step of the replay.
            ('collaboration.create_teacher_step_note(text,text,text)'),
            ('collaboration.list_teacher_notes_v3(text)'),
            ('collaboration.create_defence_question(text,text,jsonb)'),
            ('collaboration.list_defence_questions(text)'),
            ('collaboration.create_comment_template(text,text)'),
            ('collaboration.list_comment_templates()'),
            ('collaboration.delete_comment_template(uuid)'),
            ('collaboration.create_comment_template(text,text,text)'),
            ('collaboration.update_comment_template(uuid,text,text,text)'),
            -- NTE-BAN-1-SRV: a category on an entry of the bank.
            ('collaboration.create_comment_template(text,text,text,text)'),
            ('collaboration.create_comment_template(text,text,text,text,uuid)'),
            ('collaboration.list_comment_bank()'),
            ('collaboration.list_comment_bank_usage()'),
            ('collaboration.update_comment_template(uuid,text,text,text,text)'),
            ('collaboration.update_comment_template(uuid,text,text,text,text,uuid)'),
            ('collaboration.create_work_message(text,text)'),
            ('collaboration.create_work_message_with_key(text,uuid,text)'),
            ('collaboration.create_defence_question_with_key(text,uuid,text,jsonb)'),
            ('collaboration.create_work_agreement_with_key(text,uuid,text,jsonb,jsonb)'),
            ('collaboration.publish_group_guide_with_key(uuid,uuid,text,text,text,jsonb)'),
            ('collaboration.list_work_messages(text)'),
            ('collaboration.create_voice_comment(text,jsonb,bytea,text,integer)'), ('collaboration.list_voice_comments(text)'),
            ('collaboration.voice_comment_audio(text,uuid)'), ('collaboration.delete_voice_comment(uuid)'),
            ('collaboration.list_working_criteria(text)'),
            ('collaboration.save_working_criterion(text,text,smallint,text)'),
            ('collaboration.student_working_criteria(text)'),
            ('collaboration.list_reading_progress(text)'),
            ('collaboration.save_reading_progress(text,uuid[])'),
            ('collaboration.list_version_reading_progress(text,bigint)'),
            ('collaboration.save_version_reading_progress(text,bigint,uuid[])'),
            ('collaboration.list_imports(text)'),
            ('collaboration.prepare_milestone_version(text,uuid,uuid,text,integer,text,text)'),
            ('collaboration.confirm_milestone_version(text,uuid,uuid,text)'),
            ('collaboration.share_milestone_version(text,uuid,uuid)'),
            ('collaboration.list_milestone_versions(text)'),
            ('collaboration.read_milestone_version_pair(text,uuid,uuid)'),
            ('collaboration.milestone_file_facts_enabled(text)'),
            ('collaboration.record_milestone_version_file_facts(text,uuid,text,text,integer,integer,text,text,integer,integer)'),
            ('collaboration.read_milestone_version_file_facts(text,uuid)'),
            ('collaboration.prepare_cloud_milestone_version(text,uuid,uuid,text,integer,text,text,text,timestamp with time zone)'),
            ('collaboration.read_milestone_version_cloud_source(text,uuid)'),
            ('collaboration.list_work_rubric(text)'),
            ('collaboration.save_work_rubric_mark(text,text,smallint,text)'),
            ('collaboration.publish_exercise_rubric(text,integer,jsonb,text)'),
            ('collaboration.read_exercise_rubric(text)'),
            ('collaboration.read_exercise_rubric_definition(text)'),
            ('collaboration.publish_assessment(text,integer,jsonb,text)'),
            ('collaboration.publish_assessment_drafts(uuid,integer,jsonb)'),
            ('collaboration.read_assessment_publication(text)'),
            ('collaboration.post_assessment_objection(text,uuid,text,text,uuid)'),
            ('collaboration.student_assessment_objections(text)'),
            ('collaboration.assessment_objection_window(text)'),
            ('collaboration.teacher_assessment_objections(uuid)'),
            ('collaboration.answer_assessment_objection(uuid,uuid,text,text,uuid)'),
            ('collaboration.put_work_grade(text,text,text,boolean)'),
            ('collaboration.put_work_grade(text,text,text,boolean,numeric,numeric)'),
            ('collaboration.put_work_grade_for_submission(text,uuid,text,text,boolean,boolean,numeric,numeric)'),
            ('collaboration.save_work_rubric_mark_for_submission(text,uuid,text,smallint,text)'),
            ('collaboration.put_work_grade_with_key(text,uuid,uuid,text,text,boolean,boolean,numeric,numeric)'),
            ('collaboration.put_work_grade_for_rubric(text,integer,boolean,uuid,uuid,text,text,boolean,boolean,numeric,numeric)'),
            ('collaboration.save_work_rubric_mark_with_key(text,uuid,uuid,text,smallint,text)'),
            ('collaboration.prepare_import_once(text,uuid,text,text,text)'),
            ('collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[])'),
            ('collaboration.confirmed_import_nodes(text,uuid,text,bigint)'),
            ('collaboration.prepare_milestone_version_once(text,uuid,uuid,text,integer,text,text)'),
            ('collaboration.prepare_cloud_milestone_version_once(text,uuid,uuid,text,integer,text,text,text,timestamp with time zone,uuid)'),
            ('collaboration.keep_cloud_milestone_import_key(text,uuid,uuid,text)'),
            ('collaboration.read_cloud_milestone_import(text,uuid,uuid,text,uuid[])'),
            ('collaboration.publish_assessment_for_submission(text,uuid,integer,jsonb,text)'),
            ('collaboration.publish_assessment_expecting(text,boolean,uuid,boolean,uuid,integer,jsonb,text)'),
            ('collaboration.publish_assessment_with_key(text,uuid,boolean,uuid,boolean,uuid,integer,jsonb,text)'),
            ('collaboration.publish_assessment_explained(text,uuid,boolean,uuid,boolean,uuid,integer,jsonb,text,jsonb,boolean)'),
            ('collaboration.publish_assessment_drafts_for_submissions(uuid,integer,jsonb,uuid[])'),
            ('collaboration.publish_assessment_drafts_with_key(uuid,uuid,integer,jsonb,uuid[])'),
            ('collaboration.hold_shown_submission(text,uuid)'),
            ('collaboration.publish_work_conclusion_for_submission(text,uuid)'),
            ('collaboration.publish_work_conclusion_for_submission_with_key(text,uuid,uuid)'),
            ('collaboration.publish_work_conclusion_package_for_submission(text,uuid,bigint)'),
            ('collaboration.read_work_grade_history(text)'),
            ('collaboration.read_work_grade(text)'),
            ('collaboration.list_consultation_confirmations(text)'),
            ('collaboration.answer_consultation_record(text,uuid,text,text)'),
            ('collaboration.create_comment_draft(text,text,jsonb)'),
            ('collaboration.create_comment_draft_v2(text,text,jsonb,text)'),
            ('collaboration.reply_comment_draft(text,uuid,text)'),
            ('collaboration.list_comment_drafts(text)'),
            ('collaboration.discard_comment_draft(uuid)'),
            ('collaboration.publish_comments(text)'),
            ('collaboration.mark_work_reviewed(text)'),
            ('collaboration.mark_work_reviewed_v2(text,bigint)'),
            ('collaboration.get_work_review(text)'),
            ('collaboration.get_work_review_v2(text)'),
            ('collaboration.set_direct_edit(text,text)'),
            ('collaboration.read_direct_edit(text)'),
            ('collaboration.list_direct_edit_record(text)'),
            ('collaboration.publish_teacher_direct_edit(text,text,text)'),
            ('collaboration.import_gate(text)'),
            ('collaboration.confirm_studio_import(text,jsonb)'),
            ('collaboration.read_studio_import(text,text)'),
            ('collaboration.studio_receipt_matches(text,uuid,text,text[],timestamp with time zone,text[])'),
            ('collaboration.prepare_import(text,uuid,text,text,text)'),
            ('collaboration.confirm_import(text,uuid,text)'),
            ('collaboration.create_revision_comment(text,text,jsonb,bigint)'),
            ('collaboration.list_consultation_tasks(text)'),
            ('collaboration.add_consultation_task(text,uuid,text)'),
            ('collaboration.mark_consultation_task(text,uuid,boolean)'),
            ('collaboration.get_work_self_note(text)'),
            ('collaboration.set_work_sealed_self_note(text,uuid,bytea,bytea)'),
            ('collaboration.set_work_reading_place(text,jsonb)'),
            ('collaboration.clear_work_self_note(text,text)'),
            ('collaboration.mark_work_items_seen(text,text[],uuid[])'),
            ('collaboration.list_work_items_seen_by_student(text)'),
            ('collaboration.mentor_student_overview()'),
            ('collaboration.get_self_note_key()'),
            ('collaboration.put_self_note_key(uuid,integer,integer,bytea,bytea,bytea,bytea,bytea,bytea)'),
            ('collaboration.delete_self_note_key()'),
            ('collaboration.delete_self_note_key_checked(uuid,integer)'),
            ('collaboration.list_work_sealed_hole_notes(text)'),
            ('collaboration.put_work_sealed_hole_note(text,uuid,uuid,bytea,bytea)'),
            ('collaboration.delete_work_sealed_hole_note(text,uuid)'),
            ('collaboration.send_revision(text,text)'),
            ('collaboration.create_suggestion(text,jsonb,text,text)'),
            ('collaboration.list_suggestions(text)'),
            ('collaboration.decide_suggestion(uuid,text)'),
            ('collaboration.list_suggestions_v2(text)'),
            ('collaboration.reject_suggestion(uuid,text)'),
            ('collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)'),
            ('collaboration.bind_suggestion_application(text,bigint)'),
            ('collaboration.suggestion_origin_ranges(text,bigint)'),
            ('collaboration.get_work_plan(text)'),
            ('collaboration.put_work_plan_v(text,text,jsonb,jsonb,bigint)'),
            ('collaboration.get_work_plan_state(text)'),
            ('collaboration.put_work_plan_dues_v(text,text,jsonb,jsonb,jsonb,bigint)'),
            ('collaboration.own_thread_to_resolve(uuid)'),
            ('collaboration.resolve_own_thread(uuid,boolean)'),
            ('collaboration.confirm_comment_thread(uuid)'),
            ('collaboration.send_back_comment_thread(uuid,text)'),
            ('collaboration.add_comment_thread_place(text,uuid,jsonb)'),
            ('collaboration.create_suggestion_comment(text,text,jsonb,bigint,text,text)'),
            ('collaboration.create_typed_comment(text,text,jsonb,bigint,text,text,text)'),
            ('collaboration.guard_shown_comment(text,bigint,boolean,text)'),
            ('collaboration.list_comments_v2(text)'),
            ('collaboration.list_comments_v3(text)'),
            ('collaboration.list_comments_v4(text)'),
            ('collaboration.list_comment_drafts_v2(text)'),
            ('collaboration.set_comment_thread_criterion(text,uuid,integer,text)'),
            ('collaboration.create_placed_comment(text,text,jsonb,bigint,text)'),
            ('collaboration.record_comment_template_use(uuid)'),
            ('collaboration.list_comment_template_usage()'),
            ('collaboration.list_revision_plans(text)'),
            ('collaboration.list_revision_plans_v2(text)'),
            ('collaboration.create_revision_plan(text,bigint,jsonb)'),
            ('collaboration.add_revision_plan_step(text,uuid,uuid,text,text,text)'),
            ('collaboration.add_revision_plan_step_with_key(text,uuid,uuid,uuid,text,text,text)'),
            ('collaboration.add_consultation_task_v2(text,uuid,text,text,date)'),
            ('collaboration.list_consultation_task_details(text)'),
            ('collaboration.confirm_consultation_record(text,uuid)'),
            ('collaboration.list_consultation_teacher_confirmations(text)'),
            ('collaboration.consultation_minutes(text,uuid)'),
            ('collaboration.list_private_notes(text)'),
            ('collaboration.save_private_note(text,uuid,text)'),
            ('collaboration.get_studio_exchange(text,text)'),
            ('collaboration.write_studio_exchange(text,text,text)'),
            ('collaboration.write_studio_exchange_with_key(text,text,text,uuid)'),
            ('collaboration.list_studio_assessments(text)'),
            ('collaboration.write_studio_assessment(text,text)'),
            ('collaboration.write_studio_assessment_with_key(text,text,uuid)'),
            ('collaboration.get_teacher_studio(text)'),
            ('collaboration.save_teacher_studio(text,bigint,text)'),
            ('collaboration.get_student_studio(text)'),
            ('collaboration.save_student_studio(text,bigint,text)'),
            ('collaboration.list_version_notes(text,bigint,integer)'),
            ('collaboration.set_version_note(text,bigint,text)'),
            ('collaboration.get_editing_place(text)'),
            ('collaboration.set_editing_place(text,text,integer)'),
            ('collaboration.list_change_criteria(text,bigint,bigint)'),
            ('collaboration.save_change_criterion(text,bigint,bigint,text,text)'),
            ('collaboration.read_work_defence(text)'),
            ('collaboration.act_in_work_defence(text,integer,integer,text,text,jsonb,text)'),
            ('collaboration.read_work_prep(text)'),
            ('collaboration.act_in_work_prep(text,integer,integer,text,jsonb,text)'),
            ('collaboration.read_two_mentors(text)'),
            ('collaboration.act_in_two_mentors(text,integer,integer,text,text,jsonb)'),
            ('collaboration.list_reading_notes(text)'),
            ('collaboration.add_reading_note(text,text,text,text,jsonb)'),
            ('collaboration.set_reading_note_visibility(text,uuid,text)'),
            ('collaboration.withdraw_reading_note(text,uuid)'),
            ('collaboration.list_work_agreements(text)'),
            ('collaboration.create_work_agreement(text,text,jsonb,jsonb)'),
            ('collaboration.update_work_agreement(text,uuid,integer,text,jsonb)'),
            ('collaboration.complete_work_agreement(text,uuid,integer)'),
            ('collaboration.list_group_guides_teacher(uuid)'),
            ('collaboration.publish_group_guide(uuid,text,text,text,jsonb)'),
            ('collaboration.withdraw_group_guide(uuid,uuid)'),
            ('collaboration.list_group_guides_student(uuid)'),
            ('collaboration.mark_group_guide_step(uuid,uuid,integer,boolean)'),
            ('collaboration.list_text_notes(text,bigint)'),
            ('collaboration.create_text_note(text,bigint,text,text,jsonb,text)'),
            ('collaboration.update_text_note(text,uuid,integer,text,text,text)'),
            ('collaboration.delete_text_note(text,uuid)'),
            ('collaboration.list_student_text_notes(text,bigint)'),
            ('collaboration.teacher_work_conclusion(text)'),
            ('collaboration.save_work_conclusion_draft(text,text)'),
            ('collaboration.publish_work_conclusion(text)'),
            ('collaboration.student_work_conclusion(text)'),
            ('collaboration.teacher_work_conclusion_package(text)'),
            ('collaboration.save_work_conclusion_draft_rev(text,text,bigint)'),
            ('collaboration.publish_work_conclusion_package(text,bigint)'),
            ('collaboration.student_work_conclusion_package(text)'),
            ('collaboration.create_marked_revision_plan(text,bigint,jsonb)'),
            ('collaboration.list_revision_plan_marks(text)'),
            ('collaboration.list_revision_plan_reviews(text)'),
            ('collaboration.request_revision_plan_review(text,uuid,text)'),
            ('collaboration.list_work_rubric_aid(text)'),
            ('collaboration.save_work_rubric_aid(text,text,text,jsonb)'),
            ('collaboration.anonymous_grading_state(uuid)'),
            ('collaboration.anonymous_grading_works_started(uuid)'),
            ('collaboration.set_anonymous_grading(uuid,boolean)'),
            ('collaboration.reveal_anonymous_grading(uuid)'),
            ('collaboration.anonymous_grading_hides(uuid)'),
            ('collaboration.anonymous_grading_shown_ids(uuid,uuid[])'),
            ('collaboration.anonymous_grading_student(uuid,uuid)'),
            ('collaboration.anonymous_work_shown_ids(uuid,text[])'),
            ('collaboration.anonymous_work_of_label(uuid)'),
            ('collaboration.resolve_work_ref(text)'),
            ('collaboration.resolve_student_ref(uuid,uuid)'),
            ('collaboration.shown_work_refs(text[])'),
            ('collaboration.shown_student_refs(uuid,uuid[])'),
            ('collaboration.work_refs_hide(uuid)'),
            ('collaboration.shown_submission_refs(uuid,uuid[])'),
            ('collaboration.resolve_submission_ref(text,uuid)') $$,
  'the web role executes exactly the six comment RPCs, the three consultation RPCs of 163 and its two answer RPCs (delete_comment from DAN-215), the two live RPCs of 051, the seven revision-request RPCs of 110, 112 and 119 and the six note and template RPCs of 158, the two message RPCs of 164 and the two working-criterion RPCs of 165 and the student criteria read of 168 and the eight RPCs of 201 (draft comments, publishing and review marks, the mark with its instant of 20261223360000) and the three import RPCs of 202 and the comment on a revision of 231 and the three consultation task RPCs of 232 and the seven note-to-self, seen and overview RPCs of 237 (the note sealed by 242) and the three note-key RPCs of 242 and the checked key delete of 243 and the revision send of 259 and the three suggestion RPCs of 260 and the three application RPCs of 346 and the two work plan RPCs of 261 (its old unconditional write is closed by 20261223260000) and the two plan-with-deadlines RPCs of 262 and the draft with a kind of 261 and the confirm and send-back of 312 and the further place of 313 and the comment with a suggestion and its list of 321 and the seven teacher editor RPCs of 356 and the two reading-progress RPCs of 356 and the two version reading-progress RPCs of 384 and the two private-note RPCs of 357 and the two defence question RPCs of 357 and the four closing-review RPCs of 356 and the four closing-review package RPCs of 363 and the five text-note RPCs of 361 and the two anchored note RPCs of 367 and the four marked-plan RPCs of 364 and the three teacher confirmation RPCs of 385 and the two rubric-aid RPCs of 384 and the four anonymous grading RPCs of 420 and its two label RPCs of 428 and the two work label RPCs of 431, the four reference RPCs of 433 and the list form RPC of 434 and the two submission reference RPCs of 444 and the grade for a rubric version of 505 and the two student resolution RPCs of 572');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_comment(text,text,jsonb)'::regprocedure,
        'collaboration.reply_comment(uuid,text)'::regprocedure, 'collaboration.resolve_thread(uuid)'::regprocedure,
        'collaboration.reopen_thread(uuid)'::regprocedure, 'collaboration.list_comments(text)'::regprocedure,
        'collaboration.delete_comment(uuid)'::regprocedure)
      AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole) $$,
  'the six RPCs are SECURITY DEFINER functions of the identity role');
SELECT is((SELECT proowner::regrole::text FROM pg_proc WHERE oid = 'collaboration.document_scope(text)'::regprocedure),
  'ductus_evidence', 'the evidence role owns the one bridge to the evidence schema');
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity']) AS r
      WHERE has_function_privilege(r, 'collaboration.document_scope(text)', 'EXECUTE') $$,
  $$ VALUES ('ductus_identity') $$,
  'only the identity role executes document_scope');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'evidence', 'USAGE'), 'the identity role still has no evidence-schema access');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'collaboration', 'USAGE')
  AND NOT has_schema_privilege('ductus_evidence', 'collaboration', 'CREATE'),
  'the evidence role keeps no right on the collaboration schema after the migration');
SELECT is(pg_get_function_arguments('collaboration.create_comment(text,text,jsonb)'::regprocedure),
  'p_document_id text, p_body text, p_anchor jsonb', 'no RPC takes an author: it comes from the session (attack 3)');
SELECT is(pg_get_function_result('collaboration.list_comments(text)'::regprocedure),
  'TABLE(thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean, body text, anchor jsonb, state text, created_window timestamp with time zone, deleted_window timestamp with time zone, revision bigint, kind text, confirmed boolean, also jsonb)',
  'list_comments returns no person id, exact time or document content (attack 8); the thread''s revision is a number (231); confirmed is a flag, not who or when (312); also holds anchors only (313)');

-- Creating a thread: the teacher of the assignment's course and, since
-- DAN-215 (D-201 t. 3(c)), the student who owns the work; nobody else.
INSERT INTO ref SELECT 't1', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', 'Ovdje nedostaje izvor.', {anchor}) $$);
SELECT matches((SELECT val FROM ref WHERE name = 't1'), '^[0-9a-f-]{36}$', 'the teacher of K1 opens a thread on a document of Z1');
SELECT is(pg_temp.ask(a.name, $$ SELECT collaboration.create_comment('doc-a', 'Tekst.', {anchor}) $$), 'ZD403: forbidden',
  a.name || ' cannot open a thread on Ana''s document (attack 1)')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('petra'), ('boris'), ('nina')) AS a (name);
INSERT INTO ref SELECT 'ts', pg_temp.ask('ana', $$ SELECT collaboration.create_comment('doc-a', 'Je li ovaj izvor dovoljan?', {anchor_b}) $$);
SELECT matches((SELECT val FROM ref WHERE name = 'ts'), '^[0-9a-f-]{36}$', 'Ana opens a thread on her own document (DAN-215)');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-b', 'Tekst.', {anchor}) $$), 'ZD403: forbidden',
  'a teacher cannot open a thread on a document of another institution');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-nema', 'Tekst.', {anchor}) $$), 'ZD403: forbidden',
  'a missing document reads as a forbidden one (attack 12)');
SELECT matches(pg_temp.ask(t.name, $$ SELECT collaboration.create_comment('doc-a', 'Tekst.', {anchor}) $$), '^ZD401',
  'a request with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
INSERT INTO ref SELECT 'tb', pg_temp.ask('petra', $$ SELECT collaboration.create_comment('doc-b', 'Komentar u drugoj ustanovi.', {anchor_b}) $$);
SELECT matches((SELECT val FROM ref WHERE name = 'tb'), '^[0-9a-f-]{36}$', 'the teacher of K3 opens a thread on Tomo''s document');

-- Who wrote it comes from the session, never from the request (attack 3).
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, created_by, state FROM collaboration.comment_thread
      WHERE id = pg_temp.id('t1') $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'open'::text),
  'the thread takes institution, assignment and owner from the document and the author from the session');
SELECT row_eq(
  $$ SELECT position, author_id, author_role, institution_id FROM collaboration.comment WHERE thread_id = pg_temp.id('t1') $$,
  ROW(1, pg_temp.id('vesna'), 'teacher'::text, pg_temp.id('fak_a')), 'the opening comment is the teacher''s, at position 1');

-- Reading: the owner and the teacher see the same shape, nobody else anything.
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_comments('doc-a') $$), '2',
  a.name || ' reads both threads on Ana''s document')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_comments('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads nothing on Ana''s document (attack 1)')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_comments('doc-a') $$), '^ZD401',
  'reading without a session is not signed in');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_comments('doc-nema') $$), 'ZD403: forbidden',
  'reading a missing document gives the same answer as a forbidden one (attack 12)');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_comments('doc-b') $$), 'ZD403: forbidden',
  'the teacher of K1 cannot read the thread of another institution');
SELECT is(pg_temp.ask('ana', $$ SELECT format('%s|%s|%s|%s', comment_position, author_role, is_own, anchor IS NOT NULL)
    FROM collaboration.list_comments('doc-a') WHERE thread_id = {t1} $$), '1|teacher|f|t', 'the student sees the teacher''s comment as not her own');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s', is_own, anchor = {anchor}) FROM collaboration.list_comments('doc-a')
    WHERE thread_id = {t1} $$),
  't|t', 'the anchor comes back exactly as the teacher stored it');
SELECT is(pg_temp.ask('vesna', $$ SELECT extract(epoch FROM created_window)::bigint % 300 FROM collaboration.list_comments('doc-a') $$),
  '0', 'time is given only to the five-minute window');

-- Replies and the state of a thread (attack 5).
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reply_comment({t1}, 'Dopuna nastavnika.') IS NOT NULL $$), 'true',
  'the teacher replies to an open thread');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t1')), 'open', 'a teacher reply keeps a thread open');
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.reply_comment({t1}, E'Dodala sam izvor.\nHvala.') IS NOT NULL $$), 'true',
  'the student replies on her own document');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t1')), 'answered', 'a student reply makes it answered');
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.reply_comment({t1}, 'Još jedno pitanje.') IS NOT NULL $$), 'true',
  'the student replies again');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t1')), 'answered', 'a second student reply keeps it answered');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reply_comment({t1}, 'Odgovor nastavnika.') IS NOT NULL $$), 'true',
  'the teacher answers the student');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t1')), 'open', 'a teacher reply makes an answered thread open');
SELECT results_eq(
  $$ SELECT position, author_role, author_id FROM collaboration.comment WHERE thread_id = pg_temp.id('t1') ORDER BY position $$,
  $$ VALUES (1, 'teacher'::text, pg_temp.id('vesna')), (2, 'teacher', pg_temp.id('vesna')), (3, 'student', pg_temp.id('ana')),
            (4, 'student', pg_temp.id('ana')), (5, 'teacher', pg_temp.id('vesna')) $$,
  'replies are numbered in order and carry the author of the session');
SELECT is(pg_temp.ask(a.name, $$ SELECT collaboration.reply_comment({t1}, 'Upad.') $$), 'ZD403: forbidden',
  a.name || ' cannot reply in a thread on Ana''s document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reply_comment({tb}, 'Upad.') $$), 'ZD403: forbidden',
  'a thread id of another institution reads as missing');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reply_comment({nobody}, 'Tekst.') $$), 'ZD403: forbidden',
  'a missing thread reads as a forbidden one (attack 12)');
SELECT is(pg_temp.ask(a.name, format($$ SELECT collaboration.%s({t1}) $$, a.fn)), 'ZD403: forbidden',
  a.name || ' cannot ' || a.fn)
FROM (VALUES ('ana', 'resolve_thread'), ('ana', 'reopen_thread'), ('dora', 'resolve_thread'), ('marko', 'resolve_thread'),
             ('petra', 'resolve_thread')) AS a (name, fn);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reopen_thread({t1}) $$), 'ZD409: conflict', 'an open thread cannot be reopened');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'done' FROM collaboration.resolve_thread({t1}) $$), 'done', 'the teacher resolves an open thread');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t1')), 'resolved', 'the thread is resolved');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.resolve_thread({t1}) $$), 'ZD409: conflict', 'a resolved thread cannot be resolved again');
SELECT is(pg_temp.ask(a.name, $$ SELECT collaboration.reply_comment({t1}, 'Kasni odgovor.') $$), 'ZD409: conflict',
  a.name || ' cannot reply in a resolved thread')
FROM (VALUES ('vesna'), ('ana')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT 'done' FROM collaboration.reopen_thread({t1}) $$), 'done', 'the teacher reopens a resolved thread');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t1')), 'open', 'a reopened thread is open');
INSERT INTO ref SELECT 't2', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', 'Druga primjedba.', {anchor}) $$);
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.reply_comment({t2}, 'Ispravljeno.') IS NOT NULL $$), 'true', 'the student answers the second thread');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reopen_thread({t2}) $$), 'ZD409: conflict', 'an answered thread cannot be reopened');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'done' FROM collaboration.resolve_thread({t2}) $$), 'done', 'the teacher resolves an answered thread');
SELECT is((SELECT state FROM collaboration.comment_thread WHERE id = pg_temp.id('t2')), 'resolved', 'the answered thread is resolved');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(DISTINCT state, ',' ORDER BY state) FROM collaboration.list_comments('doc-a') $$),
  'answered,open,resolved', 'the student sees the state of every thread, her own one waiting on the teacher');

-- Input limits (attack 9). Authorisation comes first, so a stranger learns
-- nothing from a malformed request; the error never echoes the input.
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.create_comment('doc-a', %L, {anchor}) $$, b.body)), 'ZD422: invalid input',
  'a comment body that is ' || b.what || ' is refused')
FROM (VALUES ('', 'empty'), ('   ', 'only blanks'), (E' \n\t ', 'only blanks and line breaks'), (repeat('a', 2001), 'over 2000 characters'),
             (repeat('a', 1048576), 'one megabyte'), (E'a\u0001b', 'a control character'), (E'a\u202Eb', 'a right-to-left override'),
             (E'a\u2066b', 'a bidirectional isolate'), (E'e\u0301', 'not NFC')
) AS b (body, what);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', NULL, {anchor}) $$), 'ZD422: invalid input', 'a missing body is refused');
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.create_comment('doc-a', 'Tekst.', %L::jsonb) $$, a.anchor)), 'ZD422: invalid input',
  'an anchor with ' || a.what || ' is refused')
FROM (VALUES
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1,"html":"<b>"}', 'an unknown field'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0}', 'a missing field'),
  ('{"nodeId":"odlomak-1","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}', 'a node id that is no UUID'),
  ('{"nodeId":"00000000-0000-0000-0000-000000000000","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}', 'the nil UUID'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"","prefix":"","suffix":"","startHint":0,"endHint":1}', 'an empty quote'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":1,"endHint":1}', 'an empty range'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":-1,"endHint":1}', 'a negative start'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0.5,"endHint":1}', 'a fractional start'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":"0","endHint":1}', 'a start given as text'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1000001}', 'an end past the limit'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x\u202e","prefix":"","suffix":"","startHint":0,"endHint":1}', 'a right-to-left override'),
  ('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"\u0007","suffix":"","startHint":0,"endHint":1}', 'a control character'),
  ('["0f0e0d0c-0b0a-4000-8000-000000000001"]', 'the wrong shape'),
  ('null', 'a JSON null')
) AS a (anchor, what);
SELECT is(pg_temp.ask('vesna', format($$ SELECT collaboration.create_comment('doc-a', 'Tekst.', %L::jsonb) $$,
    jsonb_build_object('nodeId', '0f0e0d0c-0b0a-4000-8000-000000000001', 'quote', repeat('q', l.quote), 'prefix', repeat('p', l.ctx),
      'suffix', '', 'startHint', 0, 'endHint', 1))), 'ZD422: invalid input', 'an anchor with ' || l.what || ' is refused')
FROM (VALUES (501, 0, 'a quote over 500 characters'), (1, 65, 'a prefix over 64 characters')) AS l (quote, ctx, what);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', 'Tekst.', NULL) $$), 'ZD422: invalid input', 'a missing anchor is refused');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reply_comment({t1}, '') $$), 'ZD422: invalid input', 'an empty reply is refused');
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.create_comment('doc-a', '', '[]') $$), 'ZD403: forbidden',
  'a stranger with malformed input still gets only the forbidden answer');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT collaboration.create_comment('doc-a', %L, {anchor}) $$,
    repeat('ž', 1999) || E'\n')), '^[0-9a-f-]{36}$', 'a body of 2000 characters with a line break is accepted');
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', 'Rizik: sumnjivo citiranje.',
    '{"nodeId":"0F0E0D0C-0B0A-1000-A000-000000000001","quote":"a\tb","prefix":"","suffix":"","startHint":0,"endHint":3}') $$),
  '^[0-9a-f-]{36}$', 'a teacher''s own words are not filtered and an upper-case version-1 node id with a tab is a valid anchor');
-- The table constraints hold even for the owner role, not only in the RPCs.
SELECT matches(pg_temp.ask_as('ductus_identity', 'vesna', format(
    $$ INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body)
       VALUES (%L, {fak_a}, 99, {vesna}, 'teacher', E'a\u202Eb') $$, pg_temp.id('t1'))),
  '^23514', 'the table refuses a forbidden character even from its owner');
SELECT matches(pg_temp.ask_as('ductus_identity', 'vesna',
    $$ UPDATE collaboration.comment_thread SET anchor = '{}' WHERE id = {t1} $$),
  '^23514', 'the table refuses a malformed anchor even from its owner');

-- The web role has no way to the tables (attack 4), even with a mistaken
-- grant: forced RLS without a policy for it shows and changes nothing.
SELECT matches(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.comment $$), '^42501', 'the web role cannot read comments directly');
SELECT matches(pg_temp.ask('vesna', format(
    $$ INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body)
       VALUES (%L, {fak_a}, 50, {ana}, 'student', 'Lažni odgovor.') $$, pg_temp.id('t1'))),
  '^42501', 'the web role cannot write a comment under another name');
SELECT matches(pg_temp.ask('vesna', $$ UPDATE collaboration.comment_thread SET state = 'resolved' $$), '^42501',
  'the web role cannot change a thread directly');
SELECT matches(pg_temp.ask('vesna', $$ DELETE FROM collaboration.comment $$), '^42501', 'the web role cannot delete comments');
GRANT SELECT, INSERT, UPDATE, DELETE ON collaboration.comment, collaboration.comment_thread TO ductus_app;
SELECT is(pg_temp.ask('vesna', $$ SELECT (SELECT count(*) FROM collaboration.comment) + (SELECT count(*) FROM collaboration.comment_thread) $$),
  '0', 'a mistaken SELECT grant still shows the web role no comment');
SELECT matches(pg_temp.ask('vesna', format(
    $$ INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body)
       VALUES (%L, {fak_a}, 50, {ana}, 'student', 'Lažni odgovor.') $$, pg_temp.id('t1'))),
  '^42501: new row violates row-level security policy', 'a mistaken INSERT grant still lets no web write through');
SELECT is(pg_temp.ask('vesna', $$ WITH u AS (UPDATE collaboration.comment_thread SET state = 'resolved' RETURNING 1) SELECT count(*) FROM u $$),
  '0', 'a mistaken UPDATE grant still changes no thread');
SELECT is(pg_temp.ask('vesna', $$ WITH d AS (DELETE FROM collaboration.comment RETURNING 1) SELECT count(*) FROM d $$),
  '0', 'a mistaken DELETE grant still removes no comment');
REVOKE SELECT, INSERT, UPDATE, DELETE ON collaboration.comment, collaboration.comment_thread FROM ductus_app;
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.document_scope('doc-a') $$), '^42501',
  'the web role cannot ask document_scope who owns a document');

-- The evidence is untouched (attack 6), and a changed document keeps its
-- comments: the client decides whether the anchor still holds (attack 7).
SELECT is(pg_temp.evidence_print(), (SELECT v FROM print_before), 'comments change no document, revision, package, segment or receipt');
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), repeat('9', 64));
UPDATE evidence.document SET current_revision = 1, current_content_hash = repeat('9', 64) WHERE id = 'doc-a';
RESET ROLE;
SELECT is(pg_temp.ask('ana', $$ SELECT count(DISTINCT thread_id) FROM collaboration.list_comments('doc-a') $$), '5',
  'after the document changes every thread is still listed');

-- A teacher who leaves the course loses reading and writing at once (attack 2).
UPDATE institution.course_member SET member_to = now()
WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', s.sql), 'ZD403: forbidden', 'a removed teacher can no longer ' || s.what)
FROM (VALUES
  ($$ SELECT count(*) FROM collaboration.list_comments('doc-a') $$, 'read'),
  ($$ SELECT collaboration.create_comment('doc-a', 'Tekst.', {anchor}) $$, 'open a thread'),
  ($$ SELECT collaboration.reply_comment({t1}, 'Tekst.') $$, 'reply'),
  ($$ SELECT collaboration.resolve_thread({t1}) $$, 'resolve')
) AS s (sql, what);
SELECT is(pg_temp.ask('ana', $$ SELECT count(DISTINCT thread_id) FROM collaboration.list_comments('doc-a') $$), '5',
  'the student still reads the threads of the removed teacher');

-- DAN-302 L4: a thread ends at position 10000 with the documented conflict,
-- not with the table's CHECK (23514), which the route would answer as 503.
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', format(
    $$ INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body)
       VALUES (%L, {fak_a}, 9999, {ana}, 'student', 'Sintetički odgovor.') RETURNING position $$, pg_temp.id('t1'))),
  '9999', 'the owner fills a thread up to the position before the last');
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.reply_comment({t1}, 'Zadnji odgovor.') IS NOT NULL $$), 'true',
  'a reply may take the last position, 10000');
SELECT is((SELECT max(position) FROM collaboration.comment WHERE thread_id = pg_temp.id('t1')), 10000,
  'the reply took position 10000');
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.reply_comment({t1}, 'Odgovor previše.') $$), 'ZD409: conflict',
  'a reply in a full thread is a conflict (DAN-302 L4)');

SELECT * FROM finish();
ROLLBACK;
