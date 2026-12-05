-- EVID-DNEVNI-ZIG: the two reads of the worker's daily signed checkpoint of
-- the evidence log (D-93, SRV-1311): the institution of an evidence domain and
-- the receipts of that institution signed in [p_from, p_to). Read-only; they
-- give a receipt id, a signing time and a payload digest, no person and no
-- text. Every receipt below is invented (digests are repeat('a', 64) and
-- the like) and written with foreign keys off (session_replication_role), so
-- only the read columns matter.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.worker(p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql)
$$;
-- The institution of a domain, '-' for NULL, or 'CODE: message'.
CREATE FUNCTION pg_temp.inst(p_domain text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format('SELECT coalesce(app.worker_evidence_domain_institution(%s)::text, ''-'')',
    coalesce(quote_literal(p_domain) || '::uuid', 'NULL::uuid')))
$$;
-- 'id@accepted_at#first letter of the digest' in order, '-' for no row, or 'CODE: message'.
CREATE FUNCTION pg_temp.entries(p_domain text, p_from text, p_to text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    $q$ SELECT coalesce((SELECT string_agg(receipt_id || '@' || accepted_at || '#' || left(digest, 1), ',' ORDER BY ord)
                           FROM (SELECT e.*, row_number() OVER () AS ord
                                   FROM app.worker_evidence_log_entries(%s, %s, %s) e) x), '-') $q$,
    coalesce(quote_literal(p_domain) || '::uuid', 'NULL::uuid'),
    coalesce(quote_literal(p_from) || '::timestamptz', 'NULL::timestamptz'),
    coalesce(quote_literal(p_to) || '::timestamptz', 'NULL::timestamptz')))
$$;

-- C1: the catalogue: read-only definers of the evidence role with an empty
-- search_path, executed by the worker alone.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('app.worker_evidence_domain_institution(uuid)'::regprocedure,
                      'app.worker_evidence_log_entries(uuid,timestamptz,timestamptz)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_evidence'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)
             OR p.provolatile <> 's') $$,
  'both reads are STABLE SECURITY DEFINER functions of the evidence role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f::regprocedure::text FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_identity', 'ductus_retention',
                                              'ductus_auth', 'public']) AS r
       CROSS JOIN unnest(ARRAY['app.worker_evidence_domain_institution(uuid)',
                               'app.worker_evidence_log_entries(uuid,timestamptz,timestamptz)']) AS f
      WHERE has_function_privilege(r, f::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_worker app.worker_evidence_domain_institution(uuid)',
        'ductus_worker app.worker_evidence_log_entries(uuid,timestamp with time zone,timestamp with time zone)'],
  'the worker runs both reads, nobody else, nor PUBLIC');
SELECT is(pg_get_function_result('app.worker_evidence_domain_institution(uuid)'::regprocedure), 'uuid',
  'the institution read returns one uuid');
SELECT is(pg_get_function_result('app.worker_evidence_log_entries(uuid,timestamptz,timestamptz)'::regprocedure),
  'TABLE(receipt_id uuid, accepted_at text, digest text)',
  'the entries carry a receipt id, a signing time and a digest: no person, institution or text');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'the migration leaves no schema right behind');

-- Fixture: five receipts of fak_a (domain d1) around the interval
-- [2026-03-01 00:00:00+00, 2026-03-02 00:00:00+00), two of them at the same
-- instant (ordered by id), and one of fak_b (domain d2) inside it.
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.receipt(p_id text, p_faculty text, p_signed_at text, p_letter text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO evidence.submission_receipt (submission_id, institution_id, principal_id, issuance_id, key_id,
    key_version, signed_at, receipt_payload, payload_digest_sha256, signature)
  VALUES (('00000000-0000-4000-8000-' || p_id)::uuid, pg_temp.id(p_faculty), gen_random_uuid(), gen_random_uuid(), 'k', '1',
    p_signed_at::timestamptz, 'izmisljena-potvrda-' || p_id,
    -- The digest check ties the digest to the payload; the letter only picks which one.
    encode(sha256(convert_to('izmisljena-potvrda-' || p_id, 'UTF8')), 'hex'),
    '{"keyId": "k", "keyVersion": "1"}')
$$;
SELECT pg_temp.receipt('0000000000b1', 'fak_a', '2026-02-28 23:59:59.999999+00', 'a');
SELECT pg_temp.receipt('0000000000b2', 'fak_a', '2026-03-01 00:00:00+00', 'a');
SELECT pg_temp.receipt('0000000000b4', 'fak_a', '2026-03-01 12:30:45.123456+00', 'a');
SELECT pg_temp.receipt('0000000000b3', 'fak_a', '2026-03-01 12:30:45.123456+00', 'a');
SELECT pg_temp.receipt('0000000000b5', 'fak_a', '2026-03-01 23:59:59.999999+00', 'a');
SELECT pg_temp.receipt('0000000000b6', 'fak_a', '2026-03-02 00:00:00+00', 'a');
SELECT pg_temp.receipt('0000000000c1', 'fak_b', '2026-03-01 06:00:00+00', 'a');
RESET session_replication_role;
CREATE FUNCTION pg_temp.digest_of(p_id text) RETURNS text LANGUAGE sql AS $$
  SELECT left(encode(sha256(convert_to('izmisljena-potvrda-' || p_id, 'UTF8')), 'hex'), 8)
$$;

-- C2: the institution of a domain.
SELECT is(pg_temp.inst('00000000-0000-4000-8000-0000000000d1'), pg_temp.id('fak_a')::text, 'domain d1 belongs to fak_a');
SELECT is(pg_temp.inst('00000000-0000-4000-8000-0000000000d2'), pg_temp.id('fak_b')::text, 'domain d2 belongs to fak_b');
SELECT is(pg_temp.inst('00000000-0000-4000-8000-0000000000ff'), '-', 'an unknown domain gives NULL');
SELECT is(pg_temp.inst(NULL), '22023: invalid worker request', 'a NULL domain is refused');

-- C3: the entries: [p_from, p_to), oldest first, ties by id, US-precision UTC
-- text, the institution of the domain only.
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d1', '2026-03-01 00:00:00+00', '2026-03-02 00:00:00+00'),
  '00000000-0000-4000-8000-0000000000b2@2026-03-01T00:00:00.000000Z#' || left(encode(sha256(convert_to('izmisljena-potvrda-0000000000b2', 'UTF8')), 'hex'), 1)
  || ',00000000-0000-4000-8000-0000000000b3@2026-03-01T12:30:45.123456Z#' || left(encode(sha256(convert_to('izmisljena-potvrda-0000000000b3', 'UTF8')), 'hex'), 1)
  || ',00000000-0000-4000-8000-0000000000b4@2026-03-01T12:30:45.123456Z#' || left(encode(sha256(convert_to('izmisljena-potvrda-0000000000b4', 'UTF8')), 'hex'), 1)
  || ',00000000-0000-4000-8000-0000000000b5@2026-03-01T23:59:59.999999Z#' || left(encode(sha256(convert_to('izmisljena-potvrda-0000000000b5', 'UTF8')), 'hex'), 1),
  'd1 gives its receipts in the interval: p_from included, p_to excluded, ties by id, never fak_b''s');
SELECT is(pg_temp.worker($$ SELECT string_agg(digest, ',' ORDER BY receipt_id) FROM app.worker_evidence_log_entries(
    '00000000-0000-4000-8000-0000000000d2'::uuid, '2026-03-01 00:00:00+00', '2026-03-02 00:00:00+00') $$),
  encode(sha256(convert_to('izmisljena-potvrda-0000000000c1', 'UTF8')), 'hex'),
  'the digest is the full SHA-256 of the receipt payload');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d2', '2026-03-01 00:00:00+00', '2026-03-02 00:00:00+00') ~ '^00000000-0000-4000-8000-0000000000c1@2026-03-01T06:00:00.000000Z#',
  true, 'd2 gives only the receipt of fak_b');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d1', '2026-03-01 12:30:45.123456+00', '2026-03-01 12:30:45.123457+00') ~ '^00000000-0000-4000-8000-0000000000b3@.*,00000000-0000-4000-8000-0000000000b4@',
  true, 'a microsecond interval keeps the two receipts of that instant');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d1', '2026-03-01 12:30:45.123457+00', '2026-03-01 23:59:59.999999+00'), '-',
  'p_to excludes a receipt at exactly p_to, and nothing else lies between');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d1', '2026-03-02 00:00:00+00', '2026-03-03 00:00:00+00') ~ '^00000000-0000-4000-8000-0000000000b6@2026-03-02T00:00:00.000000Z#',
  true, 'the next interval starts with the receipt at the boundary');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d1', '2026-03-01 02:00:00+02', '2026-03-01 02:00:01+02') ~ '^00000000-0000-4000-8000-0000000000b2@2026-03-01T00:00:00.000000Z#',
  true, 'the time zone of the argument does not matter and the text is UTC');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000ff', '2026-03-01 00:00:00+00', '2026-03-02 00:00:00+00'), '-',
  'an unknown domain gives no row');
SELECT is(pg_temp.entries('00000000-0000-4000-8000-0000000000d1', '2025-01-01 00:00:00+00', '2025-01-02 00:00:00+00'), '-',
  'an interval without receipts gives no row');

SELECT is(pg_temp.entries(d.domain, d.from_at, d.to_at), '22023: invalid worker request', 'entries refused: ' || d.label)
FROM (VALUES
  (NULL, '2026-03-01 00:00:00+00', '2026-03-02 00:00:00+00', 'a NULL domain'),
  ('00000000-0000-4000-8000-0000000000d1', NULL, '2026-03-02 00:00:00+00', 'a NULL from'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-03-01 00:00:00+00', NULL, 'a NULL to'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-03-02 00:00:00+00', '2026-03-02 00:00:00+00', 'from equal to to'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-03-03 00:00:00+00', '2026-03-02 00:00:00+00', 'from after to'))
  AS d (domain, from_at, to_at, label);

-- C4: the web role and the other roles cannot call them.
SELECT is(pg_temp.ask('ana', format('SELECT count(*) FROM app.worker_evidence_log_entries(%L::uuid, now() - interval ''1 day'', now())',
    '00000000-0000-4000-8000-0000000000d1')),
  '42501: permission denied for function worker_evidence_log_entries', 'the web role cannot read the entries');
SELECT is(pg_temp.ask('ana', format('SELECT app.worker_evidence_domain_institution(%L::uuid)', '00000000-0000-4000-8000-0000000000d1')),
  '42501: permission denied for function worker_evidence_domain_institution', 'the web role cannot read a domain''s institution');
SELECT matches(pg_temp.worker('SELECT count(*) FROM evidence.submission_receipt'), '^42501: ',
  'the worker has no way into the receipt table itself');

SELECT * FROM finish();
ROLLBACK;
