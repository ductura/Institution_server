-- INT-21 C: the server records that a revision restored an earlier one. Only
-- the owning student records, and only against a later revision of her own
-- whose committed hash is that of the revision restored from; every other
-- caller gets not_found. The answer names the revision the record is against
-- (outcome@revision below). The versions list shows the revision restored from.
-- Every person, document, text and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.restore(p_actor text, p_from bigint, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_revision_restore(%L, %L::bigint) $q$,
    p_document, p_from))
$$;
-- The versions as one line, newest first: c<revision> for a saved point,
-- with <N when it restored revision N; the outcome itself otherwise.
CREATE FUNCTION pg_temp.versions(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT string_agg(CASE WHEN outcome = 'found'
                           THEN left(kind, 1) || revision || coalesce('<' || restored_from_revision, '')
                           ELSE outcome END, ',' ORDER BY n)
      FROM app.read_work_versions('doc-a')
           WITH ORDINALITY AS v (outcome, kind, revision, saved_minute, after_deadline, restored_from_revision, n) $q$)
$$;
CREATE FUNCTION pg_temp.records() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(revision || '<' || restored_from_revision, ',' ORDER BY revision), '')
    FROM evidence.revision_restore
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters).
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.call('ana', 'pkg-a', 'request-' || p_revision,
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_revision > 1 THEN repeat(
                         (ARRAY['b', 'c', '7', '8', '9', 'e', 'f', '6'])[(p_revision - 1)::int], 64) END),
    p_revision - 1, repeat(p_from, 64), repeat(p_to, 64), repeat(p_segment_hash, 64))
$$;

-- Shape: the table belongs to the evidence role, with forced RLS and no
-- right for any runtime role; the entry is the identity role's, for the web
-- role; the helper is the evidence role's, for the identity role alone.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole,
  'the record of a restore has forced RLS and belongs to the evidence role')
  FROM pg_class c WHERE c.oid = 'evidence.revision_restore'::regclass;
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE has_table_privilege(r, 'evidence.revision_restore', p) $$,
  'no runtime role reads or writes the record directly');
SELECT is(
  (SELECT string_agg(format('%s %s %s', policyname, cmd, roles::text), ';')
     FROM pg_policies WHERE schemaname = 'evidence' AND tablename = 'revision_restore'),
  'evidence_revision_restore_owner ALL {ductus_evidence}',
  'the one policy is the owner''s');
SELECT is(
  (SELECT format('%s %s %s %s', proowner::regrole, provolatile, prosecdef, 'search_path=""' = ANY (proconfig))
     FROM pg_proc WHERE oid = 'app.record_revision_restore(text,bigint)'::regprocedure),
  'ductus_identity v t t', 'the entry is a VOLATILE SECURITY DEFINER function of the identity role');
SELECT is(
  (SELECT format('%s %s %s %s', proowner::regrole, provolatile, prosecdef, 'search_path=""' = ANY (proconfig))
     FROM pg_proc WHERE oid = 'app.revision_restore_record(text,bigint)'::regprocedure),
  'ductus_evidence v t t', 'the helper that writes is the evidence role''s');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['app.record_revision_restore(text,bigint)', 'app.revision_restore_record(text,bigint)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.record_revision_restore(text,bigint)'),
            ('ductus_identity app.record_revision_restore(text,bigint)'),
            ('ductus_identity app.revision_restore_record(text,bigint)'),
            ('ductus_evidence app.revision_restore_record(text,bigint)') $$,
  'the web role executes the entry, never the helper');
SELECT ok(NOT has_function_privilege('public', 'app.record_revision_restore(text,bigint)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'app.revision_restore_record(text,bigint)', 'EXECUTE'),
  'PUBLIC executes neither');
SELECT is(pg_get_function_arguments('app.record_revision_restore(text,bigint)'::regprocedure),
  'p_document_id text, p_from_revision bigint',
  'the client names the document and the revision restored from, never the new revision');
SELECT is(pg_get_function_result('app.record_revision_restore(text,bigint)'::regprocedure),
  'TABLE(outcome text, revision bigint)', 'the answer is one outcome and the revision it is against');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE')
  AND NOT has_schema_privilege('ductus_identity', 'evidence', 'USAGE'),
  'the migration leaves no schema right behind');

-- Ana writes d (revision 1) and e (revision 2).
SELECT is(pg_temp.commit(1, 'a', 'd', 'b'), 'reserved', 'fixture: revision 1 is d');
SELECT is(pg_temp.commit(2, 'd', 'e', 'c'), 'reserved', 'fixture: revision 2 is e');

-- A restore not yet saved, or saved after typing, is not recorded.
SELECT is(pg_temp.restore('ana', 1), 'no_matching_revision', 'no later revision of Ana''s holds the text of 1');
SELECT is(pg_temp.restore('ana', 2), 'no_matching_revision', 'revision 2 is the newest, nothing follows it');
SELECT is(pg_temp.restore('ana', 9), 'no_matching_revision', 'a revision that does not exist restores nothing');
SELECT is(pg_temp.records(), '', 'nothing is recorded');

-- Ana restores revision 1: revision 3 is d again.
SELECT is(pg_temp.commit(3, 'e', 'd', '7'), 'reserved', 'fixture: revision 3 is d, the text of 1');
SELECT is(pg_temp.restore('ana', 1), 'recorded@3', 'Ana records that revision 3 restored revision 1');
SELECT is(pg_temp.records(), '3<1', 'the record is against revision 3');
SELECT is(pg_temp.restore('ana', 1), 'already_recorded@3', 'the same restore again changes nothing and names revision 3');
SELECT is(pg_temp.records(), '3<1', 'still one record');
SELECT is(pg_temp.restore('ana', 3), 'no_matching_revision', 'revision 3 is restored by nothing after it');

-- Everyone else gets the answer for a missing document and records nothing (C-23).
SELECT is(pg_temp.restore(a.name, 2), 'not_found', a.name || ' gets not_found and records nothing')
FROM (VALUES ('vesna'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.restore('ana', 1, 'doc-b'), 'not_found', 'Ana gets not_found for Tomo''s work');
SELECT is(pg_temp.restore('tomo', 1, 'doc-b'), 'no_matching_revision',
  'Tomo, the owner of doc-b, is answered for his own work');
SELECT is(pg_temp.restore('ana', 1, d.id), 'not_found', 'Ana gets not_found for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'),
             (NULL, 'no id'))
  AS d (id, label);
SELECT is(pg_temp.restore(a.name, 1), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS a (name);
SELECT is(pg_temp.restore('anon', 0), 'ZD401: not authenticated', 'the session is checked before the revision');
SELECT is(pg_temp.restore('ana', b.from_revision), 'ZD422: invalid input', 'Ana is refused revision ' || coalesce(b.from_revision::text, 'NULL'))
FROM (VALUES (0::bigint), (-1), (NULL), (9007199254740991), (9223372036854775807)) AS b (from_revision);
SELECT is(pg_temp.restore('vesna', 0), 'ZD422: invalid input', 'the revision is checked before the access');
SELECT is(pg_temp.records(), '3<1', 'no refused call wrote a record');

-- Revisions 4 (e) and 5 (d): a second restore of 1 lands on the lowest revision left.
SELECT is(pg_temp.commit(4, 'd', 'e', '8'), 'reserved', 'fixture: revision 4 is e, the text of 2');
SELECT is(pg_temp.commit(5, 'e', 'd', '9'), 'reserved', 'fixture: revision 5 is d again');
SELECT is(pg_temp.restore('ana', 2), 'recorded@4', 'revision 4 restored revision 2');
SELECT is(pg_temp.restore('ana', 1), 'recorded@5', 'revision 5 restored revision 1 once more');
SELECT is(pg_temp.restore('ana', 1), 'already_recorded@5', 'no unrecorded d is left; the latest record is named');
SELECT is(pg_temp.restore('ana', 2), 'already_recorded@4', 'a retry of the restore of 2 names revision 4, not 5');
SELECT is(pg_temp.restore('ana', 3), 'no_matching_revision', 'revision 5 is taken, so 3 has no match');
SELECT is(pg_temp.records(), '3<1,4<2,5<1', 'three records, each against its own revision');

-- Only the owner sees restore metadata before submission.
SELECT is(pg_temp.versions('ana'), 'c5<1,c4<2,c3<1,c2,c1', 'Ana reads which saved point restored which');
SELECT is(pg_temp.versions('vesna'), 'empty', 'the teacher sees no private version or restore');
SELECT is(pg_temp.versions('dora'), 'not_found', 'another student still reads no list');

-- A revision of Ana's work written by someone else cannot exist: the key to
-- the document refuses it, so the restore never meets one (it also asks for
-- the actor as the author of the later revision).
SET CONSTRAINTS ALL IMMEDIATE;
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', format($$ INSERT INTO evidence.document_revision
  (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES ('doc-a', %L, 6, 5, %L, %L) $$, pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.h('e'))),
  '^23503:', 'a revision of Ana''s work by Vesna is refused');
SET CONSTRAINTS ALL DEFERRED;
SELECT is(pg_temp.records(), '3<1,4<2,5<1', 'still three records');

-- The record is append-only, even for its owner.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ UPDATE evidence.revision_restore
  SET restored_from_revision = 2 WHERE revision = 3 $$), '^ZD403:', 'a record cannot be changed');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ DELETE FROM evidence.revision_restore $$),
  '^ZD403:', 'a record cannot be deleted');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ TRUNCATE evidence.revision_restore $$),
  '^ZD403:', 'the records cannot be truncated');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', format($$ INSERT INTO evidence.revision_restore
  (document_id, institution_id, revision, restored_from_revision, principal_id)
  VALUES ('doc-a', %L, 2, 2, %L) $$, pg_temp.id('fak_a'), pg_temp.id('ana'))),
  '^23514:', 'a revision cannot restore itself');
SELECT matches(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.revision_restore $$),
  '^42501:', 'the web role cannot read the table directly');

-- Exact targets require their own signed receipt. Other receipts, including
-- an earlier equal revision and a later package head, cannot stand in for it.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES
  ('restore-key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
   'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
   date_trunc('minute', now()) - interval '1 day'),
  ('restore-key-b', '1', '00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'receipt', 'Ed25519',
   'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('22', 32), 'hex'), 'base64'), '='), '+/', '-_'),
   date_trunc('minute', now()) - interval '1 day');
RESET ROLE;

CREATE FUNCTION pg_temp.restore_exact(p_actor text, p_from bigint, p_revision bigint, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_revision_restore(%L, %L::bigint, %L::bigint) $q$,
    p_document, p_from, p_revision))
$$;
-- Exercise the signature transition through its RPC, with the synthetic
-- envelope used by the database acceptance fixtures (not a crypto proof).
CREATE FUNCTION pg_temp.sign_receipt(p_actor text, p_request text,
                                    p_package text DEFAULT 'pkg-a', p_key text DEFAULT 'restore-key-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.attach_receipt_signature(%L::uuid, %L, %L::jsonb)',
    r.id, pg_temp.sha(r.receipt_payload),
    jsonb_build_object('algorithm', 'Ed25519', 'keyId', p_key, 'keyVersion', '1',
                      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))::text))
    FROM evidence.receipt r
   WHERE r.evidence_package_id = p_package AND r.client_request_id = p_request
$$;
SELECT is(pg_temp.commit(6, 'd', 'd', 'e'), 'reserved', 'fixture: an earlier equal revision 6');
SELECT is(pg_temp.commit(7, 'd', 'e', 'f'), 'reserved', 'fixture: revision 7 differs');
SELECT is(pg_temp.commit(8, 'e', 'd', '6'), 'reserved', 'fixture: exact restored revision 8');
SELECT is((SELECT status FROM evidence.receipt WHERE evidence_package_id = 'pkg-a' AND client_request_id = 'request-8'),
  'pending_signature', 'fixture: the exact target receipt is not signed yet');
SELECT is(pg_temp.restore_exact('ana', 1, 8), 'no_matching_revision', 'a pending target receipt cannot record a restore');
SELECT is(pg_temp.records(), '3<1,4<2,5<1', 'pending target refusal leaves the marker table unchanged');

SELECT is(pg_temp.sign_receipt('ana', 'request-6'), 'signed', 'fixture: an earlier equal revision has a signed receipt');
SELECT is(pg_temp.restore_exact('ana', 1, 8), 'no_matching_revision', 'an earlier equal revision receipt cannot authorize the target');
SELECT is(pg_temp.records(), '3<1,4<2,5<1', 'the earlier signed receipt leaves the target unrecorded');

-- The same revision number in another work and institution is not a match.
SELECT is(pg_temp.call('tomo', 'pkg-b', 'request-b-' || n,
  pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-' || n,
                     p_sequence_from => n, p_sequence_to => n, p_hash => repeat(to_hex(n), 64),
                     p_predecessor => CASE WHEN n > 1 THEN repeat(to_hex(n - 1), 64) END,
                     p_session => 'capture-session-b'),
  n - 1, repeat('c', 64), repeat('c', 64), repeat(to_hex(n), 64)), 'reserved',
  'fixture: another work commits revision ' || n)
FROM generate_series(1, 8) AS revisions(n) ORDER BY n;
SELECT is(pg_temp.sign_receipt('tomo', 'request-b-8', 'pkg-b', 'restore-key-b'), 'signed',
  'fixture: another work has a signed receipt for revision 8');
SELECT is(pg_temp.restore_exact('ana', 1, 8), 'no_matching_revision', 'another work receipt for revision 8 cannot authorize the target');
SELECT is(pg_temp.records(), '3<1,4<2,5<1', 'the foreign signed receipt leaves the target unrecorded');

SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 8) $$), 'requested',
  'fixture: Ana requests the exact restored revision');
SELECT is(pg_temp.commit(9, 'd', 'e', 'a'), 'reserved', 'fixture: the document advances beyond the target');
SELECT is(pg_temp.sign_receipt('ana', 'request-9'), 'signed', 'fixture: the later package head has a signed receipt');
SELECT is(pg_temp.restore_exact('ana', 1, 8), 'no_matching_revision', 'a later signed package head cannot authorize the pending target');
SELECT is(pg_temp.records(), '3<1,4<2,5<1', 'the later signed receipt leaves the target unrecorded');

SELECT is(pg_temp.sign_receipt('ana', 'request-8'), 'signed', 'the exact target receipt is signed through its RPC');
SELECT is(pg_temp.restore_exact('ana', 1, 8), 'recorded@8', 'the signed exact target records after the document has advanced');
SELECT is(pg_temp.restore_exact('ana', 1, 8), 'already_recorded@8', 'retry refers to the same pair');
SELECT is(pg_temp.records(), '3<1,4<2,5<1,8<1', 'retry never consumes the earlier or later revision');
SELECT is(pg_temp.restore_exact('ana', 3, 8), 'no_matching_revision', 'an existing annotation cannot be relabelled');
SELECT is(pg_temp.restore_exact('ana', 2, 6), 'no_matching_revision', 'exact target must have the complete source hash');
SELECT is(pg_temp.restore_exact('ana', 1, 99), 'no_matching_revision', 'a missing target is not recorded');
SELECT is(pg_temp.restore_exact(a.name, 1, 8), 'not_found', a.name || ' cannot target another owner''s revision')
FROM (VALUES ('vesna'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.restore_exact('ana', 1, 8, 'doc-b'), 'not_found', 'an exact target does not cross institutions or works');
SELECT is(pg_temp.restore_exact('anon', 0, 0), 'ZD401: not authenticated', 'exact entry checks session before input');
SELECT is(pg_temp.restore_exact('ana', 1, t.revision), 'ZD422: invalid input', 'invalid exact target is refused')
FROM (VALUES (NULL::bigint), (0), (1), (9007199254740992)) AS t(revision);
SELECT is(pg_temp.records(), '3<1,4<2,5<1,8<1', 'all refused exact calls leave the record unchanged');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                          'ductus_identity', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['app.record_revision_restore(text,bigint,bigint)', 'app.revision_restore_record(text,bigint,bigint)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.record_revision_restore(text,bigint,bigint)'),
            ('ductus_identity app.record_revision_restore(text,bigint,bigint)'),
            ('ductus_identity app.revision_restore_record(text,bigint,bigint)'),
            ('ductus_evidence app.revision_restore_record(text,bigint,bigint)') $$,
  'exact entry keeps the same narrow execution rights');
SELECT ok(NOT has_function_privilege('public', 'app.record_revision_restore(text,bigint,bigint)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'app.revision_restore_record(text,bigint,bigint)', 'EXECUTE'),
  'PUBLIC executes neither exact overload');

-- The positive teacher read does not alter the evidence chain used above.
SELECT is(pg_temp.versions('vesna'), 'empty', 'the outstanding request does not reveal the restores');
SELECT is(pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
  (SELECT id FROM evidence.submission_request WHERE document_id='doc-a' AND revision=8),pg_temp.h('d'))),
  'recorded','fixture: Ana hands in the restored revision');
SELECT is(pg_temp.versions('vesna'),pg_temp.versions('ana'),
  'teacher and owner see the same saved restore points under the submission cut');
SELECT matches(pg_temp.versions('vesna'),'8<1.*5<1.*4<2.*3<1',
  'the published history still names every restore through revision 8');
SELECT doesnt_match(pg_temp.versions('vesna'), '(^|,)c9(,|$)', 'the later private revision is absent');
SELECT is(pg_temp.versions('dora'), 'not_found', 'submission does not change the outsider result');

SELECT * FROM finish();
ROLLBACK;
