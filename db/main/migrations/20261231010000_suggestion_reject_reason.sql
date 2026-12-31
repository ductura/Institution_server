-- migrate:up
-- E27, 5-M11: the student owner may say why a suggestion is rejected, and
-- both sides read it with the rejected suggestion. The reason belongs to the
-- suggestion alone: the work, its evidence and the live state do not change.
-- list_suggestions and decide_suggestion stay as they are for the server
-- version that runs while this migration is applied.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- One line, as a suggestion's text, but at most 300 characters and not blank.
CREATE FUNCTION collaboration.is_suggestion_reject_reason(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT collaboration.is_suggestion_text(p_text)
    AND char_length(p_text) <= 300 AND p_text ~ '[^[:space:]]'
$$;

-- Nullable without a default, so no rewrite; existing rows are checked by the
-- next migration, outside the lock this one takes.
ALTER TABLE collaboration.suggestion ADD COLUMN reject_reason text;
ALTER TABLE collaboration.suggestion ADD CONSTRAINT suggestion_reject_reason_check CHECK (
  reject_reason IS NULL
  OR (state = 'rejected' AND collaboration.is_suggestion_reject_reason(reject_reason))
) NOT VALID;

-- decide_suggestion decides who may, once and on a work not yet submitted
-- (ZD401, ZD404, ZD403, ZD409, in that order), then the reason is checked: an
-- invalid one is ZD422 and rolls the decision back with it.
CREATE FUNCTION collaboration.reject_suggestion(p_suggestion_id uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM collaboration.decide_suggestion(p_suggestion_id, 'reject');
  IF p_reason IS NULL THEN
    RETURN;
  END IF;
  -- Checked before the table constraint, whose error would quote the row.
  IF NOT collaboration.is_suggestion_reject_reason(p_reason) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE collaboration.suggestion s SET reject_reason = p_reason WHERE s.id = p_suggestion_id;
END
$$;

-- The rows of list_suggestions, which decides the relation, with the reason;
-- the same for the student owner and every teacher of the work.
CREATE FUNCTION collaboration.list_suggestions_v2(p_document_id text)
RETURNS TABLE (
  suggestion_id uuid, anchor jsonb, text text, state text, is_own boolean, base_hash text,
  created_window timestamptz, decided_window timestamptz, reject_reason text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.suggestion_id, l.anchor, l.text, l.state, l.is_own, l.base_hash,
         l.created_window, l.decided_window, s.reject_reason
    FROM collaboration.list_suggestions(p_document_id) l
    JOIN collaboration.suggestion s ON s.id = l.suggestion_id
   ORDER BY s.seq
$$;

REVOKE ALL ON FUNCTION
  collaboration.reject_suggestion(uuid, text),
  collaboration.list_suggestions_v2(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.reject_suggestion(uuid, text),
  collaboration.list_suggestions_v2(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_suggestions_v2(text);
DROP FUNCTION collaboration.reject_suggestion(uuid, text);
ALTER TABLE collaboration.suggestion DROP CONSTRAINT suggestion_reject_reason_check;
ALTER TABLE collaboration.suggestion DROP COLUMN reject_reason;
DROP FUNCTION collaboration.is_suggestion_reject_reason(text);
RESET ROLE;
