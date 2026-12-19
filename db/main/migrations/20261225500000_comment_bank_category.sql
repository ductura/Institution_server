-- migrate:up
-- NTE-BAN-1-SRV (Nastavnička BLOK c.7868887934): an entry of the comment bank
-- gets a category, so the teacher can sort the saved comments by what they are
-- about. The bank is the teacher's saved comment templates of SRV-8B
-- (collaboration.comment_template, 20261121120000), private to their author
-- (D-130); nothing here makes an entry readable by anyone else.
--
--   collaboration.comment_template.category     null = none; else structure,
--                                               citation, language or content
--   collaboration.create_comment_template(text, text, text, text)
--                                               as the three-argument form, with a category
--   collaboration.list_comment_templates()      now also returns the category
--   collaboration.update_comment_template(uuid, text, text, text, text)
--                                               as the four-argument form, with a category
--
-- The earlier forms stay as they are and leave the category alone: a new
-- entry from them has none, and the four-argument update keeps the one there
-- (a client that does not know the field never clears it). The new update
-- replaces the entry as a whole: a missing category in the request is a null
-- one. Another teacher's entry and one that is not there are both ZD403
-- (C-23), asked before the input is. ZD401 no session, ZD422 invalid input.
-- Errors carry no input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.comment_template ADD COLUMN category text
  CHECK (category IS NULL OR category IN ('structure', 'citation', 'language', 'content'));

-- A teacher whose role is in force saves an entry with a label and a category.
CREATE FUNCTION collaboration.create_comment_template(p_body text, p_kind text, p_label text, p_category text)
RETURNS TABLE (template_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (
    SELECT 1 FROM institution.institution_role r
     WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'teacher'
       AND institution.role_in_force(r)
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(p_kind IN ('must', 'sugg', 'q', 'praise'), false)
     OR NOT coalesce(p_label IS NULL OR (char_length(p_label) BETWEEN 1 AND 40
                                         AND p_label !~ '[[:cntrl:]]' AND btrim(p_label) <> ''), false)
     OR NOT coalesce(p_category IS NULL OR p_category IN ('structure', 'citation', 'language', 'content'), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('comment_template:' || actor.user_id, 0));
  IF (SELECT count(*) >= 200 FROM collaboration.comment_template t
       WHERE t.author_id = actor.user_id AND t.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.comment_template AS t (institution_id, author_id, kind, body, label, category)
    VALUES (actor.institution_id, actor.user_id, p_kind, p_body, p_label, p_category)
    RETURNING t.id, t.created_at;
END
$$;

-- The caller's own entries, oldest first, then by id; now with the category.
-- Recreated at once below with one more column and the same grant; a return
-- type cannot change in place. The web reads it through server/database alone.
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.list_comment_templates();
CREATE FUNCTION collaboration.list_comment_templates()
RETURNS TABLE (template_id uuid, kind text, body text, created_at timestamptz, label text, category text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  RETURN QUERY
    SELECT t.id, t.kind, t.body, t.created_at, t.label, t.category
      FROM collaboration.comment_template t
     WHERE t.author_id = actor.user_id AND t.institution_id = actor.institution_id
     ORDER BY t.created_at, t.id;
END
$$;

-- The author replaces text, kind, label and category of an entry; the creation time stays.
CREATE FUNCTION collaboration.update_comment_template(p_template_id uuid, p_body text, p_kind text, p_label text, p_category text)
RETURNS void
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
  IF NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(p_kind IN ('must', 'sugg', 'q', 'praise'), false)
     OR NOT coalesce(p_label IS NULL OR (char_length(p_label) BETWEEN 1 AND 40
                                         AND p_label !~ '[[:cntrl:]]' AND btrim(p_label) <> ''), false)
     OR NOT coalesce(p_category IS NULL OR p_category IN ('structure', 'citation', 'language', 'content'), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE collaboration.comment_template t
     SET kind = p_kind, body = p_body, label = p_label, category = p_category
   WHERE t.id = p_template_id AND t.author_id = actor.user_id AND t.institution_id = actor.institution_id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.create_comment_template(text, text, text, text),
  collaboration.list_comment_templates(),
  collaboration.update_comment_template(uuid, text, text, text, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_comment_template(text, text, text, text),
  collaboration.list_comment_templates(),
  collaboration.update_comment_template(uuid, text, text, text, text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.update_comment_template(uuid, text, text, text, text);
DROP FUNCTION collaboration.list_comment_templates();
CREATE FUNCTION collaboration.list_comment_templates()
RETURNS TABLE (template_id uuid, kind text, body text, created_at timestamptz, label text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  RETURN QUERY
    SELECT t.id, t.kind, t.body, t.created_at, t.label
      FROM collaboration.comment_template t
     WHERE t.author_id = actor.user_id AND t.institution_id = actor.institution_id
     ORDER BY t.created_at, t.id;
END
$$;
REVOKE ALL ON FUNCTION collaboration.list_comment_templates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_comment_templates() TO ductus_app;
DROP FUNCTION collaboration.create_comment_template(text, text, text, text);
ALTER TABLE collaboration.comment_template DROP COLUMN category;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
