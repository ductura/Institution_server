-- HR-2 (D-340; plan ductura/.github docs/plan/HRCAK-PRETRAGA.md, attack plan Ductus#2085): Ductura's
-- own list of the public records of articles on Hrcak, one row per article. It is shared by every
-- institution and names none, nor any student: who may search it is decided elsewhere (HR-4).
--
-- A schema of its own, because the list is not data of an institution and goes whole if the DPIA
-- ends negatively (3.6).
--
--   hrcak.record                         number, titles by language, authors, journal, ISSN, year,
--                                        volume, issue, DOI and the days of change and refresh.
--                                        No abstract, keywords, licence text or file (5.8)
--   app.worker_store_hrcak_records(j)    stores one page of the source, whole or not at all (4.6),
--                                        and returns how many articles it held. ZD422 for a page
--                                        that is not in this shape; the refusal repeats nothing of it
--   app.worker_clear_hrcak_records()     empties the list and returns how many rows it had
--
-- Only ductus_worker executes the two; nobody reads the table yet. Nothing calls them yet either:
-- the download with its switch is HR-3, and it stays off until the DPIA is done. Leaving out a
-- record at an author's request (7.8) and records that vanish from Hrcak (6.6) come with HR-3.
--
-- What a record does not have is NULL; nothing is filled in (5.5). The longest texts, 1000
-- characters, and 50 authors are those of the answer (docs/contracts/hrcak-search-v1.md); the
-- worker shortens or leaves out what is longer before it calls (5.7).
-- migrate:up
SET LOCAL ROLE ductus_migrator;
CREATE SCHEMA hrcak;
GRANT USAGE ON SCHEMA hrcak TO ductus_identity;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA hrcak, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- One line that is shown as it is stored: no control characters and none that turn the direction of
-- the text or are invisible (the classes of institution.is_plain_label), no space at either end.
-- Markup is text like any other (5.2).
CREATE FUNCTION hrcak.is_text(p_text text, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(length(p_text) BETWEEN 1 AND p_max AND p_text !~ '^\s|\s$'
     AND p_text !~ '[\x0001-\x001F\x007F-\x009F\x00AD\x034F\x061C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\U000E0000-\U000E007F]',
     false)
$$;

-- 1 to 10 titles {"text": …, "language": "hr"}; without "language" when Hrcak names none, and never
-- two in the same language (5.6).
CREATE FUNCTION hrcak.is_titles(p_titles jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_titles) IS DISTINCT FROM 'array' THEN false
    ELSE jsonb_array_length(p_titles) BETWEEN 1 AND 10
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_titles) t
        WHERE jsonb_typeof(t) <> 'object' OR t - 'text' - 'language' <> '{}'::jsonb
           OR jsonb_typeof(t -> 'text') IS DISTINCT FROM 'string' OR NOT hrcak.is_text(t ->> 'text', 1000)
           OR (t ? 'language' AND (jsonb_typeof(t -> 'language') <> 'string' OR t ->> 'language' !~ '^[a-z]{2,3}$')))
     AND (SELECT count(*) = count(DISTINCT coalesce(t ->> 'language', '')) FROM jsonb_array_elements(p_titles) t)
  END
$$;

CREATE FUNCTION hrcak.is_authors(p_authors text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT cardinality(p_authors) <= 50 AND coalesce(array_ndims(p_authors), 1) = 1
     AND NOT EXISTS (SELECT 1 FROM unnest(p_authors) a WHERE NOT hrcak.is_text(a, 1000))
$$;

CREATE TABLE hrcak.record (
  -- The number in https://hrcak.srce.hr/<number>; the address is built from it, never stored (5.3).
  number bigint PRIMARY KEY CHECK (number BETWEEN 1 AND 9999999999),
  titles jsonb NOT NULL CHECK (hrcak.is_titles(titles)),
  -- As Hrcak writes them, in its order; empty when it names none.
  authors text[] NOT NULL CHECK (hrcak.is_authors(authors)),
  journal text CHECK (journal IS NULL OR hrcak.is_text(journal, 1000)),
  issn text CHECK (issn ~ '^[0-9]{4}-[0-9]{3}[0-9X]$'),
  year integer CHECK (year BETWEEN 1000 AND 9999),
  volume text CHECK (volume IS NULL OR hrcak.is_text(volume, 1000)),
  issue text CHECK (issue IS NULL OR hrcak.is_text(issue, 1000)),
  doi text CHECK (doi IS NULL OR (hrcak.is_text(doi, 512) AND doi ~ '^10\.[0-9]{4,9}/\S+$')),
  -- The day Hrcak gives for the last change of the record.
  changed_on date NOT NULL CHECK (isfinite(changed_on)),
  -- When Ductura last received the record, changed or not.
  received_at timestamptz NOT NULL
);
ALTER TABLE hrcak.record ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrcak.record FORCE ROW LEVEL SECURITY;
CREATE POLICY record_owner ON hrcak.record TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON hrcak.record FROM PUBLIC, ductus_app, ductus_worker;

-- A record that comes again keeps one row with the newer data (6.5): an older copy only shows that
-- it is still there. The key order is fixed, so two pages with the same records do not deadlock.
CREATE FUNCTION app.worker_store_hrcak_records(p_records jsonb) RETURNS integer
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
            FROM (VALUES ('number', 'number', true), ('titles', 'array', true), ('authors', 'array', true),
                         ('changed_on', 'string', true), ('journal', 'string', false), ('issn', 'string', false),
                         ('year', 'number', false), ('volume', 'string', false), ('issue', 'string', false),
                         ('doi', 'string', false)) k (name, type, required)
            FULL JOIN jsonb_each(CASE jsonb_typeof(r) WHEN 'object' THEN r ELSE '{}'::jsonb END) f ON f.key = k.name
           WHERE k.name IS NULL OR (f.key IS NULL AND k.required) OR jsonb_typeof(f.value) <> k.type)
        OR r ->> 'changed_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(r -> 'authors') WHEN 'array' THEN r -> 'authors'
                                                       ELSE '[]'::jsonb END) a WHERE jsonb_typeof(a) <> 'string')
        OR r ->> 'number' !~ '^[0-9]{1,10}$' OR r ->> 'year' !~ '^[0-9]{4}$'
  ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    INSERT INTO hrcak.record AS o (number, titles, authors, journal, issn, year, volume, issue, doi, changed_on, received_at)
    SELECT DISTINCT ON (n.number) n.number, n.titles, n.authors, n.journal, n.issn, n.year, n.volume, n.issue, n.doi,
           n.changed_on, v_now
      FROM (SELECT (r ->> 'number')::bigint AS number, r -> 'titles' AS titles,
                   ARRAY(SELECT a FROM jsonb_array_elements_text(r -> 'authors') WITH ORDINALITY x (a, i) ORDER BY i) AS authors,
                   r ->> 'journal' AS journal, r ->> 'issn' AS issn, (r ->> 'year')::integer AS year,
                   r ->> 'volume' AS volume, r ->> 'issue' AS issue, r ->> 'doi' AS doi,
                   (r ->> 'changed_on')::date AS changed_on, place
              FROM jsonb_array_elements(p_records) WITH ORDINALITY e (r, place)) n
     ORDER BY n.number, n.changed_on DESC, n.place DESC
    ON CONFLICT (number) DO UPDATE
       SET (titles, authors, journal, issn, year, volume, issue, doi, changed_on, received_at)
         = (SELECT s.titles, s.authors, s.journal, s.issn, s.year, s.volume, s.issue, s.doi, s.changed_on, EXCLUDED.received_at
              FROM (VALUES (EXCLUDED.titles, EXCLUDED.authors, EXCLUDED.journal, EXCLUDED.issn, EXCLUDED.year, EXCLUDED.volume,
                            EXCLUDED.issue, EXCLUDED.doi, EXCLUDED.changed_on, EXCLUDED.changed_on >= o.changed_on),
                           (o.titles, o.authors, o.journal, o.issn, o.year, o.volume, o.issue, o.doi, o.changed_on,
                            EXCLUDED.changed_on < o.changed_on))
                   s (titles, authors, journal, issn, year, volume, issue, doi, changed_on, holds)
             WHERE s.holds);
    GET DIAGNOSTICS v_stored = ROW_COUNT;
  EXCEPTION
    -- PostgreSQL's own message would repeat the row, with the names in it, into the log of the caller.
    WHEN check_violation OR data_exception THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  RETURN v_stored;
END
$$;

CREATE FUNCTION app.worker_clear_hrcak_records() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count bigint;
BEGIN
  -- Nothing is stored between the count and the end.
  LOCK TABLE hrcak.record IN ACCESS EXCLUSIVE MODE;
  SELECT count(*) INTO v_count FROM hrcak.record;
  TRUNCATE hrcak.record;
  RETURN v_count;
END
$$;

REVOKE ALL ON FUNCTION hrcak.is_text(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION hrcak.is_titles(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION hrcak.is_authors(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_store_hrcak_records(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_clear_hrcak_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_store_hrcak_records(jsonb) TO ductus_worker;
GRANT EXECUTE ON FUNCTION app.worker_clear_hrcak_records() TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA hrcak, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_clear_hrcak_records();
DROP FUNCTION app.worker_store_hrcak_records(jsonb);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
DROP SCHEMA hrcak CASCADE;
