-- ED-NOV-02-SRV: what a student adds to a thesis for the repository. Personas of
-- mentorship.inc, all invented: Ana writes zm1 (a master thesis) under her mentor
-- Marko; Iva is the administrator of fak-a, Lea of fak-b; Vesna teaches the course
-- of z1 (doc-a); Dora is another student; Nina has an unconfirmed role.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- The table: forced RLS, one policy for the session's own rows, no privilege for the web role.
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'institution.repository_details'::regclass), 'forced row security');
SELECT is((SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text, ',') FROM pg_policy
            WHERE polrelid = 'institution.repository_details'::regclass),
  'repository_details_session_owner * {ductus_identity}', 'one policy, for the owner role');
SELECT ok(NOT has_table_privilege(r, 'institution.repository_details', 'SELECT,INSERT,UPDATE,DELETE'), r || ' reaches it only through the RPCs')
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) AS r;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('ductus_worker'), ('ductus_evidence'), ('public')) AS x(r)
  CROSS JOIN unnest(ARRAY['app.read_repository_details(text)', 'app.save_repository_details(text,bigint,jsonb)',
    'institution.is_repository_details(jsonb)']) AS f;
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role calls ' || f)
  FROM unnest(ARRAY['app.read_repository_details(text)', 'app.save_repository_details(text,bigint,jsonb)']) AS f;
SELECT ok(NOT has_function_privilege('ductus_app', 'institution.is_repository_details(jsonb)', 'EXECUTE'), 'but not the check of the shape');

CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');

CREATE FUNCTION pg_temp.blank() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"language": null, "titles": [], "abstracts": [], "keywords": [], "funding": null, "statement": null, "access": null}'::jsonb
$$;
CREATE FUNCTION pg_temp.full_details() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"language": "hr",
    "titles": [{"language": "hr", "text": "Izmišljeni naslov"}, {"language": "en", "text": "An invented title"}],
    "abstracts": [{"language": "hr", "text": "Prvi odlomak.\nDrugi odlomak."}],
    "keywords": [{"language": "hr", "words": ["pamćenje", "učenje"]}],
    "funding": "Izmišljena zaklada, projekt 1", "statement": "Rad je izvorni rezultat mojeg rada.",
    "access": {"kind": "embargo", "until": "2028-02-29", "licence": null}}'::jsonb
$$;
CREATE FUNCTION pg_temp.details(p_actor text, p_doc text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT concat_ws(%L, assignment_id = %L::uuid, version, coalesce(details->>%L, %L)) FROM app.read_repository_details(%L)',
    '|', pg_temp.id('zm1'), 'language', '-', coalesce(p_doc, pg_temp.mdoc())))
$$;
CREATE FUNCTION pg_temp.save(p_actor text, p_expected bigint, p_details jsonb, p_doc text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.save_repository_details(%L, %L, %L)::text', coalesce(p_doc, pg_temp.mdoc()), p_expected, p_details))
$$;

-- Who: the student owner of the thesis, nobody else with a part in it or without one.
SELECT is(pg_temp.details('ana'), 't|0|-', 'Ana reads the empty record');
SELECT is(pg_temp.details('anon'), 'ZD401: not authenticated', 'reading needs a session');
SELECT is(pg_temp.save('anon', 0, pg_temp.blank()), 'ZD401: not authenticated', 'and so does writing');
SELECT is(pg_temp.details(a), 'ZD404: not found', a || ' does not read it')
  FROM unnest(ARRAY['marko', 'iva', 'dora', 'vesna', 'nina', 'lea', 'petra', 'tomo']) AS a;
SELECT is(pg_temp.save(a, 0, pg_temp.blank()), 'ZD404: not found', a || ' does not write it')
  FROM unnest(ARRAY['marko', 'iva', 'dora', 'vesna', 'nina', 'lea', 'petra', 'tomo']) AS a;
SELECT is(pg_temp.save('marko', -1, '[]'), 'ZD404: not found', 'the part comes before the input');
SELECT is(pg_temp.details('ana', 'doc-a'), 'ZD404: not found', 'a course work has no such record');
SELECT is(pg_temp.save('ana', 0, pg_temp.blank(), 'doc-a'), 'ZD404: not found', 'nor takes one');
SELECT is(pg_temp.details('ana', 'no-such-document'), 'ZD404: not found', 'an unknown work');
SELECT is((SELECT count(*)::int FROM institution.repository_details), 0, 'a refused call writes nothing');

-- Compare and swap.
SELECT is(pg_temp.save('ana', 1, pg_temp.blank()), 'ZD409: conflict', 'no version 1 yet');
SELECT is(pg_temp.save('ana', 0, pg_temp.full_details()), '1', 'the first record');
SELECT is(pg_temp.details('ana'), 't|1|hr', 'Ana reads what she kept');
SELECT is((SELECT details FROM institution.repository_details), pg_temp.full_details(), 'exactly as sent');
SELECT is(pg_temp.save('ana', 0, pg_temp.blank()), 'ZD409: conflict', 'a second device at the old version');
SELECT is(pg_temp.save('ana', 2, pg_temp.blank()), 'ZD409: conflict', 'or at one that does not exist');
SELECT is(pg_temp.save('ana', 1, pg_temp.blank()), '2', 'the record may be emptied');
SELECT is(pg_temp.details('ana'), 't|2|-', 'and its version stays');
SELECT is(pg_temp.save('ana', 2, pg_temp.full_details()), '3', 'then filled again');
SELECT is((SELECT count(*)::int FROM institution.repository_details), 1, 'one row per work');
SELECT is(pg_temp.details(a), 'ZD404: not found', a || ' does not read a kept record either')
  FROM unnest(ARRAY['marko', 'iva', 'vesna', 'lea']) AS a;

-- The shape.
SELECT is(pg_temp.save('ana', e, pg_temp.blank()), 'ZD422: invalid input', 'a version is a number from 0')
  FROM (VALUES (-1::bigint), (NULL)) AS x(e);
SELECT is(pg_temp.ask('ana', format('SELECT app.save_repository_details(%L, 3, NULL)::text', pg_temp.mdoc())),
  'ZD422: invalid input', 'the record is required');
SELECT ok(institution.is_repository_details(pg_temp.blank() || change::jsonb), 'taken: ' || why)
  FROM (VALUES ('{"language": "eng"}', 'a code of three letters'),
    ('{"funding": "a\nb\tc"}', 'lines in the funding'),
    ('{"access": {"kind": "open", "licence": "cc-by-nc-nd"}}', 'open with a licence'),
    ('{"access": {"kind": "embargo", "until": "2027-06-01", "licence": "cc-by"}}', 'an embargo with a licence'),
    ('{"titles": [{"language": "hr", "text": "' || repeat('č', 512) || '"}]}', 'a title of 512 characters'),
    ('{"abstracts": [{"language": "hr", "text": "' || repeat('č', 5000) || '"}]}', 'an abstract of 5000'),
    ('{"funding": "' || repeat('č', 1000) || '", "statement": "' || repeat('č', 2000) || '"}', 'the longest funding and statement'),
    ('{"keywords": [{"language": "hr", "words": ' || (SELECT jsonb_agg(repeat('č', 100)) FROM generate_series(1, 20))::text || '}]}', '20 keywords of 100'),
    ('{"titles": ' || (SELECT jsonb_agg(jsonb_build_object('language', l, 'text', 'N')) FROM unnest(ARRAY['hr', 'en', 'de', 'it', 'fr']) l)::text || '}', 'five languages')
  ) AS x(change, why);
SELECT is(institution.is_repository_details(pg_temp.blank() || change::jsonb), false, 'refused: ' || why)
  FROM (VALUES ('{"author": "X"}', 'an unknown field'),
    ('{"language": "HR"}', 'a language in capitals'), ('{"language": 1}', 'a language that is a number'),
    ('{"titles": null}', 'titles that are no list'), ('{"titles": ["N"]}', 'a title that is no object'),
    ('{"titles": [{"language": "hr"}]}', 'a title without text'),
    ('{"titles": [{"language": "hr", "text": "N", "x": 1}]}', 'a title with an unknown field'),
    ('{"titles": [{"language": null, "text": "N"}]}', 'a title without a language'),
    ('{"titles": [{"language": "hr", "text": "N"}, {"language": "hr", "text": "M"}]}', 'one language twice'),
    ('{"titles": [{"language": "hr", "text": "a\nb"}]}', 'a title in two lines'),
    ('{"titles": [{"language": "hr", "text": "' || repeat('a', 513) || '"}]}', 'a title of 513 characters'),
    ('{"titles": ' || (SELECT jsonb_agg(jsonb_build_object('language', l, 'text', 'N')) FROM unnest(ARRAY['hr', 'en', 'de', 'it', 'fr', 'sl']) l)::text || '}', 'six languages'),
    ('{"abstracts": [{"language": "hr", "text": "   "}]}', 'a blank abstract'),
    ('{"abstracts": [{"language": "hr", "text": "' || repeat('a', 5001) || '"}]}', 'an abstract of 5001'),
    ('{"abstracts": [{"language": "hr", "text": "a\u0007"}]}', 'a control character'),
    ('{"abstracts": [{"language": "hr", "text": "a\u202eb"}]}', 'a character that turns the text around'),
    ('{"abstracts": [{"language": "hr", "text": "c\u030c"}]}', 'text that is not normalised'),
    ('{"keywords": [{"language": "hr", "words": []}]}', 'no keyword'),
    ('{"keywords": [{"language": "hr", "words": "a"}]}', 'keywords that are no list'),
    ('{"keywords": [{"language": "hr", "words": [1]}]}', 'a keyword that is a number'),
    ('{"keywords": [{"language": "hr", "words": ["a\tb"]}]}', 'a tab in a keyword'),
    ('{"keywords": [{"language": "hr", "words": ["' || repeat('a', 101) || '"]}]}', 'a keyword of 101'),
    ('{"keywords": [{"language": "hr", "words": ' || (SELECT jsonb_agg('a'::text) FROM generate_series(1, 21))::text || '}]}', '21 keywords'),
    ('{"funding": ""}', 'an empty funding'), ('{"funding": {}}', 'a funding that is no text'),
    ('{"statement": "' || repeat('a', 2001) || '"}', 'a statement of 2001'),
    ('{"access": "open"}', 'an access that is no object'), ('{"access": {}}', 'an access of no kind'),
    ('{"access": {"kind": "closed"}}', 'an unknown kind'),
    ('{"access": {"kind": "open"}}', 'open without a licence'),
    ('{"access": {"kind": "open", "licence": null}}', 'open with none named'),
    ('{"access": {"kind": "open", "licence": "mit"}}', 'an unknown licence'),
    ('{"access": {"kind": "open", "licence": "cc-by", "until": "2027-06-01"}}', 'open until a day'),
    ('{"access": {"kind": "embargo", "licence": null}}', 'an embargo without a day'),
    ('{"access": {"kind": "embargo", "until": "2027-06-01"}}', 'an embargo that leaves the licence out'),
    ('{"access": {"kind": "embargo", "until": "2027-02-30", "licence": null}}', 'a day that does not exist')
  ) AS x(change, why);
SELECT is(institution.is_repository_details(v::jsonb), false, 'refused: ' || coalesce(v, 'NULL'))
  FROM (VALUES (NULL), ('null'), ('[]'), ('"a"'), ('{}')) AS x(v);
SELECT is(institution.is_repository_details(pg_temp.blank() - k), false, 'refused: without ' || k)
  FROM jsonb_object_keys(pg_temp.blank()) k;
SELECT is(pg_temp.save('ana', 3, pg_temp.blank() || '{"author": "X"}'), 'ZD422: invalid input', 'the RPC asks for the shape');
SELECT is(pg_temp.details('ana'), 't|3|hr', 'and a refused record changes nothing');

-- The owner role itself sees only the rows of the session.
SELECT is(pg_temp.ask_as('ductus_identity', a, 'SELECT count(*)::text FROM institution.repository_details'), n, a || ' reaches ' || n || ' rows by policy')
  FROM (VALUES ('ana', '1'), ('dora', '0'), ('marko', '0'), ('iva', '0')) AS x(a, n);
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
    format('WITH x AS (INSERT INTO institution.repository_details (institution_id, document_id, student_id, details, state_version) VALUES (%L, %L, %L, %L, 1) RETURNING 1) SELECT count(*)::text FROM x',
      pg_temp.id('fak_a'), 'doc-izmisljen', pg_temp.id('ana'), pg_temp.blank())),
  '42501: new row violates row-level security policy for table "repository_details"', 'nobody writes in the name of Ana');

-- After the mentorship ends the thesis is no longer open to the student, as with the topic.
UPDATE institution.mentorship SET ended_at = statement_timestamp()
 WHERE id = (SELECT mentorship_id FROM institution.assignment WHERE id = pg_temp.id('zm1'));
SELECT is(pg_temp.details('ana'), 'ZD404: not found', 'not read after the end');
SELECT is(pg_temp.save('ana', 3, pg_temp.blank()), 'ZD404: not found', 'nor written');
SELECT is((SELECT state_version FROM institution.repository_details), 3::bigint, 'the record is as it was');

SELECT * FROM finish();
ROLLBACK;
