-- B-LIVE / DAN-216: the live view (docs/BACKEND.md 4.12, step 2). The rows of
-- the pgTAP matrix in 4.12 are the acceptance criteria; every person, course
-- and text below is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- Documents of Ana and Dora on Z1 (fak-a) and of Tomo on Z3 (fak-b), as the
-- evidence role writes them.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')),
  ('project-b', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), repeat('d', 64)),
  ('doc-b', pg_temp.id('fak_b'), 'project-b', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), repeat('d', 64)),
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

-- Everything the evidence schema holds, as one value (4.12 point 9).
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
CREATE FUNCTION pg_temp.hex_sha(p_body text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT encode(sha256(convert_to(p_body, 'UTF8')), 'hex') $$;
-- A read as one line, to compare student and teacher byte for byte.
CREATE FUNCTION pg_temp.read_as(p_actor text, p_document text, p_known text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT format('%%s|%%s|%%s', outcome, content_hash, body) FROM collaboration.read_live_state(%L, %L) $q$,
    p_document, p_known))
$$;
CREATE FUNCTION pg_temp.publish_as(p_actor text, p_document text, p_token text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT format('%%s|%%s', outcome, write_token) FROM collaboration.publish_live_state(%L, %L, %L) $q$,
    p_document, p_token, p_body))
$$;
CREATE FUNCTION pg_temp.stored(p_document text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT format('%s|%s', write_token, body) FROM collaboration.live_state WHERE document_id = p_document), 'none')
$$;

INSERT INTO ref VALUES
  ('b1', '{"content":[{"type":"paragraph"}],"type":"doc"}'),
  ('b2', '{"content":[{"content":[{"text":"Prva rečenica.","type":"text"}],"type":"paragraph"}],"type":"doc"}'),
  ('b3', '{"content":[{"content":[{"text":"Druga rečenica.","type":"text"}],"type":"paragraph"}],"type":"doc"}');
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;

-- Catalogue: ownership, RLS, who may do what, and what the output holds.
SELECT row_eq(
  $$ SELECT relowner::regrole::text, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'collaboration.live_state'::regclass $$,
  ROW('ductus_identity'::text, true, true), 'the identity role owns live_state and RLS is enabled and forced');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy WHERE polrelid = 'collaboration.live_state'::regclass $$,
  $$ VALUES ('live_state_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT a.grantee::regrole::text FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.oid = 'collaboration.live_state'::regclass AND a.grantee <> c.relowner $$,
  'no role but the owner has any privilege on live_state');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_migrator']) AS r
  WHERE has_table_privilege(r, 'collaboration.live_state', p)
), 'no other role reads or writes live_state directly');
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
  'the web role executes exactly the comment RPCs, the three consultation RPCs of 163 and its two answer RPCs, the two live RPCs, the seven revision-request RPCs of 110, 112 and 119 and the six note and template RPCs of 158, the two message RPCs of 164 and the two working-criterion RPCs of 165 and the student criteria read of 168 and the eight RPCs of 201 (draft comments, publishing and review marks, the mark with its instant of 20261223360000) and the three import RPCs of 202 and the comment on a revision of 231 and the three consultation task RPCs of 232 and the seven note-to-self, seen and overview RPCs of 237 (the note sealed by 242) and the three note-key RPCs of 242 and the checked key delete of 243 and the revision send of 259 and the three suggestion RPCs of 260 and the three application RPCs of 346 and the two work plan RPCs of 261 (its old unconditional write is closed by 20261223260000) and the two plan-with-deadlines RPCs of 262 and the confirm and send-back of 312 and the further place of 313 and the comment with a suggestion and its list of 321 and the seven teacher editor RPCs of 356 and the two reading-progress RPCs of 356 and the two version reading-progress RPCs of 384 and the two private-note RPCs of 357 and the two defence question RPCs of 357 and the four closing-review RPCs of 356 and the four closing-review package RPCs of 363 and the five text-note RPCs of 361 and the two anchored note RPCs of 367 and the four marked-plan RPCs of 364 and the three teacher confirmation RPCs of 385 and the two rubric-aid RPCs of 384 and the four anonymous grading RPCs of 420 and its two label RPCs of 428 and the two work label RPCs of 431, the four reference RPCs of 433 and the list form RPC of 434 and the two submission reference RPCs of 444 and the grade for a rubric version of 505 and the two student resolution RPCs of 572');
SELECT bag_eq(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace AND has_function_privilege('ductus_retention', p.oid, 'EXECUTE') $$,
  $$ VALUES ('collaboration.delete_live_state(text,uuid)'), ('collaboration.delete_revision_requests(text,uuid)'),
            ('collaboration.delete_teacher_studio(text,uuid)'),
            ('collaboration.delete_student_studio(text,uuid)'),
            ('collaboration.delete_version_notes(text,uuid)'),
            ('collaboration.delete_editing_places(text,uuid)'),
            ('collaboration.delete_change_criteria(text,uuid)'),
            ('collaboration.delete_studio_exchange(text,uuid)'),
            ('collaboration.delete_studio_assessments(text,uuid)'),
            ('collaboration.delete_work_defence(text,uuid)'),
            ('collaboration.delete_work_prep(text,uuid)'),
            ('collaboration.delete_two_mentors(text,uuid)'),
            ('collaboration.delete_reading_notes(text,uuid)'),
            ('collaboration.delete_work_agreements(text,uuid)'),
            ('collaboration.delete_teacher_notes(text,uuid)'), ('collaboration.delete_work_messages(text,uuid)'), ('collaboration.delete_voice_comments(text,uuid)'),
            ('collaboration.delete_working_criteria(text,uuid)'), ('collaboration.delete_work_rubric_levels(text,uuid)'), ('collaboration.delete_work_rubric_aid(text,uuid)'), ('collaboration.delete_work_reviews(text,uuid)'), ('collaboration.delete_direct_edit(text,uuid)'),
            ('collaboration.delete_work_self_notes(text,uuid)'), ('collaboration.delete_work_items_seen(text,uuid)'),
            ('collaboration.delete_work_plans(text,uuid)'), ('collaboration.delete_reading_progress(text,uuid)'),
            ('collaboration.delete_version_reading_progress(text,uuid)'),
            ('collaboration.delete_private_notes(text,uuid)'),
            ('collaboration.delete_defence_questions(text,uuid)'),
            ('collaboration.delete_text_notes(text,uuid)'),
            ('collaboration.purge_orphan_work_data()') $$,
  'the retention role executes only delete_live_state, the revision-request delete of 110 the note delete of 158, the message delete of 164 the criteria delete of 165, the direct-edit delete of 200 the review-mark delete of 201, the note-to-self and seen-mark deletes of 237, the orphan work data purge of 239 the reading-progress delete of 356, the version reading-progress delete of 384, the private-note delete of 357 the defence question delete of 357 and the text-note delete of 361');
SELECT is_empty(
  $$ SELECT r || ' ' || p.oid::regprocedure::text FROM pg_proc p
      CROSS JOIN unnest(ARRAY['ductus_worker', 'ductus_auth', 'ductus_evidence']) AS r
      WHERE p.oid IN ('collaboration.publish_live_state(text,uuid,text)'::regprocedure,
        'collaboration.read_live_state(text,text)'::regprocedure, 'collaboration.delete_live_state(text,uuid)'::regprocedure)
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  'no other runtime role executes a live function');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.publish_live_state(text,uuid,text)'::regprocedure,
        'collaboration.read_live_state(text,text)'::regprocedure, 'collaboration.delete_live_state(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three live functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT is(pg_get_function_arguments('collaboration.publish_live_state(text,uuid,text)'::regprocedure),
  'p_document_id text, p_expected_token uuid, p_body text', 'publishing takes no person or institution: they come from the session');
SELECT is(pg_get_function_result('collaboration.read_live_state(text,text)'::regprocedure),
  'TABLE(outcome text, content_hash text, body text)', 'reading returns no token, time or person id');
SELECT bag_eq(
  $$ SELECT attname::text, format_type(atttypid, atttypmod) FROM pg_attribute
      WHERE attrelid = 'collaboration.live_state'::regclass AND attnum > 0 AND NOT attisdropped $$,
  $$ VALUES ('document_id', 'text'), ('institution_id', 'uuid'), ('assignment_id', 'uuid'), ('owner_id', 'uuid'),
            ('body', 'text'), ('content_hash', 'text'), ('write_token', 'uuid') $$,
  'the table has exactly its seven columns: no time, no counter, no history');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'evidence', 'USAGE'), 'the owner of the live functions has no evidence-schema access');

-- The student owner: first write, the same body again, reading.
SELECT is(pg_temp.read_as('ana', 'doc-a', NULL), 'empty||', 'before the first write the owner reads empty');
SELECT is(pg_temp.read_as('vesna', 'doc-a', NULL), 'empty||', 'before the first write the teacher reads the same empty');
INSERT INTO ref SELECT 't1', split_part(pg_temp.publish_as('ana', 'doc-a', NULL, pg_temp.val('b1')), '|', 2);
SELECT is(pg_temp.stored('doc-a'), pg_temp.val('t1') || '|' || pg_temp.val('b1'), 'the first write with no token is accepted and stored');
SELECT matches(pg_temp.val('t1'), '^[0-9a-f-]{36}$', 'the first write returns a token');
SELECT row_eq(
  $$ SELECT institution_id, assignment_id, owner_id, content_hash FROM collaboration.live_state WHERE document_id = 'doc-a' $$,
  ROW(pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.hex_sha(pg_temp.val('b1'))),
  'institution, assignment and owner come from the document, the hash from the database');
SELECT is(pg_temp.publish_as('ana', 'doc-a', pg_temp.val('t1'), pg_temp.val('b1')), 'unchanged|' || pg_temp.val('t1'),
  'the same body with the valid token is unchanged with the current token');
SELECT is(pg_temp.publish_as('ana', 'doc-a', '00000000-0000-4000-8000-00000000beef', pg_temp.val('b1')), 'unchanged|' || pg_temp.val('t1'),
  'the same body with a stale token is unchanged with the current token');
SELECT is(pg_temp.publish_as('ana', 'doc-a', NULL, pg_temp.val('b1')), 'unchanged|' || pg_temp.val('t1'),
  'the same body with no token is unchanged with the current token');
SELECT is(pg_temp.stored('doc-a'), pg_temp.val('t1') || '|' || pg_temp.val('b1'), 'an unchanged write keeps the token');
SELECT is(pg_temp.read_as('ana', 'doc-a', NULL), 'state|' || pg_temp.hex_sha(pg_temp.val('b1')) || '|' || pg_temp.val('b1'),
  'the owner reads the state with the same bytes');

-- A new body, stale and missing tokens.
INSERT INTO ref SELECT 't2', split_part(pg_temp.publish_as('ana', 'doc-a', pg_temp.val('t1'), pg_temp.val('b2')), '|', 2);
SELECT is(pg_temp.stored('doc-a'), pg_temp.val('t2') || '|' || pg_temp.val('b2'), 'a new body with the valid token is accepted');
SELECT isnt(pg_temp.val('t2'), pg_temp.val('t1'), 'an accepted write gets a new token');
SELECT is(pg_temp.publish_as('ana', 'doc-a', pg_temp.val('t1'), pg_temp.val('b3')), 'conflict|' || pg_temp.val('t2'),
  'a stale token is a conflict with the current token');
SELECT is(pg_temp.publish_as('ana', 'doc-a', NULL, pg_temp.val('b3')), 'conflict|' || pg_temp.val('t2'),
  'no token while a state exists is a conflict with the current token');
SELECT is(pg_temp.stored('doc-a'), pg_temp.val('t2') || '|' || pg_temp.val('b2'), 'a conflict writes nothing');

-- The owner reads the live draft; the teacher sees neither its bytes nor its hash.
SELECT is(pg_temp.read_as('vesna', 'doc-a', NULL), 'empty||', 'the teacher cannot read the private draft');
SELECT is(pg_temp.read_as('ana', 'doc-a', NULL), 'state|' || pg_temp.hex_sha(pg_temp.val('b2')) || '|' || pg_temp.val('b2'),
  'the owner reads the latest accepted state');
SELECT is(pg_temp.read_as('ana','doc-a',pg_temp.hex_sha(pg_temp.val('b2'))),'unchanged|' || pg_temp.hex_sha(pg_temp.val('b2')) || '|',
  'the owner receives no bytes for their current hash');
SELECT is(pg_temp.read_as('vesna','doc-a',pg_temp.hex_sha(pg_temp.val('b2'))),'empty||','the current draft hash does not disclose state');
SELECT is(pg_temp.read_as('vesna','doc-a',pg_temp.hex_sha(pg_temp.val('b1'))),'empty||','an earlier draft hash does not disclose state');

-- The teacher reads and may not publish.
SELECT is(pg_temp.publish_as('vesna', 'doc-a', pg_temp.val('t2'), pg_temp.val('b3')), 'ZD403: forbidden', 'the teacher cannot publish');

-- Nobody else, with valid or malformed input; a missing document is the same.
SELECT is(pg_temp.read_as(a.name, 'doc-a', k.known), 'ZD403: forbidden',
  a.name || ' cannot read Ana''s state' || k.what)
FROM (VALUES ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina'), ('lea')) AS a (name)
CROSS JOIN (VALUES (NULL, ''), ('nije-hash', ', even with a malformed hash')) AS k (known, what);
SELECT is(pg_temp.publish_as(a.name, 'doc-a', k.token, k.body), 'ZD403: forbidden',
  a.name || ' cannot publish on Ana''s document' || k.what)
FROM (VALUES ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina'), ('lea')) AS a (name)
CROSS JOIN (VALUES (NULL, pg_temp.val('b3'), ''), (NULL, '', ', even with an empty body')) AS k (token, body, what);
SELECT is(pg_temp.read_as('ana', 'doc-nema', NULL), 'ZD403: forbidden', 'reading a missing document is forbidden');
SELECT is(pg_temp.publish_as('ana', 'doc-nema', NULL, pg_temp.val('b1')), 'ZD403: forbidden', 'publishing on a missing document is forbidden');
SELECT is(pg_temp.read_as('vesna', 'doc-b', NULL), 'ZD403: forbidden', 'a teacher cannot read a state of another institution');
SELECT matches(pg_temp.read_as(t.name, 'doc-a', NULL), '^ZD401', 'reading with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.publish_as(t.name, 'doc-a', NULL, pg_temp.val('b1')), '^ZD401', 'publishing with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- Input of the owner: refused without echo, after authorisation.
SELECT is(pg_temp.publish_as('ana', 'doc-a', pg_temp.val('t2'), b.body), 'ZD422: invalid input', 'a body that is ' || b.what || ' is refused')
FROM (VALUES ('', 'empty'), (NULL, 'missing'), (repeat('a', 2097153), 'one byte over 2 MiB'),
             (repeat('ž', 1048577), 'over 2 MiB in bytes though not in characters')) AS b (body, what);
SELECT is(pg_temp.read_as('ana', 'doc-a', k.known), 'ZD422: invalid input', 'a known hash that is ' || k.what || ' is refused')
FROM (VALUES ('abc', 'too short'), (upper(repeat('ab', 32)), 'upper case'), (repeat('g', 64), 'not hex'),
             (repeat('a', 64) || ' ', 'followed by a blank')) AS k (known, what);
SELECT is(pg_temp.stored('doc-a'), pg_temp.val('t2') || '|' || pg_temp.val('b2'), 'refused input writes nothing');
INSERT INTO ref SELECT 't3', split_part(pg_temp.publish_as('ana', 'doc-a', pg_temp.val('t2'), repeat('ž', 1048576)), '|', 2);
SELECT is((SELECT octet_length(body) || '|' || write_token FROM collaboration.live_state WHERE document_id = 'doc-a'),
  '2097152|' || pg_temp.val('t3'), 'a body of exactly 2 MiB is accepted');

-- A token for a state that does not exist yet: conflict with no token, nothing
-- written (review of #453, finding on 4.12 point 3; narrowest reading).
SELECT is(pg_temp.publish_as('tomo', 'doc-b', '00000000-0000-4000-8000-00000000beef', pg_temp.val('b1')), 'conflict|',
  'a token without a stored state is a conflict with no current token');
SELECT is(pg_temp.stored('doc-b'), 'none', 'that conflict writes nothing');
INSERT INTO ref SELECT 'tb', split_part(pg_temp.publish_as('tomo', 'doc-b', NULL, pg_temp.val('b3')), '|', 2);
SELECT is(pg_temp.stored('doc-b'), pg_temp.val('tb') || '|' || pg_temp.val('b3'), 'the student of the other institution publishes with no token');
SELECT is(pg_temp.read_as('petra', 'doc-b', NULL), 'empty||', 'his teacher cannot read the private draft');

-- The notice: without the current version acknowledged no publishing, reading
-- stays. Dora acknowledged only the first version of Z1.
SELECT is(pg_temp.publish_as('dora', 'doc-d', NULL, pg_temp.val('b1')), 'ZD403: forbidden',
  'an owner without the current notice acknowledged cannot publish');
SELECT is(pg_temp.read_as('dora', 'doc-d', NULL), 'empty||', 'she still reads her own state');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.publish_assignment_version({z1}, 2, 'Z1', 'Nove upute za izmišljeni zadatak.',
    'essay', now(), now() + interval '30 days', 'partially_allowed', '{proofreading}', 'extended', true, NULL, NULL) $$), '3',
  'the teacher publishes a third version of Z1');
SELECT is(pg_temp.publish_as('ana', 'doc-a', pg_temp.val('t3'), pg_temp.val('b2')), 'ZD403: forbidden',
  'after a new version of the assignment the owner cannot publish until she acknowledges it');
SELECT matches(pg_temp.read_as('ana', 'doc-a', NULL), '^state[|]', 'the owner still reads their draft');
SELECT matches(pg_temp.ask('dora', $$ SELECT institution.acknowledge_notice({z1}, 3, 1) $$), '^[0-9]{4}-', 'Dora acknowledges the third version');
SELECT matches(pg_temp.publish_as('dora', 'doc-d', NULL, pg_temp.val('b1')), '^accepted\|', 'with the current notice acknowledged she publishes');

-- Direct access to the table (4.12 point 2): refused, and with a mistaken
-- grant forced RLS still shows and changes nothing.
SELECT matches(pg_temp.ask_as(r.role, 'ana', s.sql), '^42501', r.role || ' cannot ' || s.what || ' live_state directly')
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention')) AS r (role)
CROSS JOIN (VALUES
  ($$ SELECT count(*) FROM collaboration.live_state $$, 'read'),
  ($$ INSERT INTO collaboration.live_state VALUES ('doc-x', {fak_a}, {z1}, {ana}, 'x', '', {nobody}) $$, 'insert into'),
  ($$ UPDATE collaboration.live_state SET body = 'x' $$, 'update'),
  ($$ DELETE FROM collaboration.live_state $$, 'delete from')
) AS s (sql, what);
GRANT USAGE ON SCHEMA collaboration TO ductus_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON collaboration.live_state TO ductus_app, ductus_worker, ductus_retention;
SELECT is(pg_temp.ask_as(r.role, 'ana', $$ SELECT count(*) FROM collaboration.live_state $$), '0',
  'a mistaken SELECT grant still shows ' || r.role || ' no state')
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention')) AS r (role);
SELECT matches(pg_temp.ask_as(r.role, 'ana', format(
    $$ INSERT INTO collaboration.live_state VALUES ('doc-x', {fak_a}, {z1}, {ana}, 'x', %L, {nobody}) $$, pg_temp.hex_sha('x'))),
  '^42501: new row violates row-level security policy', 'a mistaken INSERT grant still lets ' || r.role || ' write nothing')
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention')) AS r (role);
SELECT is(pg_temp.ask_as(r.role, 'ana', $$ WITH u AS (UPDATE collaboration.live_state SET write_token = {nobody} RETURNING 1) SELECT count(*) FROM u $$),
  '0', 'a mistaken UPDATE grant still lets ' || r.role || ' change nothing')
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention')) AS r (role);
SELECT is(pg_temp.ask_as(r.role, 'ana', $$ WITH d AS (DELETE FROM collaboration.live_state RETURNING 1) SELECT count(*) FROM d $$),
  '0', 'a mistaken DELETE grant still lets ' || r.role || ' remove nothing')
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention')) AS r (role);
REVOKE SELECT, INSERT, UPDATE, DELETE ON collaboration.live_state FROM ductus_app, ductus_worker, ductus_retention;
REVOKE USAGE ON SCHEMA collaboration FROM ductus_worker;

-- The table constraints hold even for the owner role, not only in the RPCs.
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana', format(
    $$ INSERT INTO collaboration.live_state VALUES ('doc-x', {fak_a}, {z1}, {ana}, %L, %L, {nobody}) $$, c.body, pg_temp.hex_sha(c.body))),
  '^23514', 'the table refuses ' || c.what || ' even from its owner')
FROM (VALUES ('', 'an empty body'), (repeat('a', 2097153), 'a body over 2 MiB')) AS c (body, what);
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana',
    $$ INSERT INTO collaboration.live_state VALUES ('doc-x', {fak_a}, {z1}, {ana}, 'x', repeat('0', 64), {nobody}) $$),
  '^23514', 'the table refuses a hash that does not match the body');
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana',
    $$ UPDATE collaboration.live_state SET body = 'drukčije' WHERE document_id = 'doc-a' $$),
  '^23514', 'the table refuses a body changed without its hash');
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana',
    $$ INSERT INTO collaboration.live_state VALUES ('doc-x', {fak_a}, {z3}, {ana}, 'x', encode(sha256('x'), 'hex'), {nobody}) $$),
  '^23503', 'the table refuses an assignment of another institution');

-- Deleting under retention (4.12 point 2): only the retention role, only the
-- named document of the named institution.
SELECT matches(pg_temp.ask('ana', $$ SELECT collaboration.delete_live_state('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot execute delete_live_state');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT 'done' FROM collaboration.delete_live_state('doc-b', {fak_a}) $$), 'done',
  'deleting a document under the wrong institution runs');
SELECT isnt(pg_temp.stored('doc-b'), 'none', 'and deletes nothing');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT 'done' FROM collaboration.delete_live_state('doc-a', {fak_a}) $$), 'done',
  'the retention role deletes the state of a document');
SELECT is((SELECT count(*)::integer FROM collaboration.live_state WHERE document_id = 'doc-a'), 0, 'no row is left for that document');
SELECT is((SELECT count(*)::integer FROM collaboration.live_state WHERE document_id IN ('doc-b', 'doc-d')), 2, 'the other documents keep theirs');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT 'done' FROM collaboration.delete_live_state('doc-a', {fak_a}) $$), 'done',
  'deleting again without a row does nothing');
SELECT is(pg_temp.read_as('vesna', 'doc-a', NULL), 'empty||', 'after deletion the teacher reads empty');

-- The evidence is untouched (4.12 point 9).
SELECT is(pg_temp.evidence_print(), (SELECT v FROM print_before),
  'publishing, reading and deleting change no document, revision, package, segment or receipt');

-- A removed teacher or student loses access at the next call (4.12 point 8).
UPDATE institution.course_member SET member_to = now()
WHERE course_id = pg_temp.id('k3') AND user_id = pg_temp.id('petra') AND member_to IS NULL;
SELECT is(pg_temp.read_as('petra', 'doc-b', NULL), 'ZD403: forbidden', 'a teacher with a closed membership cannot read');
UPDATE institution.course_member SET member_to = now()
WHERE course_id = pg_temp.id('k3') AND user_id = pg_temp.id('tomo') AND member_to IS NULL;
SELECT is(pg_temp.read_as('tomo', 'doc-b', NULL), 'ZD403: forbidden', 'a removed student cannot read his state');
SELECT is(pg_temp.publish_as('tomo', 'doc-b', pg_temp.val('tb'), pg_temp.val('b1')), 'ZD403: forbidden', 'nor publish');

SELECT * FROM finish();
ROLLBACK;
