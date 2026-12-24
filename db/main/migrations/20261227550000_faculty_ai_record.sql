-- FAK-10-SRV, part 1 (attack plan Ductus#2086; owner decisions D-340 and D-341 of 24. 12. 2026.): what
-- a faculty itself prescribes or recommends about the use of AI in students' works, with its source. An
-- administrator copies it from the faculty's own document. The faculties differ in everything (a scale or
-- none, what holds when the teacher says nothing, the declaration), so Ductura proposes no value and a
-- faculty without a record has none.
--
--   institution.faculty_ai_record        one version per row, for a unit that is known; never changed
--   institution.faculty_ai_record_check  when somebody compared a version with its source, and who. A
--                                        table of its own: a new check is no new version, and the date
--                                        is no part of what a student confirms (plan 4.9)
--   institution.assignment_version.faculty_ai_record_id
--                                        the version in force when that version of the assignment was
--                                        published. Unlike faculty_rule_version (20261220630000) each
--                                        new version takes the current record and does not copy the
--                                        earlier one: the student confirms a new version anyway (4.3)
--   institution.admin_faculty_ai_records()              the latest version of every unit of the caller
--   institution.admin_publish_faculty_ai_record(...)    writes the next one. ZD409 when somebody else
--                                        has published since; ZD422 not a record or not a unit
--   institution.admin_check_faculty_ai_record(...)      the source was compared again, the text is the same
--
-- The content is a list of the documents and a list of items. Every item names its document and the
-- article, point or chapter in it, and says for itself whether it binds ("required") or not
-- ("recommended"), because one document has both. 'quote' marks the faculty's own words. Levels are the
-- faculty's: an item may name one only when the record defines it. The body and the date of a document
-- are there always, NULL where the document does not state them.
--
-- The record is a text and switches nothing: what an assignment allows stays in its own fields.
-- A course that no known faculty runs and a mentorship have no record; no faculty is guessed (3.3).
-- Assignments published before this migration stay without one (4.8).
--
-- All: ZD401 without a session, ZD403 for anyone who is not a confirmed administrator. No route calls
-- them yet, and the forbidden terms are checked there: a word of that list may stand only in a quote.
-- app.institution_exit_sources() gains the two tables.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- One paragraph as it is read: no control or invisible character, no mark of direction, no markup, no
-- space but the ordinary one, none at the ends. The characters are those of institution.is_plain_label.
CREATE FUNCTION institution.is_plain_paragraph(p_text text, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(length(p_text) BETWEEN 1 AND p_max AND p_text = btrim(p_text)
    AND p_text !~ '[<>\x0001-\x001F\x007F-\x009F\x00A0\x00AD\x034F\x061C\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180E\x2000-\x200F\x2028-\x202F\x205F-\x206F\x2800\x3000\x3164\xFE00-\xFE0F\xFEFF\xFFA0\xFFF9-\xFFFB\U000E0000-\U000E0FFF]', false)
$$;

CREATE FUNCTION institution.is_faculty_ai_record(p_content jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  d jsonb;
  i jsonb;
  v_levels integer[] := '{}';
  v_documents integer;
BEGIN
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' OR p_content - '{documents,items}'::text[] <> '{}'
     OR jsonb_typeof(p_content -> 'documents') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_content -> 'items') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  v_documents := jsonb_array_length(p_content -> 'documents');
  IF v_documents NOT BETWEEN 1 AND 5 OR jsonb_array_length(p_content -> 'items') NOT BETWEEN 1 AND 100 THEN
    RETURN false;
  END IF;

  FOR d IN SELECT value FROM jsonb_array_elements(p_content -> 'documents') LOOP
    IF jsonb_typeof(d) <> 'object' OR NOT d ?& '{name,body,dated,url}' OR d - '{name,body,dated,url}'::text[] <> '{}'
       OR EXISTS (SELECT 1 FROM jsonb_each(d) f WHERE jsonb_typeof(f.value) NOT IN ('string', 'null'))
       OR NOT institution.is_plain_paragraph(d ->> 'name', 300)
       OR NOT (d ->> 'body' IS NULL OR institution.is_plain_paragraph(d ->> 'body', 200))
       OR NOT coalesce(length(d ->> 'url') <= 2048 AND d ->> 'url' ~ '^https://[a-z0-9-]+(\.[a-z0-9-]+)+(/[!-;=?-~]*)?$', false) THEN
      RETURN false;
    END IF;
    IF d ->> 'dated' IS NOT NULL THEN
      IF d ->> 'dated' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RETURN false;
      END IF;
      PERFORM make_date(split_part(d ->> 'dated', '-', 1)::integer, split_part(d ->> 'dated', '-', 2)::integer,
                        split_part(d ->> 'dated', '-', 3)::integer);
    END IF;
  END LOOP;

  FOR i IN SELECT value FROM jsonb_array_elements(p_content -> 'items') LOOP
    IF jsonb_typeof(i) <> 'object'
       OR NOT i ?& '{topic,applies,force,quote,level,heading,text,document,place}'
       OR i - '{topic,applies,force,quote,level,heading,text,document,place}'::text[] <> '{}'
       OR EXISTS (SELECT 1 FROM jsonb_each(i) f WHERE jsonb_typeof(f.value) <> ALL (CASE f.key
            WHEN 'quote' THEN ARRAY['boolean'] WHEN 'document' THEN ARRAY['number']
            WHEN 'level' THEN ARRAY['number', 'null'] WHEN 'heading' THEN ARRAY['string', 'null']
            ELSE ARRAY['string'] END))
       OR i ->> 'topic' NOT IN ('level', 'allowed', 'not_allowed', 'default', 'declaration', 'approval', 'precedence',
                                'personal_data', 'accessibility', 'earlier_works', 'other')
       OR i ->> 'applies' NOT IN ('all', 'course', 'assessment', 'thesis')
       OR i ->> 'force' NOT IN ('required', 'recommended')
       OR NOT institution.is_plain_paragraph(i ->> 'text', 2000)
       OR NOT institution.is_plain_paragraph(i ->> 'place', 100)
       OR NOT (i ->> 'heading' IS NULL OR institution.is_plain_paragraph(i ->> 'heading', 200))
       OR (i ->> 'document')::numeric <> ALL (ARRAY(SELECT n FROM generate_series(0, v_documents - 1) n)) THEN
      RETURN false;
    END IF;
    IF i ->> 'topic' = 'level' THEN
      IF i ->> 'level' IS NULL OR i ->> 'level' !~ '^[0-9]$' OR i ->> 'heading' IS NULL
         OR (i ->> 'level')::integer = ANY (v_levels) THEN
        RETURN false;
      END IF;
      v_levels := v_levels || (i ->> 'level')::integer;
    END IF;
  END LOOP;
  RETURN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_content -> 'items') x
                      WHERE x ->> 'level' IS NOT NULL AND (x ->> 'level')::numeric <> ALL (v_levels));
-- A number or a day that does not exist.
EXCEPTION WHEN data_exception THEN
  RETURN false;
END
$$;

CREATE TABLE institution.faculty_ai_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  unit_id text NOT NULL REFERENCES institution.faculty_unit (id),
  version_no integer NOT NULL CHECK (version_no >= 1),
  content jsonb NOT NULL CHECK (institution.is_faculty_ai_record(content)),
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL,
  UNIQUE (institution_id, unit_id, version_no),
  UNIQUE (id, institution_id),
  FOREIGN KEY (published_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX faculty_ai_record_by_idx ON institution.faculty_ai_record (published_by, institution_id);

CREATE TABLE institution.faculty_ai_record_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  checked_by uuid NOT NULL,
  checked_at timestamptz NOT NULL,
  FOREIGN KEY (record_id, institution_id) REFERENCES institution.faculty_ai_record (id, institution_id),
  FOREIGN KEY (checked_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX faculty_ai_record_check_record_idx ON institution.faculty_ai_record_check (record_id, institution_id, checked_at);
CREATE INDEX faculty_ai_record_check_by_idx ON institution.faculty_ai_record_check (checked_by, institution_id);

CREATE TRIGGER faculty_ai_record_append_only BEFORE UPDATE OR DELETE ON institution.faculty_ai_record
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER faculty_ai_record_no_truncate BEFORE TRUNCATE ON institution.faculty_ai_record
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER faculty_ai_record_check_append_only BEFORE UPDATE OR DELETE ON institution.faculty_ai_record_check
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER faculty_ai_record_check_no_truncate BEFORE TRUNCATE ON institution.faculty_ai_record_check
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE institution.faculty_ai_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_ai_record FORCE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_ai_record_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_ai_record_check FORCE ROW LEVEL SECURITY;
CREATE POLICY faculty_ai_record_owner ON institution.faculty_ai_record
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE POLICY faculty_ai_record_check_owner ON institution.faculty_ai_record_check
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.faculty_ai_record, institution.faculty_ai_record_check FROM PUBLIC, ductus_app;

-- A definer that sets the column whatever the caller sent. After assignment_version_institution_fill,
-- in the order of the names.
ALTER TABLE institution.assignment_version ADD COLUMN faculty_ai_record_id uuid;
-- The column is new and NULL in every row, so there is nothing to validate later.
-- squawk-ignore adding-foreign-key-constraint, constraint-missing-not-valid
ALTER TABLE institution.assignment_version ADD CONSTRAINT assignment_version_faculty_ai_record_fkey
  FOREIGN KEY (faculty_ai_record_id, institution_id) REFERENCES institution.faculty_ai_record (id, institution_id);
CREATE FUNCTION institution.link_assignment_ai_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  NEW.faculty_ai_record_id := (
    SELECT r.id
      FROM institution.assignment a
      JOIN institution.course c ON c.id = a.course_id AND c.institution_id = a.institution_id
      JOIN institution.faculty_ai_record r ON r.institution_id = c.institution_id AND r.unit_id = c.unit_id
     WHERE a.id = NEW.assignment_id AND a.institution_id = NEW.institution_id
     ORDER BY r.version_no DESC LIMIT 1);
  RETURN NEW;
END
$$;
CREATE TRIGGER assignment_version_link_ai_record BEFORE INSERT ON institution.assignment_version
  FOR EACH ROW EXECUTE FUNCTION institution.link_assignment_ai_record();

-- The units, their order and the refusals are those of institution.admin_rhythm_units(), without the
-- rest: no faculty runs it, so it has no record. version_no is NULL where nothing is published.
CREATE FUNCTION institution.admin_faculty_ai_records()
RETURNS TABLE (unit_id text, unit_name text, version_no integer, content jsonb, published_by_name text,
               published_at timestamptz, checked_by_name text, checked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.unit_id, u.unit_name, r.version_no, r.content,
         CASE WHEN p.user_id IS NOT NULL THEN p.given_name || ' ' || p.family_name END, r.published_at,
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, k.checked_at
    FROM institution.admin_rhythm_units() WITH ORDINALITY u (unit_id, unit_name, enabled, by_name, at, place)
    CROSS JOIN app.current_actor() a
    LEFT JOIN LATERAL (
      SELECT x.* FROM institution.faculty_ai_record x
       WHERE x.institution_id = a.institution_id AND x.unit_id = u.unit_id
       ORDER BY x.version_no DESC LIMIT 1) r ON true
    LEFT JOIN LATERAL (
      SELECT x.checked_by, x.checked_at FROM institution.faculty_ai_record_check x
       WHERE x.record_id = r.id ORDER BY x.checked_at DESC, x.id LIMIT 1) k ON true
    LEFT JOIN identity.person_name p ON p.user_id = r.published_by AND p.institution_id = a.institution_id
    LEFT JOIN identity.person_name n ON n.user_id = k.checked_by AND n.institution_id = a.institution_id
   WHERE u.unit_id IS NOT NULL
   ORDER BY u.place
$$;

-- What both writes do first: the role, held to the end, then the unit, then the turn. One writer at a
-- time per institution. The latest version of the unit, or no row. Only the two functions below call it.
CREATE FUNCTION institution.lock_faculty_ai_record(p_unit_id text) RETURNS SETOF institution.faculty_ai_record
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF NOT EXISTS (SELECT 1 FROM institution.admin_rhythm_units() u WHERE u.unit_id = p_unit_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('faculty_ai_record:' || actor.institution_id::text, 0));
  RETURN QUERY SELECT r.* FROM institution.faculty_ai_record r
    WHERE r.institution_id = actor.institution_id AND r.unit_id = p_unit_id ORDER BY r.version_no DESC LIMIT 1;
END
$$;

-- p_expected: the version the administrator saw, 0 for none. Publishing is a check of the source too.
CREATE FUNCTION institution.admin_publish_faculty_ai_record(p_unit_id text, p_expected integer, p_content jsonb)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_last institution.faculty_ai_record;
  v_now timestamptz;
  v_id uuid;
BEGIN
  SELECT * INTO v_last FROM institution.lock_faculty_ai_record(p_unit_id);
  SELECT * INTO actor FROM institution.require_actor();
  v_now := pg_catalog.clock_timestamp();
  IF p_expected IS NULL OR NOT institution.is_faculty_ai_record(p_content)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_content -> 'documents') d
                 WHERE (d ->> 'dated')::date > (v_now AT TIME ZONE 'Europe/Zagreb')::date) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The same request again, after a lost answer.
  IF v_last.version_no = p_expected + 1 AND v_last.content = p_content AND v_last.published_by = actor.user_id THEN
    RETURN v_last.version_no;
  END IF;
  IF coalesce(v_last.version_no, 0) <> p_expected THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The same text is no new version: every new one is confirmed again by the students.
  IF v_last.content = p_content THEN
    RETURN v_last.version_no;
  END IF;
  INSERT INTO institution.faculty_ai_record (institution_id, unit_id, version_no, content, published_by, published_at)
  VALUES (actor.institution_id, p_unit_id, p_expected + 1, p_content, actor.user_id, v_now)
  RETURNING id INTO v_id;
  INSERT INTO institution.faculty_ai_record_check (record_id, institution_id, checked_by, checked_at)
  VALUES (v_id, actor.institution_id, actor.user_id, v_now);
  RETURN p_expected + 1;
END
$$;

CREATE FUNCTION institution.admin_check_faculty_ai_record(p_unit_id text, p_version integer) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_last institution.faculty_ai_record;
  v_now timestamptz;
BEGIN
  SELECT * INTO v_last FROM institution.lock_faculty_ai_record(p_unit_id);
  SELECT * INTO actor FROM institution.require_actor();
  IF v_last.version_no IS DISTINCT FROM p_version OR p_version IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  v_now := pg_catalog.clock_timestamp();
  INSERT INTO institution.faculty_ai_record_check (record_id, institution_id, checked_by, checked_at)
  VALUES (v_last.id, actor.institution_id, actor.user_id, v_now);
  RETURN v_now;
END
$$;

REVOKE ALL ON FUNCTION institution.is_plain_paragraph(text, integer), institution.is_faculty_ai_record(jsonb),
  institution.link_assignment_ai_record(), institution.admin_faculty_ai_records(),
  institution.lock_faculty_ai_record(text), institution.admin_publish_faculty_ai_record(text, integer, jsonb),
  institution.admin_check_faculty_ai_record(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_faculty_ai_records(),
  institution.admin_publish_faculty_ai_record(text, integer, jsonb),
  institution.admin_check_faculty_ai_record(text, integer) TO ductus_app;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''institution.faculty_work_rule'', 10, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'FAK-10-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.faculty_ai_record'', 10, ''{}''::text[]),' || E'\n'
    || '    (''institution.faculty_ai_record_check'', 10, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.faculty_ai_record'', 10, ''{}''::text[]),' || E'\n'
    || '    (''institution.faculty_ai_record_check'', 10, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION institution.admin_check_faculty_ai_record(text, integer);
DROP FUNCTION institution.admin_publish_faculty_ai_record(text, integer, jsonb);
DROP FUNCTION institution.lock_faculty_ai_record(text);
DROP FUNCTION institution.admin_faculty_ai_records();
DROP TRIGGER assignment_version_link_ai_record ON institution.assignment_version;
DROP FUNCTION institution.link_assignment_ai_record();
ALTER TABLE institution.assignment_version DROP COLUMN faculty_ai_record_id;
DROP TABLE institution.faculty_ai_record_check;
DROP TABLE institution.faculty_ai_record;
DROP FUNCTION institution.is_faculty_ai_record(jsonb);
DROP FUNCTION institution.is_plain_paragraph(text, integer);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
