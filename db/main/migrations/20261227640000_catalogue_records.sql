-- HR-2 (D-340; plan ductura/.github docs/plan/HRCAK-PRETRAGA.md, attack plan Ductus#2085): Ductura's
-- own list of the public records of two catalogues, Hrcak (articles) and Dabar (theses and other works
-- of the repositories), one row per record. One list serves the search in the editor, the check that a
-- source exists and the similarity check, so no catalogue is read twice. It is shared by every
-- institution and names no user of Ductura and no institution of it: who may search is decided
-- elsewhere (HR-4).
--
-- A schema of its own, because the list is not data of an institution and goes whole if the DPIA
-- ends negatively (3.6).
--
--   catalogue.record                              the record as its catalogue gives it. No abstract,
--                                                 keywords, rights text or file (5.8)
--   app.worker_store_catalogue_records(j)         stores one page, whole or not at all (4.6), and
--                                                 returns how many records it held. ZD422 for a page
--                                                 not in this shape; the refusal repeats nothing of it
--   app.worker_remove_catalogue_records(c, ids)   removes the records a catalogue has withdrawn (6.6)
--   app.worker_clear_catalogue_records(c)         empties the list of one catalogue
--
-- Only ductus_worker executes them; nobody reads the table yet. Nothing calls them yet either: the
-- similarity service reads the catalogues, taking its records over is HR-3, and it stays off until the
-- DPIA is done. Leaving out a record at an author's request (7.8) comes with HR-3.
--
-- What a record does not have is NULL; nothing is filled in (5.5). The longest texts, 1000
-- characters, and 50 authors are those of Source in server/contracts/routes/source-lookup.ts; the
-- worker shortens or leaves out what is longer before it calls (5.7).
-- migrate:up
SET LOCAL ROLE ductus_migrator;
CREATE SCHEMA catalogue;
GRANT USAGE ON SCHEMA catalogue TO ductus_identity;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA catalogue, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- One line that is shown as it is stored: no control characters and none that turn the direction of
-- the text or are invisible (the classes of institution.is_plain_label), no space at either end.
-- Markup is text like any other (5.2).
CREATE FUNCTION catalogue.is_text(p_text text, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(length(p_text) BETWEEN 1 AND p_max AND p_text !~ '^\s|\s$'
     AND p_text !~ '[\x0001-\x001F\x007F-\x009F\x00AD\x034F\x061C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\U000E0000-\U000E007F]',
     false)
$$;

-- 1 to 10 titles {"text": …, "language": "hr"}; without "language" when the catalogue names none, and
-- never two in the same language (5.6).
CREATE FUNCTION catalogue.is_titles(p_titles jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_titles) IS DISTINCT FROM 'array' THEN false
    ELSE jsonb_array_length(p_titles) BETWEEN 1 AND 10
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_titles) t
        WHERE jsonb_typeof(t) <> 'object' OR t - 'text' - 'language' <> '{}'::jsonb
           OR jsonb_typeof(t -> 'text') IS DISTINCT FROM 'string' OR NOT catalogue.is_text(t ->> 'text', 1000)
           OR (t ? 'language' AND (jsonb_typeof(t -> 'language') <> 'string' OR t ->> 'language' !~ '^[a-z]{2,3}$')))
     AND (SELECT count(*) = count(DISTINCT coalesce(t ->> 'language', '')) FROM jsonb_array_elements(p_titles) t)
  END
$$;

CREATE FUNCTION catalogue.is_authors(p_authors text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT cardinality(p_authors) <= 50 AND coalesce(array_ndims(p_authors), 1) = 1
     AND NOT EXISTS (SELECT 1 FROM unnest(p_authors) a WHERE NOT catalogue.is_text(a, 1000))
$$;

CREATE TABLE catalogue.record (
  catalogue text NOT NULL CHECK (catalogue IN ('hrcak', 'dabar')),
  -- Hrcak: the number in https://hrcak.srce.hr/<number>. Dabar: what follows "oai:dabar.srce.hr:", the
  -- repository and the number of the object in it. An address is built, never stored (5.3).
  record_id text NOT NULL,
  -- The narrowest kind the catalogue names. A review is an article; a data set is 'other'.
  kind text NOT NULL CHECK (kind IN ('article', 'conference_paper', 'book_chapter', 'book', 'bachelor_thesis',
                                     'master_thesis', 'specialist_thesis', 'doctoral_thesis', 'other')),
  titles jsonb NOT NULL CHECK (catalogue.is_titles(titles)),
  -- As the catalogue writes them, in its order; empty when it names none.
  authors text[] NOT NULL CHECK (catalogue.is_authors(authors)),
  year integer CHECK (year BETWEEN 1000 AND 9999),
  journal text CHECK (journal IS NULL OR catalogue.is_text(journal, 1000)),
  issn text CHECK (issn ~ '^[0-9]{4}-[0-9]{3}[0-9X]$'),
  volume text CHECK (volume IS NULL OR catalogue.is_text(volume, 1000)),
  issue text CHECK (issue IS NULL OR catalogue.is_text(issue, 1000)),
  -- As Dabar writes it, uneven in language and form: shown, never a key to an institution.
  publisher text CHECK (publisher IS NULL OR catalogue.is_text(publisher, 1000)),
  doi text CHECK (doi IS NULL OR (catalogue.is_text(doi, 512) AND doi ~ '^10\.[0-9]{4,9}/\S+$')),
  -- The lasting address of a work in Dabar is https://urn.nsk.hr/<urn>; a few records have none.
  urn text CHECK (urn ~ '^urn:nbn:hr:[0-9]{1,10}:[0-9]{1,10}$'),
  -- Only a licence the record names. Open access is not a licence, and what is missing or unclear is
  -- NULL. Whether a text may be compared is decided by the similarity service, not by this list.
  licence text CHECK (licence IN ('cc0', 'public_domain', 'cc_by', 'cc_by_sa', 'cc_by_nc', 'cc_by_nd', 'cc_by_nc_sa',
                                  'cc_by_nc_nd', 'in_copyright')),
  licence_version text CHECK (licence_version ~ '^[1-9]\.[0-9]$'),
  access text CHECK (access IN ('open', 'restricted', 'embargoed', 'closed')),
  -- The day the catalogue gives for the last change of the record.
  changed_on date NOT NULL CHECK (isfinite(changed_on)),
  -- When Ductura last received the record, changed or not.
  received_at timestamptz NOT NULL,
  PRIMARY KEY (catalogue, record_id),
  CONSTRAINT record_id_of_catalogue CHECK (CASE catalogue
    WHEN 'hrcak' THEN record_id ~ '^[1-9][0-9]{0,9}$'
    ELSE length(record_id) <= 64 AND record_id ~ '^[a-z0-9]+_[0-9]+$' END),
  CONSTRAINT record_version_of_licence CHECK (licence_version IS NULL OR (licence IS NOT NULL AND licence ~ '^cc'))
);
ALTER TABLE catalogue.record ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalogue.record FORCE ROW LEVEL SECURITY;
CREATE POLICY record_owner ON catalogue.record TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON catalogue.record FROM PUBLIC, ductus_app, ductus_worker;

-- A record that comes again keeps one row with the newer data (6.5): an older copy only shows that
-- it is still there. The key order is fixed, so two pages with the same records do not deadlock.
CREATE FUNCTION app.worker_store_catalogue_records(p_records jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_stored integer;
BEGIN
  IF jsonb_typeof(p_records) IS DISTINCT FROM 'array' OR jsonb_array_length(p_records) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Exactly these keys, each of its own type: a new field of the source is never stored unseen.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_records) r
     WHERE jsonb_typeof(r) <> 'object'
        OR EXISTS (
          SELECT 1
            FROM (VALUES ('catalogue', 'string', true), ('record_id', 'string', true), ('kind', 'string', true),
                         ('titles', 'array', true), ('authors', 'array', true), ('changed_on', 'string', true),
                         ('year', 'number', false), ('journal', 'string', false), ('issn', 'string', false),
                         ('volume', 'string', false), ('issue', 'string', false), ('publisher', 'string', false),
                         ('doi', 'string', false), ('urn', 'string', false), ('licence', 'string', false),
                         ('licence_version', 'string', false), ('access', 'string', false)) k (name, type, required)
            FULL JOIN jsonb_each(CASE jsonb_typeof(r) WHEN 'object' THEN r ELSE '{}'::jsonb END) f ON f.key = k.name
           WHERE k.name IS NULL OR (f.key IS NULL AND k.required) OR jsonb_typeof(f.value) <> k.type)
        OR r ->> 'changed_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(r -> 'authors') WHEN 'array' THEN r -> 'authors'
                                                       ELSE '[]'::jsonb END) a WHERE jsonb_typeof(a) <> 'string')
        OR r ->> 'year' !~ '^[0-9]{4}$'
  ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    -- A day in the future would keep every later copy out; one day is left for the time zones.
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_records) r WHERE (r ->> 'changed_on')::date > (v_now AT TIME ZONE 'UTC')::date + 1) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    -- Of two copies on one page the newer holds, of two of the same day the later.
    INSERT INTO catalogue.record AS o
    SELECT DISTINCT ON (n.catalogue, n.record_id) n.*
      FROM jsonb_array_elements(p_records) WITH ORDINALITY e (r, place)
     CROSS JOIN LATERAL jsonb_populate_record(NULL::catalogue.record, e.r || jsonb_build_object('received_at', v_now)) n
     ORDER BY n.catalogue, n.record_id, n.changed_on DESC, e.place DESC
    ON CONFLICT (catalogue, record_id) DO UPDATE
       SET (kind, titles, authors, year, journal, issn, volume, issue, publisher, doi, urn, licence, licence_version, access, changed_on)
         = (EXCLUDED.kind, EXCLUDED.titles, EXCLUDED.authors, EXCLUDED.year, EXCLUDED.journal, EXCLUDED.issn, EXCLUDED.volume,
            EXCLUDED.issue, EXCLUDED.publisher, EXCLUDED.doi, EXCLUDED.urn, EXCLUDED.licence, EXCLUDED.licence_version,
            EXCLUDED.access, EXCLUDED.changed_on)
     WHERE EXCLUDED.changed_on >= o.changed_on;
    -- The rows are locked by now, also those an older copy left as they were.
    UPDATE catalogue.record o SET received_at = v_now
      FROM (SELECT DISTINCT r ->> 'catalogue' AS catalogue, r ->> 'record_id' AS record_id FROM jsonb_array_elements(p_records) r) k
     WHERE (o.catalogue, o.record_id) = (k.catalogue, k.record_id);
    GET DIAGNOSTICS v_stored = ROW_COUNT;
  EXCEPTION
    -- PostgreSQL's own message would repeat the row, with the names in it, into the log of the caller.
    WHEN integrity_constraint_violation OR data_exception THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  RETURN v_stored;
END
$$;

CREATE FUNCTION app.worker_remove_catalogue_records(p_catalogue text, p_record_ids text[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_removed integer;
BEGIN
  IF p_catalogue IS NULL OR p_catalogue NOT IN ('hrcak', 'dabar') OR coalesce(cardinality(p_record_ids), 0) NOT BETWEEN 1 AND 100
     OR array_ndims(p_record_ids) <> 1 OR EXISTS (SELECT 1 FROM unnest(p_record_ids) i WHERE i IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Locked in the order of the store.
  PERFORM 1 FROM catalogue.record r WHERE r.catalogue = p_catalogue AND r.record_id = ANY (p_record_ids)
    ORDER BY r.catalogue, r.record_id FOR UPDATE;
  DELETE FROM catalogue.record r WHERE r.catalogue = p_catalogue AND r.record_id = ANY (p_record_ids);
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed;
END
$$;

CREATE FUNCTION app.worker_clear_catalogue_records(p_catalogue text) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_removed bigint;
BEGIN
  IF p_catalogue IS NULL OR p_catalogue NOT IN ('hrcak', 'dabar') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A page being stored ends first, and none is stored until the list is empty.
  LOCK TABLE catalogue.record IN EXCLUSIVE MODE;
  DELETE FROM catalogue.record r WHERE r.catalogue = p_catalogue;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed;
END
$$;

REVOKE ALL ON FUNCTION catalogue.is_text(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION catalogue.is_titles(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION catalogue.is_authors(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_store_catalogue_records(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_remove_catalogue_records(text, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_clear_catalogue_records(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_store_catalogue_records(jsonb) TO ductus_worker;
GRANT EXECUTE ON FUNCTION app.worker_remove_catalogue_records(text, text[]) TO ductus_worker;
GRANT EXECUTE ON FUNCTION app.worker_clear_catalogue_records(text) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA catalogue, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_clear_catalogue_records(text);
DROP FUNCTION app.worker_remove_catalogue_records(text, text[]);
DROP FUNCTION app.worker_store_catalogue_records(jsonb);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
DROP SCHEMA catalogue CASCADE;
