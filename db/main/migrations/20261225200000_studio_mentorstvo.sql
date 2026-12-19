-- migrate:up
-- STUDIO-13-SRV (package "Ductura Studio 60", functions 20, 25, 39, 40 and 42
-- "Mentorstvo"): five small channels of mentoring, each a pair of RPCs over one
-- table, instead of a convention in the text of a comment thread.
--
--   20  preparation for a review (work): a teacher of the work picks what to
--       prepare (a list of at most 10 short items), its student may answer with
--       a reflection, a teacher confirms readiness or asks for more practice;
--       rounds of an append-only log, as the live defence (10 rounds, 30 steps);
--   25  two mentors (work, teachers of the work only): one teacher proposes a
--       text (with an optional text anchor), ANOTHER teacher returns it with a
--       note or confirms the agreement; the proposer revises after a return; at
--       most 20 proposals of a work and 50 returns of a proposal. The student
--       has no access at all; the final instruction to the student is not here
--       (it goes through the comments). Both teachers read every step and know
--       only "own" and the ordinal of the mentor, never a name or a time;
--   40  reading perspectives (work): a note of a teacher on a passage (a text
--       anchor) with one aspect (methodology, argument, structure, literature)
--       and a visibility: private (its author alone reads it) or shared (the
--       teachers of the work and its student); its author withdraws it or
--       changes its visibility; at most 200 notes of a work;
--   42  follow-up of agreements (work): an agreed task with a link to BOTH
--       versions of a passage (the anchor before and, once reworked, the anchor
--       after); states open, done and dropped; a teacher of the work creates and
--       changes the state, the student reads and may mark done; rows with a
--       revision, so a stale tab is refused; at most 50 agreements of a work;
--   39  guide for a group (assignment): a teacher of the assignment publishes a
--       guide (title, a name of the group without personal data, an introduction,
--       at most 20 steps; at most 100 guides of an assignment, withdrawn ones
--       included) and may withdraw it; a student of the assignment reads
--       the published ones and marks steps done; the marks are the student's own
--       and no teacher sees them, not even summed.
--
-- Access comes from the relation, never from the role alone (C-23):
-- collaboration.actor_role (work) and institution.actor_assignment_role
-- (assignment) on every call, so a removed teacher or a student who left loses
-- the channel at once. Every other caller, a document that does not exist and
-- another institution get ZD403, the one answer. The institution, the author
-- and the owner come from the session and the document, never from a
-- parameter. Errors carry no input: ZD401 no session, ZD403 no relation,
-- ZD409 not this side's turn, a stale revision or a state that does not allow
-- it, ZD422 invalid input or a bound reached. Nothing here writes the
-- document, a revision, a segment, a receipt or a hash, and no number, grade or
-- ranking is computed from any of it. The tables of a work go with the work
-- (the delete functions and the retention sweep below).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A short text of one line: NFC, 1 to p_max characters, not blank, no control
-- character at all and no bidi control.
CREATE FUNCTION collaboration.is_short_text(p_text text, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_text IS NOT NULL AND p_text IS NFC NORMALIZED
    AND char_length(p_text) BETWEEN 1 AND p_max
    AND p_text ~ '[^[:space:]]'
    AND p_text !~ '[[:cntrl:]]'
    AND p_text !~ E'[\u202A-\u202E\u2066-\u2069]'
$$;

-- A JSON array of 1 to p_max short texts of at most p_len characters.
CREATE FUNCTION collaboration.is_text_list(p_list jsonb, p_max integer, p_len integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_list IS NOT NULL AND jsonb_typeof(p_list) = 'array'
    AND jsonb_array_length(p_list) BETWEEN 1 AND p_max
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_list) e
       WHERE jsonb_typeof(e) <> 'string' OR NOT collaboration.is_short_text(e #>> '{}', p_len))
$$;

-- The name of a group: a short text without anything that looks like an address
-- or a number of a person (an at sign, a run of six digits).
CREATE FUNCTION collaboration.is_group_label(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT collaboration.is_short_text(p_text, 80) AND p_text !~ '@' AND p_text !~ '[0-9]{6}'
$$;

-- 20: the log of the preparation for a review.
CREATE TABLE collaboration.work_prep_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  round_no integer NOT NULL CHECK (round_no BETWEEN 1 AND 10),
  step integer NOT NULL CHECK (step BETWEEN 1 AND 30),
  kind text NOT NULL CHECK (kind IN ('plan', 'reflect', 'extra', 'confirm')),
  -- plan: what to prepare, 1 to 10 items of at most 200 characters.
  items jsonb CHECK (items IS NULL OR collaboration.is_text_list(items, 10, 200)),
  -- reflect: the student's reflection; extra: the further practice asked for;
  -- confirm: optional words with the confirmation.
  body text CHECK (body IS NULL OR collaboration.is_comment_body(body)),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (document_id, institution_id, round_no, step),
  CHECK ((kind = 'plan') = (step = 1)),
  CHECK ((kind = 'plan') = (items IS NOT NULL)),
  CHECK (kind NOT IN ('reflect', 'extra') OR body IS NOT NULL),
  CHECK (kind <> 'plan' OR body IS NULL),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
ALTER TABLE collaboration.work_prep_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_prep_event FORCE ROW LEVEL SECURITY;
CREATE POLICY work_prep_event_owner ON collaboration.work_prep_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- 25: the log of the proposals of two mentors.
CREATE TABLE collaboration.two_mentor_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  proposal_no integer NOT NULL CHECK (proposal_no BETWEEN 1 AND 20),
  step integer NOT NULL CHECK (step BETWEEN 1 AND 102),
  kind text NOT NULL CHECK (kind IN ('propose', 'revise', 'return', 'agree')),
  -- The proposal (propose, revise), the note for the rework (return) or an
  -- optional word with the agreement (agree).
  body text CHECK (body IS NULL OR collaboration.is_comment_body(body)),
  anchor jsonb CHECK (anchor IS NULL OR collaboration.is_text_anchor(anchor)),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (document_id, institution_id, proposal_no, step),
  CHECK ((kind = 'propose') = (step = 1)),
  CHECK (kind = 'agree' OR body IS NOT NULL),
  CHECK (kind IN ('propose', 'revise') OR anchor IS NULL),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
ALTER TABLE collaboration.two_mentor_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.two_mentor_event FORCE ROW LEVEL SECURITY;
CREATE POLICY two_mentor_event_owner ON collaboration.two_mentor_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- 40: the notes of a teacher on a passage, by aspect.
CREATE TABLE collaboration.reading_note (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  aspect text NOT NULL CHECK (aspect IN ('methodology', 'argument', 'structure', 'literature')),
  visibility text NOT NULL CHECK (visibility IN ('private', 'shared')),
  body text NOT NULL CHECK (collaboration.is_comment_body(body)),
  anchor jsonb NOT NULL CHECK (collaboration.is_text_anchor(anchor)),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX reading_note_document_idx ON collaboration.reading_note (document_id, institution_id);
ALTER TABLE collaboration.reading_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.reading_note FORCE ROW LEVEL SECURITY;
CREATE POLICY reading_note_owner ON collaboration.reading_note
  TO ductus_identity USING (true) WITH CHECK (true);

-- 42: the agreed tasks of a work, rows with a revision.
CREATE TABLE collaboration.work_agreement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (collaboration.is_comment_body(body)),
  -- The passage as it stood when the task was agreed, and as it stands once
  -- reworked (null until then).
  anchor_before jsonb NOT NULL CHECK (collaboration.is_text_anchor(anchor_before)),
  anchor_after jsonb CHECK (anchor_after IS NULL OR collaboration.is_text_anchor(anchor_after)),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'dropped')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_agreement_document_idx ON collaboration.work_agreement (document_id, institution_id);
ALTER TABLE collaboration.work_agreement ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_agreement FORCE ROW LEVEL SECURITY;
CREATE POLICY work_agreement_owner ON collaboration.work_agreement
  TO ductus_identity USING (true) WITH CHECK (true);

-- 39: the guides of an assignment and the marks of its students.
CREATE TABLE collaboration.group_guide (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  author_id uuid NOT NULL,
  title text NOT NULL CHECK (collaboration.is_short_text(title, 200)),
  group_name text NOT NULL CHECK (collaboration.is_group_label(group_name)),
  intro text NOT NULL CHECK (collaboration.is_comment_body(intro)),
  steps jsonb NOT NULL CHECK (collaboration.is_text_list(steps, 20, 300)),
  withdrawn boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX group_guide_assignment_idx ON collaboration.group_guide (assignment_id, institution_id);
ALTER TABLE collaboration.group_guide ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.group_guide FORCE ROW LEVEL SECURITY;
CREATE POLICY group_guide_owner ON collaboration.group_guide
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE collaboration.group_guide_mark (
  guide_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  student_id uuid NOT NULL,
  step_no integer NOT NULL CHECK (step_no BETWEEN 1 AND 20),
  PRIMARY KEY (guide_id, student_id, step_no),
  FOREIGN KEY (guide_id, institution_id) REFERENCES collaboration.group_guide (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
ALTER TABLE collaboration.group_guide_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.group_guide_mark FORCE ROW LEVEL SECURITY;
CREATE POLICY group_guide_mark_owner ON collaboration.group_guide_mark
  TO ductus_identity USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- 20. Preparation for a review.

-- The steps of a work, round by round, for its student and its teachers alike.
CREATE FUNCTION collaboration.read_work_prep(p_document_id text)
RETURNS TABLE (round_no integer, step integer, kind text, items jsonb, body text, own boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT e.round_no, e.step, e.kind, e.items, e.body, e.author_id = actor.user_id
      FROM collaboration.work_prep_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
     ORDER BY e.round_no, e.step;
END
$$;

-- One step of the side whose turn it is: a teacher plans (a new round, once the
-- last one is confirmed), asks for more practice or confirms; the student
-- reflects. p_round and p_after are what the caller saw (for a plan, the next
-- round and 0). Returns the step written and the new revision of the work.
CREATE FUNCTION collaboration.act_in_work_prep(
  p_document_id text, p_round integer, p_after integer, p_kind text, p_items jsonb, p_body text
)
RETURNS TABLE (round_no integer, step integer, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_role text;
  v_latest integer;
  v_last_step integer;
  v_last_kind text;
  v_allowed boolean;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  -- A student only reflects, a teacher only plans, asks and confirms.
  IF v_role IS NULL OR (v_role = 'student') IS DISTINCT FROM (p_kind = 'reflect') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_kind NOT IN ('plan', 'reflect', 'extra', 'confirm')
     OR p_round IS NULL OR p_round NOT BETWEEN 1 AND 10
     OR p_after IS NULL OR p_after NOT BETWEEN 0 AND 29
     OR (p_kind = 'plan') IS DISTINCT FROM (p_after = 0)
     OR (p_kind = 'plan') IS DISTINCT FROM coalesce(collaboration.is_text_list(p_items, 10, 200), false)
     OR (p_kind <> 'plan' AND p_items IS NOT NULL)
     OR (p_kind = 'plan' AND p_body IS NOT NULL)
     OR (p_kind IN ('reflect', 'extra') AND NOT coalesce(collaboration.is_comment_body(p_body), false))
     OR (p_kind = 'confirm' AND p_body IS NOT NULL AND NOT coalesce(collaboration.is_comment_body(p_body), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per work at a time, so two tabs never both take the same turn.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_prep:' || p_document_id, 0));
  SELECT max(e.round_no) INTO v_latest FROM collaboration.work_prep_event e
   WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id;
  IF v_latest IS NOT NULL THEN
    SELECT e.step, e.kind INTO v_last_step, v_last_kind FROM collaboration.work_prep_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id AND e.round_no = v_latest
     ORDER BY e.step DESC LIMIT 1;
  END IF;
  IF p_kind = 'plan' THEN
    -- A new round only after the last one is confirmed, and only as the next one.
    v_allowed := p_round = coalesce(v_latest, 0) + 1 AND (v_latest IS NULL OR v_last_kind = 'confirm');
  ELSE
    v_allowed := p_round = v_latest AND v_last_step = p_after AND v_last_kind <> 'confirm'
      AND CASE p_kind
        WHEN 'reflect' THEN v_last_kind IN ('plan', 'extra')
        WHEN 'extra' THEN v_last_kind IN ('plan', 'reflect')
        ELSE true
      END;
  END IF;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The last step of a round is kept for the confirmation.
  IF p_kind <> 'confirm' AND p_after >= 29 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    WITH written AS (
      INSERT INTO collaboration.work_prep_event AS e
        (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, items, body)
      VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
              p_round, p_after + 1, p_kind, p_items, p_body)
      RETURNING e.round_no, e.step)
    SELECT w.round_no, w.step, (SELECT count(*) + 1 FROM collaboration.work_prep_event e
                                 WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id)
      FROM written w;
END
$$;

-- ---------------------------------------------------------------------------
-- 25. Two mentors: teachers of the work only.

-- Every step of every proposal of the work, for each teacher of the work. own
-- marks the caller's steps and mentor_no is the ordinal of the author among the
-- teachers who wrote (in the order of their first step); no person is named and
-- no time is given.
CREATE FUNCTION collaboration.read_two_mentors(p_document_id text)
RETURNS TABLE (proposal_no integer, step integer, kind text, body text, anchor jsonb, own boolean, mentor_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    WITH first_step AS (
      SELECT t.author_id, min(t.proposal_no * 1000 + t.step) AS pos
        FROM collaboration.two_mentor_event t
       WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
       GROUP BY t.author_id),
    ordinal AS (
      SELECT f.author_id, (dense_rank() OVER (ORDER BY f.pos))::integer AS no FROM first_step f)
    SELECT e.proposal_no, e.step, e.kind, e.body, e.anchor, e.author_id = actor.user_id, o.no
      FROM collaboration.two_mentor_event e
      JOIN ordinal o ON o.author_id = e.author_id
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
     ORDER BY e.proposal_no, e.step;
END
$$;

-- One step of a teacher of the work. propose: {next proposal, after 0, text,
-- optional anchor}; revise: the proposer after a return; return and agree: a
-- teacher OTHER than the proposer, after a proposal or a revision. p_proposal
-- and p_after are what the caller saw. Returns the step written and the new
-- revision (the number of steps of the work).
CREATE FUNCTION collaboration.act_in_two_mentors(
  p_document_id text, p_proposal integer, p_after integer, p_kind text, p_body text, p_anchor jsonb
)
RETURNS TABLE (proposal_no integer, step integer, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_latest integer;
  v_proposer uuid;
  v_last_step integer;
  v_last_kind text;
  v_allowed boolean;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_kind NOT IN ('propose', 'revise', 'return', 'agree')
     OR p_proposal IS NULL OR p_proposal NOT BETWEEN 1 AND 20
     OR p_after IS NULL OR p_after NOT BETWEEN 0 AND 101
     OR (p_kind = 'propose') IS DISTINCT FROM (p_after = 0)
     OR (p_kind <> 'agree' AND NOT coalesce(collaboration.is_comment_body(p_body), false))
     OR (p_kind = 'agree' AND p_body IS NOT NULL AND NOT coalesce(collaboration.is_comment_body(p_body), false))
     OR (p_anchor IS NOT NULL AND (p_kind NOT IN ('propose', 'revise')
                                   OR NOT coalesce(collaboration.is_text_anchor(p_anchor), false))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('two_mentors:' || p_document_id, 0));
  IF p_kind = 'propose' THEN
    SELECT max(e.proposal_no) INTO v_latest FROM collaboration.two_mentor_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id;
    -- Only as the next proposal of the work.
    v_allowed := p_proposal = coalesce(v_latest, 0) + 1;
  ELSE
    SELECT e.author_id INTO v_proposer FROM collaboration.two_mentor_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
       AND e.proposal_no = p_proposal AND e.step = 1;
    SELECT e.step, e.kind INTO v_last_step, v_last_kind FROM collaboration.two_mentor_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id AND e.proposal_no = p_proposal
     ORDER BY e.step DESC LIMIT 1;
    v_allowed := v_last_step = p_after AND v_last_kind <> 'agree'
      AND CASE p_kind
        -- Only the proposer reworks, and only what came back.
        WHEN 'revise' THEN v_last_kind = 'return' AND actor.user_id = v_proposer
        -- Another teacher than the proposer returns or agrees.
        ELSE v_last_kind IN ('propose', 'revise') AND actor.user_id <> v_proposer
      END;
  END IF;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- At most 50 returns of a proposal.
  IF p_kind = 'return' AND (SELECT count(*) FROM collaboration.two_mentor_event e
       WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
         AND e.proposal_no = p_proposal AND e.kind = 'return') >= 50 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    WITH written AS (
      INSERT INTO collaboration.two_mentor_event AS e
        (institution_id, document_id, assignment_id, owner_id, author_id, proposal_no, step, kind, body, anchor)
      VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
              p_proposal, p_after + 1, p_kind, p_body, p_anchor)
      RETURNING e.proposal_no, e.step)
    SELECT w.proposal_no, w.step, (SELECT count(*) + 1 FROM collaboration.two_mentor_event e
                                    WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id)
      FROM written w;
END
$$;

-- ---------------------------------------------------------------------------
-- 40. Reading perspectives.

-- The notes of a work the caller may read: the teachers of the work read their
-- own notes and the shared ones, the student only the shared ones.
CREATE FUNCTION collaboration.list_reading_notes(p_document_id text)
RETURNS TABLE (id uuid, aspect text, visibility text, body text, anchor jsonb, own boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT n.id, n.aspect, n.visibility, n.body, n.anchor, n.author_id = actor.user_id
      FROM collaboration.reading_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND (n.visibility = 'shared' OR (v_role = 'teacher' AND n.author_id = actor.user_id))
     ORDER BY n.created_at, n.id;
END
$$;

CREATE FUNCTION collaboration.add_reading_note(
  p_document_id text, p_aspect text, p_visibility text, p_body text, p_anchor jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_aspect IS NULL OR p_aspect NOT IN ('methodology', 'argument', 'structure', 'literature')
     OR p_visibility IS NULL OR p_visibility NOT IN ('private', 'shared')
     OR NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(collaboration.is_text_anchor(p_anchor), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reading_note:' || p_document_id, 0));
  -- At most 200 notes of a work, whoever wrote them.
  IF (SELECT count(*) FROM collaboration.reading_note n
       WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id) >= 200 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.reading_note AS n
    (institution_id, document_id, assignment_id, owner_id, author_id, aspect, visibility, body, anchor)
  VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
          p_aspect, p_visibility, p_body, p_anchor)
  RETURNING n.id INTO v_id;
  RETURN v_id;
END
$$;

-- The author alone changes the visibility of a note; a note of another teacher,
-- a missing one and one of another work are the same ZD403.
CREATE FUNCTION collaboration.set_reading_note_visibility(p_document_id text, p_note_id uuid, p_visibility text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_visibility IS NULL OR p_visibility NOT IN ('private', 'shared') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE collaboration.reading_note n SET visibility = p_visibility
   WHERE n.id = p_note_id AND n.document_id = p_document_id AND n.institution_id = scope.institution_id
     AND n.author_id = actor.user_id
  RETURNING n.id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_id;
END
$$;

CREATE FUNCTION collaboration.withdraw_reading_note(p_document_id text, p_note_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM collaboration.reading_note n
   WHERE n.id = p_note_id AND n.document_id = p_document_id AND n.institution_id = scope.institution_id
     AND n.author_id = actor.user_id
  RETURNING n.id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_id;
END
$$;

-- ---------------------------------------------------------------------------
-- 42. Follow-up of agreements.

CREATE FUNCTION collaboration.list_work_agreements(p_document_id text)
RETURNS TABLE (id uuid, body text, anchor_before jsonb, anchor_after jsonb, state text, revision integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT a.id, a.body, a.anchor_before, a.anchor_after, a.state, a.revision
      FROM collaboration.work_agreement a
     WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
     ORDER BY a.created_at, a.id;
END
$$;

CREATE FUNCTION collaboration.create_work_agreement(
  p_document_id text, p_body text, p_anchor_before jsonb, p_anchor_after jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(collaboration.is_text_anchor(p_anchor_before), false)
     OR (p_anchor_after IS NOT NULL AND NOT coalesce(collaboration.is_text_anchor(p_anchor_after), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('work_agreement:' || p_document_id, 0));
  -- At most 50 agreements of a work.
  IF (SELECT count(*) FROM collaboration.work_agreement a
       WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id) >= 50 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.work_agreement AS a
    (institution_id, document_id, assignment_id, owner_id, author_id, body, anchor_before, anchor_after)
  VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
          p_body, p_anchor_before, p_anchor_after)
  RETURNING a.id INTO v_id;
  RETURN v_id;
END
$$;

-- A teacher of the work changes the state and/or sets the passage after the
-- rework. p_revision is the revision the caller saw: any other is ZD409. A
-- change that changes nothing is ZD409 too.
CREATE FUNCTION collaboration.update_work_agreement(
  p_document_id text, p_agreement_id uuid, p_revision integer, p_state text, p_anchor_after jsonb
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_row collaboration.work_agreement;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_revision < 1
     OR (p_state IS NULL AND p_anchor_after IS NULL)
     OR (p_state IS NOT NULL AND p_state NOT IN ('open', 'done', 'dropped'))
     OR (p_anchor_after IS NOT NULL AND NOT coalesce(collaboration.is_text_anchor(p_anchor_after), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM collaboration.work_agreement a
   WHERE a.id = p_agreement_id AND a.document_id = p_document_id AND a.institution_id = scope.institution_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_row.revision <> p_revision
     OR (coalesce(p_state, v_row.state) = v_row.state
         AND coalesce(p_anchor_after, v_row.anchor_after) IS NOT DISTINCT FROM v_row.anchor_after) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.work_agreement a
     SET state = coalesce(p_state, a.state), anchor_after = coalesce(p_anchor_after, a.anchor_after),
         revision = a.revision + 1
   WHERE a.id = v_row.id AND a.institution_id = v_row.institution_id;
  RETURN v_row.revision + 1;
END
$$;

-- The student of the work marks an open agreement done.
CREATE FUNCTION collaboration.complete_work_agreement(p_document_id text, p_agreement_id uuid, p_revision integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_row collaboration.work_agreement;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_revision < 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM collaboration.work_agreement a
   WHERE a.id = p_agreement_id AND a.document_id = p_document_id AND a.institution_id = scope.institution_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_row.revision <> p_revision OR v_row.state <> 'open' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.work_agreement a SET state = 'done', revision = a.revision + 1
   WHERE a.id = v_row.id AND a.institution_id = v_row.institution_id;
  RETURN v_row.revision + 1;
END
$$;

-- ---------------------------------------------------------------------------
-- 39. Guide for a group.

-- The guides of an assignment, withdrawn ones too, for a teacher of the
-- assignment. No mark of any student is read here, not even a count.
CREATE FUNCTION collaboration.list_group_guides_teacher(p_assignment_id uuid)
RETURNS TABLE (id uuid, title text, group_name text, intro text, steps jsonb, withdrawn boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id)
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT g.id, g.title, g.group_name, g.intro, g.steps, g.withdrawn
      FROM collaboration.group_guide g
     WHERE g.assignment_id = p_assignment_id AND g.institution_id = actor.institution_id
     ORDER BY g.created_at, g.id;
END
$$;

CREATE FUNCTION collaboration.publish_group_guide(
  p_assignment_id uuid, p_title text, p_group_name text, p_intro text, p_steps jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id)
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_short_text(p_title, 200), false)
     OR NOT coalesce(collaboration.is_group_label(p_group_name), false)
     OR NOT coalesce(collaboration.is_comment_body(p_intro), false)
     OR NOT coalesce(collaboration.is_text_list(p_steps, 20, 300), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('group_guide:' || p_assignment_id::text, 0));
  -- At most 100 guides of an assignment, withdrawn ones included.
  IF (SELECT count(*) FROM collaboration.group_guide g
       WHERE g.assignment_id = p_assignment_id AND g.institution_id = actor.institution_id) >= 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.group_guide AS g
    (institution_id, assignment_id, author_id, title, group_name, intro, steps)
  VALUES (actor.institution_id, p_assignment_id, actor.user_id, p_title, p_group_name, p_intro, p_steps)
  RETURNING g.id INTO v_id;
  RETURN v_id;
END
$$;

-- Withdraws a published guide of the assignment; a guide already withdrawn is ZD409.
CREATE FUNCTION collaboration.withdraw_group_guide(p_assignment_id uuid, p_guide_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_withdrawn boolean;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id)
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT g.withdrawn INTO v_withdrawn FROM collaboration.group_guide g
   WHERE g.id = p_guide_id AND g.assignment_id = p_assignment_id AND g.institution_id = actor.institution_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_withdrawn THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.group_guide g SET withdrawn = true
   WHERE g.id = p_guide_id AND g.institution_id = actor.institution_id;
  RETURN p_guide_id;
END
$$;

-- The published guides of an assignment for a student of it, each with the
-- steps the caller alone marked done.
CREATE FUNCTION collaboration.list_group_guides_student(p_assignment_id uuid)
RETURNS TABLE (id uuid, title text, group_name text, intro text, steps jsonb, done integer[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id)
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT g.id, g.title, g.group_name, g.intro, g.steps,
           coalesce((SELECT array_agg(m.step_no ORDER BY m.step_no)
                       FROM collaboration.group_guide_mark m
                      WHERE m.guide_id = g.id AND m.institution_id = g.institution_id
                        AND m.student_id = actor.user_id), '{}'::integer[])
      FROM collaboration.group_guide g
     WHERE g.assignment_id = p_assignment_id AND g.institution_id = actor.institution_id
       AND NOT g.withdrawn
     ORDER BY g.created_at, g.id;
END
$$;

-- Marks or unmarks one step of a published guide for the caller; marking a
-- marked step is no change. Returns the steps the caller has marked.
CREATE FUNCTION collaboration.mark_group_guide_step(p_assignment_id uuid, p_guide_id uuid, p_step integer, p_done boolean)
RETURNS integer[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_steps jsonb;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id)
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT g.steps INTO v_steps FROM collaboration.group_guide g
   WHERE g.id = p_guide_id AND g.assignment_id = p_assignment_id AND g.institution_id = actor.institution_id
     AND NOT g.withdrawn;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_step IS NULL OR p_done IS NULL OR p_step NOT BETWEEN 1 AND jsonb_array_length(v_steps) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_done THEN
    INSERT INTO collaboration.group_guide_mark (guide_id, institution_id, student_id, step_no)
    VALUES (p_guide_id, actor.institution_id, actor.user_id, p_step)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM collaboration.group_guide_mark m
     WHERE m.guide_id = p_guide_id AND m.institution_id = actor.institution_id
       AND m.student_id = actor.user_id AND m.step_no = p_step;
  END IF;
  RETURN coalesce((SELECT array_agg(m.step_no ORDER BY m.step_no) FROM collaboration.group_guide_mark m
                    WHERE m.guide_id = p_guide_id AND m.institution_id = actor.institution_id
                      AND m.student_id = actor.user_id), '{}'::integer[]);
END
$$;

-- ---------------------------------------------------------------------------
-- Retention: for the retention role only, called by the sweep below. No rows:
-- nothing happens. Takes and returns no text.
CREATE FUNCTION collaboration.delete_work_prep(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.work_prep_event e
   WHERE e.document_id = p_document_id AND e.institution_id = p_institution_id
$$;
CREATE FUNCTION collaboration.delete_two_mentors(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.two_mentor_event e
   WHERE e.document_id = p_document_id AND e.institution_id = p_institution_id
$$;
CREATE FUNCTION collaboration.delete_reading_notes(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.reading_note n
   WHERE n.document_id = p_document_id AND n.institution_id = p_institution_id
$$;
CREATE FUNCTION collaboration.delete_work_agreements(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.work_agreement a
   WHERE a.document_id = p_document_id AND a.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.read_work_prep(text),
  collaboration.act_in_work_prep(text, integer, integer, text, jsonb, text),
  collaboration.read_two_mentors(text),
  collaboration.act_in_two_mentors(text, integer, integer, text, text, jsonb),
  collaboration.list_reading_notes(text),
  collaboration.add_reading_note(text, text, text, text, jsonb),
  collaboration.set_reading_note_visibility(text, uuid, text),
  collaboration.withdraw_reading_note(text, uuid),
  collaboration.list_work_agreements(text),
  collaboration.create_work_agreement(text, text, jsonb, jsonb),
  collaboration.update_work_agreement(text, uuid, integer, text, jsonb),
  collaboration.complete_work_agreement(text, uuid, integer),
  collaboration.list_group_guides_teacher(uuid),
  collaboration.publish_group_guide(uuid, text, text, text, jsonb),
  collaboration.withdraw_group_guide(uuid, uuid),
  collaboration.list_group_guides_student(uuid),
  collaboration.mark_group_guide_step(uuid, uuid, integer, boolean),
  collaboration.delete_work_prep(text, uuid),
  collaboration.delete_two_mentors(text, uuid),
  collaboration.delete_reading_notes(text, uuid),
  collaboration.delete_work_agreements(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.read_work_prep(text),
  collaboration.act_in_work_prep(text, integer, integer, text, jsonb, text),
  collaboration.read_two_mentors(text),
  collaboration.act_in_two_mentors(text, integer, integer, text, text, jsonb),
  collaboration.list_reading_notes(text),
  collaboration.add_reading_note(text, text, text, text, jsonb),
  collaboration.set_reading_note_visibility(text, uuid, text),
  collaboration.withdraw_reading_note(text, uuid),
  collaboration.list_work_agreements(text),
  collaboration.create_work_agreement(text, text, jsonb, jsonb),
  collaboration.update_work_agreement(text, uuid, integer, text, jsonb),
  collaboration.complete_work_agreement(text, uuid, integer),
  collaboration.list_group_guides_teacher(uuid),
  collaboration.publish_group_guide(uuid, text, text, text, jsonb),
  collaboration.withdraw_group_guide(uuid, uuid),
  collaboration.list_group_guides_student(uuid),
  collaboration.mark_group_guide_step(uuid, uuid, integer, boolean)
TO ductus_app;
GRANT EXECUTE ON FUNCTION
  collaboration.delete_work_prep(text, uuid),
  collaboration.delete_two_mentors(text, uuid),
  collaboration.delete_reading_notes(text, uuid),
  collaboration.delete_work_agreements(text, uuid)
TO ductus_retention;

-- The retention sweep of 20261224020000 (which already carries the live defence
-- of 20261223990000 and everything before it), unchanged but for the four
-- tables of a work above: found, held under a legal hold like every other
-- kind, counted and removed when the work is gone. The guides of an assignment
-- and the marks of its students go with no work and are not part of it.
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  q record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r
            UNION SELECT a.document_id, a.institution_id FROM collaboration.assessment_publication a
            UNION SELECT g.document_id, g.institution_id FROM collaboration.work_grade g
            UNION SELECT o.document_id, o.institution_id FROM collaboration.assessment_objection o
            UNION SELECT rp.document_id, rp.institution_id FROM collaboration.teacher_reading_progress rp
            UNION SELECT pn.document_id, pn.institution_id FROM collaboration.teacher_private_note pn
            UNION SELECT dq.document_id, dq.institution_id FROM collaboration.teacher_defence_question dq
            UNION SELECT cd.document_id, cd.institution_id FROM collaboration.work_conclusion_draft cd
            UNION SELECT cp.document_id, cp.institution_id FROM collaboration.work_conclusion_publication cp
            UNION SELECT tn.document_id, tn.institution_id FROM collaboration.teacher_text_note tn
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.studio_exchange ts
            UNION SELECT ra.document_id, ra.institution_id FROM collaboration.work_rubric_aid ra
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.teacher_studio ts
            UNION SELECT sa.document_id, sa.institution_id FROM collaboration.studio_assessment sa
            UNION SELECT vr.document_id, vr.institution_id FROM collaboration.teacher_version_reading_progress vr
            UNION SELECT de.document_id, de.institution_id FROM collaboration.work_defence_event de
            UNION SELECT wp.document_id, wp.institution_id FROM collaboration.work_prep_event wp
            UNION SELECT tm.document_id, tm.institution_id FROM collaboration.two_mentor_event tm
            UNION SELECT rn.document_id, rn.institution_id FROM collaboration.reading_note rn
            UNION SELECT wa.document_id, wa.institution_id FROM collaboration.work_agreement wa) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT a.owner_id FROM collaboration.assessment_publication a
               WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id
              UNION SELECT g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.owner_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.owner_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.owner_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.owner_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.owner_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.owner_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.owner_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ra.owner_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.owner_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.owner_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.owner_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.owner_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.assignment_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.assignment_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.assignment_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.assignment_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.assignment_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.assignment_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.assignment_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ra.assignment_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.assignment_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.assignment_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.assignment_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.assignment_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_publication a
          WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_grade g
          WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_objection o
          WHERE o.document_id = w.document_id AND o.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_objection_answer oa
          WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_reading_progress rp
          WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_private_note pn
          WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_defence_question dq
          WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_conclusion_draft cd
          WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_conclusion_publication cp
          WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_text_note tn
          WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_exchange ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_aid ra
          WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_studio ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_assessment sa
          WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_version_reading_progress vr
          WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_defence_event de
          WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_prep_event wp
          WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.two_mentor_event tm
          WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.reading_note rn
          WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_agreement wa
          WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id);
    -- NF-S-PRODULJ-OBAV: the deadline requests of the work go with it (app.delete_deadline_requests,
    -- D-12): those of each student and assignment its rows carry, in its institution, unless that
    -- student still has a work in that assignment (then the requests belong to the live work).
    FOR q IN
      SELECT DISTINCT o.assignment_id, o.student_id
        FROM (
              SELECT m.assignment_id, m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id, t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id, l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id, c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id, e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id, e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id, v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id, p.owner_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id, g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.assignment_id, ob.owner_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.assignment_id, rp.owner_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.assignment_id, pn.owner_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.assignment_id, dq.owner_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.assignment_id, cd.owner_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.assignment_id, cp.owner_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.assignment_id, tn.owner_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ra.assignment_id, ra.owner_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id, sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id, vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id, de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.assignment_id, wp.owner_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.assignment_id, tm.owner_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.assignment_id, rn.owner_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.assignment_id, wa.owner_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id) o (assignment_id, student_id)
        JOIN institution.assignment s ON s.id = o.assignment_id AND s.institution_id = w.institution_id
       WHERE NOT app.student_assignment_has_work(o.assignment_id, o.student_id)
    LOOP
      v_rows := v_rows
        + (SELECT count(*) FROM institution.deadline_request dr
            WHERE dr.assignment_id = q.assignment_id AND dr.student_id = q.student_id)
        + (SELECT count(*) FROM audit.deadline_request_event de
            WHERE de.assignment_id = q.assignment_id AND de.student_id = q.student_id);
      PERFORM app.delete_deadline_requests(q.assignment_id, q.student_id);
    END LOOP;
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    PERFORM collaboration.delete_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_private_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_defence_questions(w.document_id, w.institution_id);
    PERFORM collaboration.delete_text_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_studio_exchange(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_aid(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_studio(w.document_id, w.institution_id);
    PERFORM collaboration.delete_version_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_defence(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_prep(w.document_id, w.institution_id);
    PERFORM collaboration.delete_two_mentors(w.document_id, w.institution_id);
    PERFORM collaboration.delete_reading_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_agreements(w.document_id, w.institution_id);
    PERFORM collaboration.delete_studio_assessments(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
    DELETE FROM collaboration.work_grade g
     WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id;
    -- An answer names its objection and may name a publication; an objection names a
    -- publication: both go before the publications.
    DELETE FROM collaboration.assessment_objection_answer oa
     WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_objection o
     WHERE o.document_id = w.document_id AND o.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_publication a
     WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id;
    DELETE FROM collaboration.work_conclusion_draft cd
     WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id;
    -- A correction names the publication it replaces: the whole chain of the work goes at once.
    DELETE FROM collaboration.work_conclusion_publication cp
     WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261224020000, whose retention sweep this one replaces: a
-- local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'STUDIO-13-SRV (20261225200000) does not go down; recreate the local database';
END
$$;
