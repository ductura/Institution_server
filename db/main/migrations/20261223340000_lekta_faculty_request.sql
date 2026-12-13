-- migrate:up
-- SRV-LEKTA-ZAHTJEV-USTANOVE (Ductus#2071; proposal of the writer
-- wweblekta-ustanova, c.7636772975): "ask for your faculty", Lekta's waiting
-- list. A signed-in account whose faculty has no Lekta profile names the
-- faculty (and optionally the study programme); the application
-- administrator reads the list.
--
--   institution.lekta_faculty_request        one request: the faculty name,
--                                            the optional study name and the
--                                            UTC day; nothing else
--   institution.lekta_faculty_request_quota  how many requests an account
--                                            sent on one UTC day; never
--                                            joined to a request
--   institution.lekta_request_name(text)     a name in its one stored
--                                            spelling, or null if invalid
--   institution.submit_lekta_faculty_request any signed-in account sends one
--                                            (at most 3 a UTC day)
--   institution.lekta_faculty_requests()     the application administrator
--                                            reads the list, grouped by name
--
-- No personal data: the request has no column for the account, its
-- institution, an e-mail address or a time finer than the day, so a request
-- cannot be traced back to who sent it. A name with "@" is refused, so an
-- e-mail address cannot be typed into it either. The quota names the account,
-- because the limit is per account, but holds only a count for a day; rows of
-- earlier days are removed by the next request of anybody. It has no request
-- id and the request has no account, so the two tables cannot be joined.
--
-- A name: 1 to 160 characters after white space is trimmed and runs of it are
-- made one space; no control character (tab and line feed included), no
-- zero-width or bidirectional formatting character, no "@". The contract
-- (server/contracts/routes/lekta-faculty-requests.ts) holds the same bounds.
--
-- The account comes from the session, never from a parameter. Errors carry no
-- input: ZD401 no session, ZD403 not the application administrator (list),
-- ZD422 invalid input, ZD429 the fourth request of one account on one UTC day.
-- An invalid request does not count against the limit.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The one stored spelling of a name: white space trimmed and runs of it made
-- one space. Null for a missing or invalid name (see above).
CREATE FUNCTION institution.lekta_request_name(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_name IS NULL OR pg_catalog.char_length(p_name) > 160
      OR p_name ~ '[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿@]' THEN NULL
    ELSE NULLIF(pg_catalog.btrim(pg_catalog.regexp_replace(
           p_name, '[    -     　]+', ' ', 'g'), ' '), '')
  END
$$;

CREATE TABLE institution.lekta_faculty_request (
  -- The order of sending, never a time: the latest spelling of a name.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  faculty_name text NOT NULL CHECK (institution.lekta_request_name(faculty_name) = faculty_name),
  study_name text CHECK (institution.lekta_request_name(study_name) = study_name),
  requested_on date NOT NULL
);
CREATE INDEX lekta_faculty_request_day_idx ON institution.lekta_faculty_request (requested_on);

ALTER TABLE institution.lekta_faculty_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.lekta_faculty_request FORCE ROW LEVEL SECURITY;
CREATE POLICY lekta_faculty_request_owner ON institution.lekta_faculty_request TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.lekta_faculty_request FROM PUBLIC, ductus_app;

CREATE TABLE institution.lekta_faculty_request_quota (
  user_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  day date NOT NULL,
  sent smallint NOT NULL CHECK (sent BETWEEN 1 AND 3),
  -- No foreign key to identity.user_account: a count lives one day at most and
  -- must never hold back the removal of an account (no key cascades, 033).
  PRIMARY KEY (user_id, day)
);
CREATE INDEX lekta_faculty_request_quota_day_idx ON institution.lekta_faculty_request_quota (day);

ALTER TABLE institution.lekta_faculty_request_quota ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.lekta_faculty_request_quota FORCE ROW LEVEL SECURITY;
CREATE POLICY lekta_faculty_request_quota_owner ON institution.lekta_faculty_request_quota TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.lekta_faculty_request_quota FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.submit_lekta_faculty_request(p_faculty_name text, p_study_name text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_faculty text := institution.lekta_request_name(p_faculty_name);
  v_study text := institution.lekta_request_name(p_study_name);
  v_day date := (pg_catalog.statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF v_faculty IS NULL OR (p_study_name IS NOT NULL AND v_study IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  DELETE FROM institution.lekta_faculty_request_quota q WHERE q.day < v_day;
  -- One statement: two requests of one account at once wait for each other on
  -- the row, so the bound holds.
  INSERT INTO institution.lekta_faculty_request_quota AS q (user_id, institution_id, day, sent)
  VALUES (actor.user_id, actor.institution_id, v_day, 1)
  ON CONFLICT (user_id, day) DO UPDATE SET sent = q.sent + 1 WHERE q.sent < 3;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
  END IF;
  INSERT INTO institution.lekta_faculty_request (faculty_name, study_name, requested_on)
  VALUES (v_faculty, v_study, v_day);
END
$$;

-- Grouped by the name regardless of letter case; each group shows its latest
-- spelling, how many requests it has and its first and last day. The most
-- asked first; at most 1000 groups.
CREATE FUNCTION institution.lekta_faculty_requests()
RETURNS TABLE (faculty_name text, study_name text, request_count integer,
               first_requested_on date, last_requested_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.require_actor();
  IF identity.app_admin_actor() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT (pg_catalog.array_agg(r.faculty_name ORDER BY r.requested_on DESC, r.id DESC))[1],
           (pg_catalog.array_agg(r.study_name ORDER BY r.requested_on DESC, r.id DESC))[1],
           pg_catalog.count(*)::integer,
           pg_catalog.min(r.requested_on),
           pg_catalog.max(r.requested_on)
      FROM institution.lekta_faculty_request r
     GROUP BY pg_catalog.lower(r.faculty_name), pg_catalog.lower(COALESCE(r.study_name, ''))
     ORDER BY pg_catalog.count(*) DESC, pg_catalog.max(r.requested_on) DESC,
              pg_catalog.lower(r.faculty_name), pg_catalog.lower(COALESCE(r.study_name, ''))
     LIMIT 1000;
END
$$;

REVOKE ALL ON FUNCTION institution.lekta_request_name(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.submit_lekta_faculty_request(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lekta_faculty_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.submit_lekta_faculty_request(text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.lekta_faculty_requests() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.lekta_faculty_requests();
DROP FUNCTION institution.submit_lekta_faculty_request(text, text);
DROP TABLE institution.lekta_faculty_request_quota;
DROP TABLE institution.lekta_faculty_request;
DROP FUNCTION institution.lekta_request_name(text);
