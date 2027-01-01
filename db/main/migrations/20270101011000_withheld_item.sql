-- migrate:up
-- R-152: the record of what is not shown in a procedure. While a legal hold
-- (20261209110000) stands, an administrator of the institution records that
-- an item of the case is withheld: its kind, its date and the basis of the
-- withholding. The item itself, its text and any description are never
-- stored: the kind and the basis are closed lists, and there is no column for
-- free text. Whether a basis applies is the institution's decision, not
-- Ductura's.
--
--   evidence.withheld_item        the records; append-only, forced RLS with
--                                 only the owner's policy, no privilege for
--                                 any other role
--   app.withheld_item_append      private steps, without an access check,
--   app.withheld_items_of         executable only by ductus_identity; the
--                                 institution and the actor come from the
--                                 session (033, U1)
--   app.record_withheld_item      the administrator's RPCs, executable by
--   app.withheld_items            ductus_app
--
-- evidence.legal_hold gains a unique key over (id, institution_id), so that a
-- record can only name a hold of its own institution (033, U1).
--
-- app.institution_exit_sources() gains the table (class 28, as the holds), and
-- the nightly check of the append-only triggers
-- (evidence.owner_separation_problems) expects its two.
--
-- Errors carry no input: ZD401 no session, ZD403 not an administrator of the
-- institution, ZD404 no such hold in the institution, ZD409 hold already
-- released or the request key with other content, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- The key a withheld item carries the institution of its hold with. The table holds
-- a few rows per institution (administrator entries), so the lock is short.
-- squawk-ignore disallowed-unique-constraint, constraint-missing-not-valid
ALTER TABLE evidence.legal_hold ADD CONSTRAINT legal_hold_id_institution_key UNIQUE (id, institution_id);

-- recorded_by carries no foreign key, as evidence.legal_hold.placed_by.
CREATE TABLE evidence.withheld_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  hold_id uuid NOT NULL,
  item_type text NOT NULL
    CHECK (item_type IN ('private_note', 'adjustment_reason', 'other_student_material', 'other')),
  basis text NOT NULL
    CHECK (basis IN ('student_privacy', 'other_person_rights', 'professional_secrecy', 'legal_provision',
                     'institution_rule')),
  item_date date NOT NULL CHECK (item_date BETWEEN DATE '2000-01-01' AND DATE '2999-12-31'),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL,
  FOREIGN KEY (hold_id, institution_id) REFERENCES evidence.legal_hold (id, institution_id)
);
CREATE INDEX withheld_item_hold_idx ON evidence.withheld_item (hold_id, recorded_at, id);
ALTER TABLE evidence.withheld_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.withheld_item FORCE ROW LEVEL SECURITY;
CREATE POLICY withheld_item_owner ON evidence.withheld_item TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER withheld_item_append_only BEFORE UPDATE OR DELETE ON evidence.withheld_item
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER withheld_item_no_truncate BEFORE TRUNCATE ON evidence.withheld_item
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- Records one withheld item; the hold is locked, so a release cannot pass by.
CREATE FUNCTION app.withheld_item_append(p_hold_id uuid, p_item_type text, p_basis text, p_item_date date)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_released timestamptz;
  v_id uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.institution_id IS NULL OR v_actor.user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT h.released_at INTO v_released FROM evidence.legal_hold h
   WHERE h.id = p_hold_id AND h.institution_id = v_actor.institution_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_released IS NOT NULL THEN
    RAISE EXCEPTION 'already released' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO evidence.withheld_item (institution_id, hold_id, item_type, basis, item_date, recorded_by, recorded_at)
  VALUES (v_actor.institution_id, p_hold_id, p_item_type, p_basis, p_item_date, v_actor.user_id, now())
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- The withheld items of one hold of the actor's institution, oldest first,
-- also after the release of the hold.
CREATE FUNCTION app.withheld_items_of(p_hold_id uuid)
RETURNS TABLE (item_id uuid, item_type text, basis text, item_date date, recorded_by uuid, recorded_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_institution uuid;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF NOT EXISTS (SELECT 1 FROM evidence.legal_hold h
                  WHERE h.id = p_hold_id AND h.institution_id = v_institution) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT w.id, w.item_type, w.basis, w.item_date, w.recorded_by, w.recorded_at
      FROM evidence.withheld_item w
     WHERE w.hold_id = p_hold_id AND w.institution_id = v_institution
     ORDER BY w.recorded_at, w.id;
END
$$;

REVOKE ALL ON FUNCTION app.withheld_item_append(uuid, text, text, date), app.withheld_items_of(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.withheld_item_append(uuid, text, text, date), app.withheld_items_of(uuid)
  TO ductus_identity;

-- The nightly check expects the two triggers; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '      (''submission'', ''evidence_submission_closes_package'', ''evidence.close_submitted_packages'', 5),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-152: owner_separation_problems does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '      (''withheld_item'', ''withheld_item_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''withheld_item'', ''withheld_item_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n'
    || v_line);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- One item per call. With a request key (20261227380000) a repeat answers the
-- same id and writes nothing; without one every call is a new record.
CREATE FUNCTION app.record_withheld_item(p_hold_id uuid, p_item_type text, p_basis text, p_item_date date,
  p_request_key uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'institution.withheld-items.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.require_legal_hold_admin();
  IF p_hold_id IS NULL
     OR p_item_type IS NULL
     OR p_item_type NOT IN ('private_note', 'adjustment_reason', 'other_student_material', 'other')
     OR p_basis IS NULL
     OR p_basis NOT IN ('student_privacy', 'other_person_rights', 'professional_secrecy', 'legal_provision',
                        'institution_rule')
     OR p_item_date IS NULL OR p_item_date < DATE '2000-01-01'
     OR p_item_date > (pg_catalog.now() AT TIME ZONE 'Europe/Zagreb')::date THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
      'hold', p_hold_id, 'itemType', p_item_type, 'basis', p_basis, 'itemDate', p_item_date));
    IF v_key.replayed THEN
      -- A role that ended while this waited must not learn from the key.
      PERFORM institution.require_legal_hold_admin();
      RETURN v_key.outcome_id;
    END IF;
  END IF;
  v_id := app.withheld_item_append(p_hold_id, p_item_type, p_basis, p_item_date);
  IF p_request_key IS NOT NULL THEN
    PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  END IF;
  RETURN v_id;
END
$$;

CREATE FUNCTION app.withheld_items(p_hold_id uuid)
RETURNS TABLE (item_id uuid, item_type text, basis text, item_date date, recorded_by uuid, recorded_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_legal_hold_admin();
  RETURN QUERY SELECT * FROM app.withheld_items_of(p_hold_id);
END
$$;

REVOKE ALL ON FUNCTION app.record_withheld_item(uuid, text, text, date, uuid), app.withheld_items(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_withheld_item(uuid, text, text, date, uuid), app.withheld_items(uuid)
  TO ductus_app;

-- The institution's exit package gains the new table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''evidence.legal_hold'', 28, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-152: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line || '    (''evidence.withheld_item'', 28, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.withheld_item'', 28, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.withheld_items(uuid);
DROP FUNCTION app.record_withheld_item(uuid, text, text, date, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure),
    '      (''withheld_item'', ''withheld_item_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''withheld_item'', ''withheld_item_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n', '');
END
$$;
DROP FUNCTION app.withheld_items_of(uuid);
DROP FUNCTION app.withheld_item_append(uuid, text, text, date);
DROP TABLE evidence.withheld_item;
ALTER TABLE evidence.legal_hold DROP CONSTRAINT legal_hold_id_institution_key;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
