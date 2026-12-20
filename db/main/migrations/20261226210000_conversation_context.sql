-- migrate:up
-- PAR-POR-KONTEKST-SRV (proposal of Studentska 20 Dec 2026, approved by the orchestrator; related
-- STE-NOV-1): a conversation may name what it is about, a course or a work, when it starts.
--
--   institution.conversation.context_course_id   the course it is about, or null
--   institution.conversation.context_work_id     the work it is about (the id of the work's
--                                                document, as every work route names it), or null
--
-- At most one of the two; a conversation without either is as before. The context is fixed when
-- the conversation starts, like its members, and never changes (the table stays append-only).
--
-- Who may comes from the relation, never the role alone (C-23): a context is accepted only when
-- every member, the caller included, has a relation to it:
--   course  an open student membership of the course, or a member of its teaching team
--           (institution.is_course_team_member);
--   work    the work's own student (the principal of its document), or a teacher of the work
--           (institution.work_relation = 'teacher': a teacher of the assignment's course in force,
--           the mentor of its mentorship or a live substitute).
-- A course or work of another institution, an unknown one, and one some member has no relation to
-- are all the same as an unknown account: ZD404 'not found', raised in the same statement and place
-- as the refusal of messages.allow_from (20261225310000): after the ZD422 input checks, before the
-- sender's lock and the ZD429 bounds, and nothing is written. The relation of every member is read
-- for every call that names a context, whatever the answer, so neither the answer nor its timing
-- class tells which member or which part refused.
--
-- A direct conversation is one per pair AND context: the same two people have one without a
-- context and one per course or work they talk about. Naming the context of one the pair already
-- has puts the message there, as before. messages.allow_from still decides who may start one;
-- it is not bypassed by a context.
--
--   institution.conversation_context_member   has p_user a relation to the context (helper; no
--                                             grant)
--   institution.start_conversation(..., p_course_id, p_work_id)
--                                             the body of 20261225310000 with the context; the
--                                             three-argument form stays and starts one without
--   institution.my_conversation_contexts      the contexts of the caller's own conversations of a
--                                             page (one call per page, as the settings)
--
-- The context carries no access of its own: the members read the conversation because they are
-- members (conversation_member), and the context is only identifiers. A member who later loses
-- the relation still reads the conversation and its context id, as they read its messages.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.conversation
  ADD COLUMN context_course_id uuid,
  ADD COLUMN context_work_id text;
-- The table is new and small; the checks hold for every row (both columns are null in all).
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.conversation ADD CONSTRAINT conversation_context_one
  CHECK (context_course_id IS NULL OR context_work_id IS NULL);
-- As evidence.document.id: 1 to 256 characters, no control character, no outer blanks.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.conversation ADD CONSTRAINT conversation_context_work_id_check
  CHECK (context_work_id IS NULL
         OR (length(context_work_id) BETWEEN 1 AND 256 AND context_work_id !~ '[[:cntrl:]]'
             AND context_work_id = btrim(context_work_id)));
-- No foreign key to the work: a work is deleted by its retention period, a conversation is kept
-- for good; the id stays a plain identifier then. A course is never deleted.
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
ALTER TABLE institution.conversation ADD CONSTRAINT conversation_context_course_fkey
  FOREIGN KEY (context_course_id, institution_id) REFERENCES institution.course (id, institution_id);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX conversation_context_course_idx ON institution.conversation
  (context_course_id, institution_id) WHERE context_course_id IS NOT NULL;

-- One direct conversation per pair and context (a null context is one value, not many).
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX institution.conversation_direct_pair_idx;
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX conversation_direct_pair_idx ON institution.conversation
  (institution_id, direct_low, direct_high, context_course_id, context_work_id) NULLS NOT DISTINCT
  WHERE kind = 'direct';

-- Has p_user a relation to the context: p_course_id, or the work of p_assignment_id whose student is
-- p_principal (from collaboration.document_scope). The institution is p_user's own, read from the
-- account, never a parameter (033, U1): a course or assignment of another institution is false.
-- Both null is false. Not callable by the application.
CREATE FUNCTION institution.conversation_context_member(p_user uuid, p_course_id uuid,
                                                        p_assignment_id uuid, p_principal uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_course_id IS NOT NULL THEN
      EXISTS (SELECT 1 FROM institution.course c JOIN identity.user_account u
                ON u.id = p_user AND u.institution_id = c.institution_id
               WHERE c.id = p_course_id)
      AND (EXISTS (SELECT 1 FROM institution.course_member m
                    WHERE m.course_id = p_course_id AND m.user_id = p_user
                      AND m.role = 'student' AND m.member_to IS NULL)
           OR coalesce(institution.is_course_team_member(p_user, p_course_id), false))
    WHEN p_assignment_id IS NOT NULL AND p_principal IS NOT NULL THEN
      EXISTS (SELECT 1 FROM institution.assignment a JOIN identity.user_account u
                ON u.id = p_user AND u.institution_id = a.institution_id
               WHERE a.id = p_assignment_id)
      AND (p_user = p_principal
           OR institution.work_relation(p_user, p_assignment_id) IS NOT DISTINCT FROM 'teacher')
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION institution.conversation_context_member(uuid, uuid, uuid, uuid) FROM PUBLIC;

-- The body of 20261225310000 with the context (see the head).
CREATE FUNCTION institution.start_conversation(p_participants uuid[], p_title text, p_body text,
                                               p_course_id uuid, p_work_id text)
RETURNS TABLE (conversation_id uuid, message_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_others uuid[];
  v_conversation uuid;
  v_low uuid;
  v_high uuid;
  v_known integer;
  v_allowed integer;
  v_related integer := 0;
  v_existing boolean := false;
  v_scope record;
  v_assignment uuid;
  v_principal uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_participants IS NULL OR array_position(p_participants, NULL) IS NOT NULL
     OR cardinality(p_participants) > 200 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}') INTO v_others
    FROM unnest(p_participants) p WHERE p <> v_user;
  IF cardinality(v_others) NOT BETWEEN 1 AND 99
     OR (p_title IS NOT NULL AND NOT coalesce(length(p_title) <= 120 AND institution.is_plain_label(p_title), false))
     OR NOT coalesce(institution.is_announcement_text(p_body), false)
     OR (p_course_id IS NOT NULL AND p_work_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Another institution's account is the same as an unknown one, and so is an account whose
  -- setting refuses the caller (20261225310000). All three are read for every call.
  SELECT count(*) INTO v_known FROM identity.user_account a
   WHERE a.id = ANY (v_others) AND a.institution_id = v_institution;
  SELECT count(*) INTO v_allowed FROM unnest(v_others) o (id)
   WHERE institution.conversation_opening_allowed(v_user, o.id);
  -- The context: every member, the caller included, has a relation to it. A work id that cannot
  -- be one, an unknown work and another institution's work leave no assignment, so nobody is
  -- related; the relation is still read for every member.
  IF p_work_id IS NOT NULL THEN
    IF length(p_work_id) BETWEEN 1 AND 256 AND p_work_id !~ '[[:cntrl:]]'
       AND p_work_id = btrim(p_work_id) THEN
      SELECT * INTO v_scope FROM collaboration.document_scope(p_work_id);
      IF v_scope.institution_id IS NOT DISTINCT FROM v_institution THEN
        v_assignment := v_scope.assignment_id;
        v_principal := v_scope.principal_id;
      END IF;
    END IF;
  END IF;
  IF p_course_id IS NOT NULL OR p_work_id IS NOT NULL THEN
    SELECT count(*) INTO v_related FROM unnest(array_append(v_others, v_user)) o (id)
     WHERE institution.conversation_context_member(o.id, p_course_id, v_assignment, v_principal);
  END IF;
  IF cardinality(v_others) = 1 AND p_title IS NULL THEN
    v_existing := EXISTS (SELECT 1 FROM institution.conversation c
                           WHERE c.institution_id = v_institution AND c.kind = 'direct'
                             AND c.direct_low = least(v_user, v_others[1])
                             AND c.direct_high = greatest(v_user, v_others[1])
                             AND c.context_course_id IS NOT DISTINCT FROM p_course_id
                             AND c.context_work_id IS NOT DISTINCT FROM p_work_id);
  END IF;
  IF v_known <> cardinality(v_others) OR (v_allowed <> cardinality(v_others) AND NOT v_existing)
     OR ((p_course_id IS NOT NULL OR p_work_id IS NOT NULL)
         AND v_related <> cardinality(v_others) + 1) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation_sender:' || v_user, 0));
  IF cardinality(v_others) = 1 AND p_title IS NULL THEN
    v_low := least(v_user, v_others[1]);
    v_high := greatest(v_user, v_others[1]);
    SELECT c.id INTO v_conversation FROM institution.conversation c
     WHERE c.institution_id = v_institution AND c.kind = 'direct'
       AND c.direct_low = v_low AND c.direct_high = v_high
       AND c.context_course_id IS NOT DISTINCT FROM p_course_id
       AND c.context_work_id IS NOT DISTINCT FROM p_work_id;
  END IF;
  IF v_conversation IS NULL THEN
    IF (SELECT count(*) FROM institution.conversation c
         WHERE c.created_by = v_user AND c.institution_id = v_institution
           AND c.created_at > statement_timestamp() - interval '24 hours') >= 30 THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    -- Two callers starting the same direct conversation at once: one inserts, the other reads it.
    INSERT INTO institution.conversation (institution_id, kind, title, created_by, direct_low,
                                          direct_high, context_course_id, context_work_id)
    VALUES (v_institution, CASE WHEN v_low IS NULL THEN 'group' ELSE 'direct' END, p_title, v_user,
            v_low, v_high, p_course_id, p_work_id)
    ON CONFLICT (institution_id, direct_low, direct_high, context_course_id, context_work_id)
      WHERE kind = 'direct' DO NOTHING
    RETURNING id INTO v_conversation;
    IF v_conversation IS NULL THEN
      SELECT c.id INTO STRICT v_conversation FROM institution.conversation c
       WHERE c.institution_id = v_institution AND c.kind = 'direct'
         AND c.direct_low = v_low AND c.direct_high = v_high
         AND c.context_course_id IS NOT DISTINCT FROM p_course_id
         AND c.context_work_id IS NOT DISTINCT FROM p_work_id;
    ELSE
      INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
      SELECT v_conversation, v_institution, u FROM unnest(array_append(v_others, v_user)) u;
    END IF;
  END IF;
  conversation_id := v_conversation;
  message_id := institution.write_conversation_message(v_user, v_conversation, p_body);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION institution.start_conversation(uuid[], text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.start_conversation(uuid[], text, text, uuid, text) TO ductus_app;

-- The three-argument form starts one without a context, exactly as the five-argument form does.
CREATE OR REPLACE FUNCTION institution.start_conversation(p_participants uuid[], p_title text,
                                                          p_body text)
RETURNS TABLE (conversation_id uuid, message_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY SELECT s.conversation_id, s.message_id
    FROM institution.start_conversation(p_participants, p_title, p_body, NULL::uuid, NULL::text) s;
END
$$;

-- The contexts of the caller's own conversations among p_conversation_ids (at most 100), one row
-- per conversation that has one; another's conversation, an unknown id and one without a context
-- give no row.
CREATE FUNCTION institution.my_conversation_contexts(p_conversation_ids uuid[])
RETURNS TABLE (conversation_id uuid, course_id uuid, work_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_conversation_ids IS NULL OR array_position(p_conversation_ids, NULL) IS NOT NULL
     OR cardinality(p_conversation_ids) > 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT c.id, c.context_course_id, c.context_work_id
    FROM institution.conversation c
    JOIN institution.conversation_member m
      ON m.conversation_id = c.id AND m.institution_id = c.institution_id
   WHERE m.user_id = v_user AND c.institution_id = v_institution
     AND c.id = ANY (p_conversation_ids)
     AND (c.context_course_id IS NOT NULL OR c.context_work_id IS NOT NULL)
   ORDER BY c.id;
END
$$;
REVOKE ALL ON FUNCTION institution.my_conversation_contexts(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.my_conversation_contexts(uuid[]) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261225310000, which this one builds on and which does not go down either.
DO $$
BEGIN
  RAISE EXCEPTION 'PAR-POR-KONTEKST-SRV (20261226210000) does not go down; recreate the local database';
END
$$;
