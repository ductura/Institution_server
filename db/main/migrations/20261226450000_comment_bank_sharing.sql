-- migrate:up
-- ARH-E7 (owner decision 12. 12. 2026, Ductus#2071): an entry of the comment
-- bank can be shared with one course. Off until the owner turns it on. The
-- rules are those of the feedback snippets (20261223310000), whose routes are
-- now deprecated in favour of this one bank.
--
--   collaboration.comment_template.shared_course_id
--                                               null = private; else the one course it is shared with
--   collaboration.comment_template_use          how often a co-teacher used a shared entry (below)
--   collaboration.comment_template_is_shared(uuid, uuid)
--                                               does the caller see this owner's entry through that course
--   collaboration.check_comment_template_course(uuid)
--                                               ZD404 unless null or a course the caller teaches now
--   collaboration.create_comment_template(text, text, text, text, uuid)
--                                               as the four-argument form, with the course
--   collaboration.update_comment_template(uuid, text, text, text, text, uuid)
--                                               as the five-argument form, and sets or clears the course
--   collaboration.visible_comment_templates(uuid, uuid)
--                                               the caller's own entries and those shared with them
--   collaboration.list_comment_bank()           those entries, with the course and mine
--   collaboration.list_comment_bank_usage()     the caller's own counts for those entries
--   collaboration.record_comment_template_use(uuid)
--                                               now also for the entries shared with the caller
--   collaboration.delete_comment_template(uuid) also removes the co-teachers' counts
--
-- Who sees what: the owner sees every own entry. Another teacher sees an entry
-- only while it is shared with a course that both of them teach at this
-- moment; once either stops teaching it, the entry is gone for the reader and
-- comes back if they return. A student never sees one. Only the owner changes,
-- shares or deletes an entry; for anyone else it is ZD403, the same as one that
-- is not there (C-23), asked before the input is. The list says only whether
-- an entry is the caller's own (mine), never whose it is.
--
-- The earlier forms stay: the four-argument create makes a private entry, and
-- the five-argument update leaves the sharing alone, so a client that does not
-- know the field never undoes it. list_comment_templates() and
-- list_comment_template_usage() are not touched either: they give the caller's
-- own entries alone, in the shape a client that does not know about sharing
-- accepts. The limit of 200 counts own entries only.
--
-- The count of uses stays personal. The owner's count is on the entry, as
-- before, and a co-teacher's use never touches it: it goes to
-- comment_template_use, one row per entry and person. Neither sees the other's
-- count. A co-teacher's count is kept while the entry is not shared and goes
-- with the entry when the owner deletes it.
-- ZD401 no session, ZD403 not there or not allowed, ZD404 a course the caller
-- does not teach now, ZD422 invalid input or a full bank.
-- Errors carry no input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.comment_template ADD COLUMN shared_course_id uuid;
-- The new column is null in every row, so there is nothing to scan for.
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
ALTER TABLE collaboration.comment_template ADD CONSTRAINT comment_template_shared_course_fk
  FOREIGN KEY (shared_course_id, institution_id) REFERENCES institution.course (id, institution_id);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX comment_template_shared_course_idx ON collaboration.comment_template (shared_course_id)
  WHERE shared_course_id IS NOT NULL;

-- The key a use refers to, so that it stays in the entry's institution.
-- The table is small (at most 200 rows per teacher), so the scan is short.
-- squawk-ignore constraint-missing-not-valid, disallowed-unique-constraint
ALTER TABLE collaboration.comment_template ADD CONSTRAINT comment_template_id_institution_key UNIQUE (id, institution_id);
CREATE TABLE collaboration.comment_template_use (
  template_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  use_count integer NOT NULL CHECK (use_count > 0),
  last_used_at timestamptz NOT NULL,
  PRIMARY KEY (template_id, user_id),
  FOREIGN KEY (template_id, institution_id) REFERENCES collaboration.comment_template (id, institution_id),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX comment_template_use_user_idx ON collaboration.comment_template_use (user_id, institution_id);
ALTER TABLE collaboration.comment_template_use ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.comment_template_use FORCE ROW LEVEL SECURITY;
CREATE POLICY comment_template_use_owner ON collaboration.comment_template_use
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.comment_template_use FROM PUBLIC, ductus_app;

-- Both the caller and the owner teach the course now. Internal.
CREATE FUNCTION collaboration.comment_template_is_shared(p_owner_id uuid, p_course_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p_course_id IS NOT NULL
     AND coalesce(institution.actor_course_role(p_course_id) = 'teacher', false)
     AND coalesce(institution.is_confirmed_teacher(p_owner_id, p_course_id), false)
     AND EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_course_id AND m.user_id = p_owner_id
                    AND m.role = 'teacher' AND m.member_to IS NULL)
$$;

-- A course the caller does not teach and one that is not there are the same ZD404. Internal.
CREATE FUNCTION collaboration.check_comment_template_course(p_course_id uuid)
RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF p_course_id IS NOT NULL AND institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- As the four-argument form, which refuses and validates first; then the course.
CREATE FUNCTION collaboration.create_comment_template(
  p_body text, p_kind text, p_label text, p_category text, p_shared_course_id uuid)
RETURNS TABLE (template_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  made record;
BEGIN
  SELECT * INTO made FROM collaboration.create_comment_template(p_body, p_kind, p_label, p_category);
  PERFORM collaboration.check_comment_template_course(p_shared_course_id);
  UPDATE collaboration.comment_template t SET shared_course_id = p_shared_course_id WHERE t.id = made.template_id;
  RETURN QUERY SELECT made.template_id, made.created_at;
END
$$;

-- As the five-argument form, which refuses anyone but the owner first and
-- keeps the row locked; then sets the course, or clears it with null.
CREATE FUNCTION collaboration.update_comment_template(
  p_template_id uuid, p_body text, p_kind text, p_label text, p_category text, p_shared_course_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM collaboration.update_comment_template(p_template_id, p_body, p_kind, p_label, p_category);
  PERFORM collaboration.check_comment_template_course(p_shared_course_id);
  UPDATE collaboration.comment_template t SET shared_course_id = p_shared_course_id WHERE t.id = p_template_id;
END
$$;

-- What the caller (p_user_id) sees: the own entries first, oldest first, then
-- the shared ones the same way. Internal; the callers pass the actor.
-- At most 200 together, the bound the published contract gives the list: an own
-- entry is never left out (the limit on own entries is the same 200), and the
-- newest shared ones are when there is no room for all.
-- The courses the caller teaches now are read once and pick the shared entries
-- by index; the full rule is then asked once per owner and course, not per
-- entry, so the entries of other courses cost nothing. MATERIALIZED keeps the
-- planner from moving that rule back to every row.
CREATE FUNCTION collaboration.visible_comment_templates(p_user_id uuid, p_institution_id uuid)
RETURNS TABLE (template_id uuid, mine boolean)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH taught AS MATERIALIZED (
    SELECT m.course_id FROM institution.course_member m
     WHERE m.user_id = p_user_id AND m.institution_id = p_institution_id
       AND m.role = 'teacher' AND m.member_to IS NULL
  ), candidate AS MATERIALIZED (
    SELECT DISTINCT t.author_id, t.shared_course_id
      FROM collaboration.comment_template t
     WHERE t.shared_course_id = ANY (ARRAY(SELECT taught.course_id FROM taught))
       AND t.institution_id = p_institution_id AND t.author_id <> p_user_id
  ), sharing AS MATERIALIZED (
    SELECT c.author_id, c.shared_course_id FROM candidate c
     WHERE collaboration.comment_template_is_shared(c.author_id, c.shared_course_id)
  )
  SELECT seen.id, seen.mine
    FROM (SELECT t.id, t.created_at, true AS mine
            FROM collaboration.comment_template t
           WHERE t.author_id = p_user_id AND t.institution_id = p_institution_id
          UNION ALL
          SELECT t.id, t.created_at, false
            FROM collaboration.comment_template t
            JOIN sharing s ON s.author_id = t.author_id AND s.shared_course_id = t.shared_course_id
           WHERE t.institution_id = p_institution_id) seen
   ORDER BY seen.mine DESC, seen.created_at, seen.id
   LIMIT 200
$$;

CREATE FUNCTION collaboration.list_comment_bank()
RETURNS TABLE (template_id uuid, kind text, body text, created_at timestamptz, label text, category text,
               shared_course_id uuid, mine boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  RETURN QUERY
    SELECT t.id, t.kind, t.body, t.created_at, t.label, t.category, t.shared_course_id, seen.mine
      FROM collaboration.visible_comment_templates(actor.user_id, actor.institution_id) seen
      JOIN collaboration.comment_template t ON t.id = seen.template_id
     ORDER BY seen.mine DESC, t.created_at, t.id;
END
$$;

-- One use of an entry. The owner's count is on the entry; a co-teacher's is
-- their own row. The shared entry is locked for the co-teacher, so that a use
-- and the owner's change or deletion come one after the other.
CREATE OR REPLACE FUNCTION collaboration.record_comment_template_use(p_template_id uuid)
RETURNS TABLE (uses integer, last_used_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_uses integer;
  v_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  UPDATE collaboration.comment_template t
     SET use_count = CASE WHEN t.use_count < 2147483647 THEN t.use_count + 1 ELSE t.use_count END,
         last_used_at = clock_timestamp()
   WHERE t.id = p_template_id AND t.author_id = actor.user_id AND t.institution_id = actor.institution_id
  RETURNING t.use_count, pg_catalog.date_trunc('minute', t.last_used_at, 'UTC') INTO v_uses, v_at;
  IF v_uses IS NULL THEN
    PERFORM 1 FROM collaboration.comment_template t
     WHERE t.id = p_template_id AND t.institution_id = actor.institution_id AND t.shared_course_id IS NOT NULL
       AND collaboration.comment_template_is_shared(t.author_id, t.shared_course_id)
       FOR SHARE OF t;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    INSERT INTO collaboration.comment_template_use AS u (template_id, institution_id, user_id, use_count, last_used_at)
    VALUES (p_template_id, actor.institution_id, actor.user_id, 1, clock_timestamp())
    ON CONFLICT (template_id, user_id) DO UPDATE
      SET use_count = CASE WHEN u.use_count < 2147483647 THEN u.use_count + 1 ELSE u.use_count END,
          last_used_at = clock_timestamp()
    RETURNING u.use_count, pg_catalog.date_trunc('minute', u.last_used_at, 'UTC') INTO v_uses, v_at;
  END IF;
  RETURN QUERY SELECT v_uses, v_at;
END
$$;

-- The owner removes an entry with the co-teachers' counts. The entry is locked
-- first, so that no use can be written between the two deletions.
CREATE OR REPLACE FUNCTION collaboration.delete_comment_template(p_template_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM 1 FROM collaboration.comment_template t
   WHERE t.id = p_template_id AND t.author_id = actor.user_id AND t.institution_id = actor.institution_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM collaboration.comment_template_use u WHERE u.template_id = p_template_id;
  DELETE FROM collaboration.comment_template t WHERE t.id = p_template_id;
END
$$;

-- The caller's own count for each entry list_comment_bank gives, most used first.
CREATE FUNCTION collaboration.list_comment_bank_usage()
RETURNS TABLE (template_id uuid, uses integer, last_used_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  RETURN QUERY
    SELECT used.id, used.uses, pg_catalog.date_trunc('minute', used.used_at, 'UTC')
      FROM (SELECT t.id, t.created_at,
                   CASE WHEN seen.mine THEN t.use_count ELSE coalesce(u.use_count, 0) END AS uses,
                   CASE WHEN seen.mine THEN t.last_used_at ELSE u.last_used_at END AS used_at
              FROM collaboration.visible_comment_templates(actor.user_id, actor.institution_id) seen
              JOIN collaboration.comment_template t ON t.id = seen.template_id
              LEFT JOIN collaboration.comment_template_use u
                ON u.template_id = t.id AND u.user_id = actor.user_id) used
     ORDER BY used.uses DESC, used.used_at DESC NULLS LAST, used.created_at, used.id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.comment_template_is_shared(uuid, uuid),
  collaboration.check_comment_template_course(uuid),
  collaboration.create_comment_template(text, text, text, text, uuid),
  collaboration.update_comment_template(uuid, text, text, text, text, uuid),
  collaboration.visible_comment_templates(uuid, uuid),
  collaboration.list_comment_bank(),
  collaboration.list_comment_bank_usage()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_comment_template(text, text, text, text, uuid),
  collaboration.update_comment_template(uuid, text, text, text, text, uuid),
  collaboration.list_comment_bank(),
  collaboration.list_comment_bank_usage()
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_comment_bank_usage();
DROP FUNCTION collaboration.list_comment_bank();
DROP FUNCTION collaboration.visible_comment_templates(uuid, uuid);
CREATE OR REPLACE FUNCTION collaboration.record_comment_template_use(p_template_id uuid)
RETURNS TABLE (uses integer, last_used_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_uses integer;
  v_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  UPDATE collaboration.comment_template t
     SET use_count = CASE WHEN t.use_count < 2147483647 THEN t.use_count + 1 ELSE t.use_count END,
         last_used_at = clock_timestamp()
   WHERE t.id = p_template_id AND t.author_id = actor.user_id AND t.institution_id = actor.institution_id
  RETURNING t.use_count, pg_catalog.date_trunc('minute', t.last_used_at, 'UTC') INTO v_uses, v_at;
  IF v_uses IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT v_uses, v_at;
END
$$;
CREATE OR REPLACE FUNCTION collaboration.delete_comment_template(p_template_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  DELETE FROM collaboration.comment_template t
   WHERE t.id = p_template_id AND t.author_id = actor.user_id AND t.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
DROP FUNCTION collaboration.update_comment_template(uuid, text, text, text, text, uuid);
DROP FUNCTION collaboration.create_comment_template(text, text, text, text, uuid);
DROP FUNCTION collaboration.check_comment_template_course(uuid);
DROP FUNCTION collaboration.comment_template_is_shared(uuid, uuid);
DROP TABLE collaboration.comment_template_use;
ALTER TABLE collaboration.comment_template DROP CONSTRAINT comment_template_id_institution_key;
ALTER TABLE collaboration.comment_template DROP COLUMN shared_course_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
