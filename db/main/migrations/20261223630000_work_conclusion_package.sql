-- migrate:up
-- SRV-PREDANO-6 (Ductus#2071, LAB-EDITOR proposal c.7667436658, approved by the orchestrator
-- 13. 12. 2026; adds to SRV-PREDANO-4, 20261223570000): the mentor's closing review with a
-- draft under optimistic locking and an idempotent publication of an immutable package.
--
--   work_conclusion_draft.rev        the revision of a draft; every save takes a new one from
--                                    one sequence, so a draft that is cleared and written again
--                                    never repeats a revision a client may still hold
--   work_conclusion_draft.published_package_id
--                                    the package the current revision of a draft was published
--                                    as (made or reused); every save clears it, so it always
--                                    belongs to the revision the row holds
--   work_conclusion_publication.draft_rev
--                                    the draft revision a package was made from (null for a
--                                    publication of the unlocked SRV-PREDANO-4 entry point)
--   collaboration.work_conclusion_package
--                                    one package: id, version in the chain, text, instant and
--                                    the SHA-256 of the UTF-8 text (helper)
--   collaboration.teacher_work_conclusion_package
--                                    the caller's own draft with its revision and the latest
--                                    package of the work
--   collaboration.save_work_conclusion_draft_rev
--                                    sets or (null) clears the own draft only when the caller
--                                    holds its current revision (null: holds no draft), else
--                                    ZD409
--   collaboration.publish_work_conclusion_package
--                                    publishes the own draft at the revision the caller holds;
--                                    the same draft revision again answers the package it made
--   collaboration.student_work_conclusion_package
--                                    the owner's read of the latest package
--
-- A package is a row of work_conclusion_publication, which stays append-only (20261223570000):
-- its text and instant never change, its version is its place in the chain and its digest is a
-- function of its text, so the same package always reads the same. No grade, points or level:
-- the grade stays in Merlin/Studomat. Access comes from the relation on every call (C-23), as in
-- 20261223570000: a teacher of the work for the draft and the publication, the student owner for
-- the read. Nothing here writes the submission, the document, a revision, a hash or a log. Errors
-- carry no input: ZD401 no session, ZD403 no relation (also no document), ZD409 conflict (a
-- revision the caller does not hold, no draft, the work not submitted, a publication at the same
-- moment), ZD422 invalid text or revision.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE SEQUENCE collaboration.work_conclusion_draft_rev AS bigint MINVALUE 1;
-- A draft stored before this migration keeps revision 0: a new draft takes its revision from the
-- sequence (1 and up), so 0 never comes back once that draft is saved or cleared.
ALTER TABLE collaboration.work_conclusion_draft
  ADD COLUMN rev bigint NOT NULL DEFAULT 0 CHECK (rev >= 0);
ALTER TABLE collaboration.work_conclusion_draft
  ALTER COLUMN rev SET DEFAULT nextval('collaboration.work_conclusion_draft_rev');
ALTER SEQUENCE collaboration.work_conclusion_draft_rev OWNED BY collaboration.work_conclusion_draft.rev;
-- The idempotency key of a publication is (teacher, draft revision). It lives on the draft row,
-- which every save and publication of that teacher locks, and not on the append-only publication,
-- so a reused package is remembered too. No foreign key: the orphan sweep removes drafts and
-- publications of a gone work in one call, and the column is read only next to its own row.
ALTER TABLE collaboration.work_conclusion_draft ADD COLUMN published_package_id uuid;
-- A new nullable column without a default: no stored row is rewritten, so the append-only
-- trigger is not involved.
ALTER TABLE collaboration.work_conclusion_publication
  ADD COLUMN draft_rev bigint CHECK (draft_rev >= 0);

-- The unlocked save of 20261223570000 keeps its contract and now also moves the revision, so a
-- client that holds the revision before it sees the conflict, and forgets the package of the
-- revision it replaces. Only the ON CONFLICT clause changes.
CREATE OR REPLACE FUNCTION collaboration.save_work_conclusion_draft(p_document_id text, p_body text)
RETURNS TABLE (draft_body text, draft_updated_at timestamptz,
               published_body text, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_body IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_body, 1, 8000), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_body IS NULL THEN
    DELETE FROM collaboration.work_conclusion_draft d
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id;
  ELSE
    INSERT INTO collaboration.work_conclusion_draft AS d
      (institution_id, document_id, assignment_id, owner_id, author_id, body)
    VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
            v_scope.author_id, p_body)
    ON CONFLICT (document_id, institution_id, author_id)
    DO UPDATE SET body = EXCLUDED.body, updated_at = statement_timestamp(),
                  rev = nextval('collaboration.work_conclusion_draft_rev'),
                  published_package_id = NULL;
  END IF;
  RETURN QUERY
    SELECT d.body, d.updated_at, l.body, l.published_at
      FROM (SELECT 1) AS one
      LEFT JOIN collaboration.work_conclusion_draft d
        ON d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id
      LEFT JOIN collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l ON true;
END
$$;

-- One package: its version is its place in the chain of the work (1 for the first publication),
-- its digest the SHA-256 of its text in UTF-8, as lowercase hex. Not callable by any runtime role.
CREATE FUNCTION collaboration.work_conclusion_package(p_id uuid, p_institution_id uuid)
RETURNS TABLE (id uuid, version integer, body text, published_at timestamptz, content_sha256 text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH RECURSIVE chain AS (
    SELECT p.id, p.replaces_id FROM collaboration.work_conclusion_publication p
     WHERE p.id = p_id AND p.institution_id = p_institution_id
    UNION ALL
    SELECT e.id, e.replaces_id FROM collaboration.work_conclusion_publication e
      JOIN chain c ON e.id = c.replaces_id AND e.institution_id = p_institution_id
  )
  SELECT p.id, (SELECT count(*)::integer FROM chain), p.body, p.published_at,
         encode(sha256(convert_to(p.body, 'UTF8')), 'hex')
    FROM collaboration.work_conclusion_publication p
   WHERE p.id = p_id AND p.institution_id = p_institution_id
$$;

-- The caller's own draft with its revision (null when none) and the latest package of the work
-- (null before the first publication). Always exactly one row for a teacher of the work.
CREATE FUNCTION collaboration.teacher_work_conclusion_package(p_document_id text)
RETURNS TABLE (draft_body text, draft_rev bigint, draft_updated_at timestamptz,
               package_id uuid, package_version integer, package_body text,
               package_published_at timestamptz, package_sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  RETURN QUERY
    SELECT d.body, d.rev, d.updated_at, k.id, k.version, k.body, k.published_at, k.content_sha256
      FROM (SELECT 1) AS one
      LEFT JOIN collaboration.work_conclusion_draft d
        ON d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id
      LEFT JOIN collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l ON true
      LEFT JOIN collaboration.work_conclusion_package(l.id, v_scope.institution_id) k ON true;
END
$$;

-- Sets the caller's own draft (null clears it) only when p_rev is the revision of the draft the
-- caller holds: null when the caller holds no draft. Any other revision is ZD409 and changes
-- nothing. Answers as teacher_work_conclusion_package.
CREATE FUNCTION collaboration.save_work_conclusion_draft_rev(p_document_id text, p_body text, p_rev bigint)
RETURNS TABLE (draft_body text, draft_rev bigint, draft_updated_at timestamptz,
               package_id uuid, package_version integer, package_body text,
               package_published_at timestamptz, package_sha256 text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_current bigint;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_body IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_body, 1, 8000), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_rev < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT d.rev INTO v_current
    FROM collaboration.work_conclusion_draft d
   WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
     AND d.author_id = v_scope.author_id
   FOR UPDATE;
  IF v_current IS DISTINCT FROM p_rev THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_body IS NULL THEN
    -- Only the revision checked above: clearing while holding no draft deletes nothing, so a
    -- draft another call created after the check (READ COMMITTED) is never lost.
    DELETE FROM collaboration.work_conclusion_draft d
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id AND d.rev = v_current;
  ELSIF v_current IS NULL THEN
    BEGIN
      INSERT INTO collaboration.work_conclusion_draft
        (institution_id, document_id, assignment_id, owner_id, author_id, body)
      VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
              v_scope.author_id, p_body);
    EXCEPTION WHEN unique_violation THEN
      -- Another save of the same teacher created the draft at the same moment.
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END;
  ELSE
    UPDATE collaboration.work_conclusion_draft d
       SET body = p_body, updated_at = statement_timestamp(),
           rev = nextval('collaboration.work_conclusion_draft_rev'), published_package_id = NULL
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id;
  END IF;
  RETURN QUERY
    SELECT d.body, d.rev, d.updated_at, k.id, k.version, k.body, k.published_at, k.content_sha256
      FROM (SELECT 1) AS one
      LEFT JOIN collaboration.work_conclusion_draft d
        ON d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id
      LEFT JOIN collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l ON true
      LEFT JOIN collaboration.work_conclusion_package(l.id, v_scope.institution_id) k ON true;
END
$$;

-- Publishes the caller's own draft at revision p_rev as a package. Idempotent: when this teacher
-- already published this draft revision, the answer is that package and nothing is added (also
-- when a later package replaced it, and also when that package was reused); when the latest
-- package has the same text, the answer is the latest package, nothing is added and the revision
-- remembers it. A revision the caller does not hold, no draft, a work
-- that is not submitted (or withdrawn) and another publication at the same moment are ZD409.
-- Answers the draft, the latest package and the package of this call (made_*).
CREATE FUNCTION collaboration.publish_work_conclusion_package(p_document_id text, p_rev bigint)
RETURNS TABLE (draft_body text, draft_rev bigint, draft_updated_at timestamptz,
               package_id uuid, package_version integer, package_body text,
               package_published_at timestamptz, package_sha256 text,
               made_id uuid, made_version integer, made_body text,
               made_published_at timestamptz, made_sha256 text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_draft record;
  v_latest record;
  v_made uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  IF p_rev IS NULL OR p_rev < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The draft row is locked for the whole call, so a save or another publication of the same
  -- teacher on the same work waits for it.
  SELECT d.body, d.rev, d.updated_at, d.published_package_id INTO v_draft
    FROM collaboration.work_conclusion_draft d
   WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
     AND d.author_id = v_scope.author_id
   FOR UPDATE;
  IF NOT FOUND OR v_draft.rev <> p_rev THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- A retry of this revision answers the package it was published as, made or reused, also
  -- after another teacher published since.
  v_made := v_draft.published_package_id;
  IF v_made IS NULL THEN
    IF NOT app.document_submitted(p_document_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    SELECT l.id, l.body INTO v_latest
      FROM collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l;
    IF v_latest.id IS NOT NULL AND v_latest.body = v_draft.body THEN
      v_made := v_latest.id;
    ELSE
      BEGIN
        INSERT INTO collaboration.work_conclusion_publication
          (institution_id, document_id, assignment_id, owner_id, author_id, body, replaces_id, draft_rev)
        VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
                v_scope.author_id, v_draft.body, v_latest.id, p_rev)
        RETURNING id INTO v_made;
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
      END;
    END IF;
    -- Remember the package of this revision; the revision and the instant of the draft stay.
    UPDATE collaboration.work_conclusion_draft d SET published_package_id = v_made
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id;
  END IF;
  RETURN QUERY
    SELECT v_draft.body, v_draft.rev, v_draft.updated_at,
           k.id, k.version, k.body, k.published_at, k.content_sha256,
           m.id, m.version, m.body, m.published_at, m.content_sha256
      FROM collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l
      CROSS JOIN collaboration.work_conclusion_package(l.id, v_scope.institution_id) k
      CROSS JOIN collaboration.work_conclusion_package(v_made, v_scope.institution_id) m;
END
$$;

-- Only the student owner reads the latest package of an own work. No row before the first
-- publication; never a draft, a draft revision, the author or an earlier package.
CREATE FUNCTION collaboration.student_work_conclusion_package(p_document_id text)
RETURNS TABLE (package_id uuid, package_version integer, package_body text,
               package_published_at timestamptz, package_sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_owner record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  RETURN QUERY
    SELECT k.id, k.version, k.body, k.published_at, k.content_sha256
      FROM collaboration.latest_work_conclusion(p_document_id, v_owner.institution_id) l
      JOIN collaboration.work_conclusion_publication p
        ON p.id = l.id AND p.institution_id = v_owner.institution_id AND p.owner_id = v_owner.owner_id
      CROSS JOIN collaboration.work_conclusion_package(l.id, v_owner.institution_id) k;
END
$$;

REVOKE ALL ON SEQUENCE collaboration.work_conclusion_draft_rev FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.work_conclusion_package(uuid, uuid),
  collaboration.teacher_work_conclusion_package(text),
  collaboration.save_work_conclusion_draft_rev(text, text, bigint),
  collaboration.publish_work_conclusion_package(text, bigint),
  collaboration.student_work_conclusion_package(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.teacher_work_conclusion_package(text),
  collaboration.save_work_conclusion_draft_rev(text, text, bigint),
  collaboration.publish_work_conclusion_package(text, bigint),
  collaboration.student_work_conclusion_package(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223570000: the save of that migration is replaced above. A local
-- database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'SRV-PREDANO-6 (20261223630000) does not go down; recreate the local database';
END
$$;
