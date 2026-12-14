-- Session-bound proof and the operator policy reader. The auth role is the
-- trusted signature-verifying server, not a browser or an application SQL
-- caller. Cryptographic assertions and races run in the HTTP/PG suites.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'session_webauthn_confirmation has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.session_webauthn_confirmation'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'session_webauthn_confirmation'),
  'session_webauthn_confirmation_owner ALL ductus_identity', 'only the owner has a policy');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.session_webauthn_confirmation', p.priv)
                      AND r.rolname <> 'ductus_identity' $$,
  'no application or authentication role reads or writes the proof table');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'the owner keeps no CREATE privilege after migration');
SELECT is_empty($$ SELECT r.rolname FROM pg_roles r
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper
                      AND has_function_privilege(r.rolname, 'identity.confirm_webauthn_session(bytea,bytea,bigint)', 'EXECUTE')
                      AND NOT pg_has_role(r.oid, 'ductus_auth', 'USAGE') AND r.rolname <> 'ductus_identity' $$,
  'only auth and the definer owner execute confirmation');
SELECT ok(NOT has_function_privilege('public', 'identity.confirm_webauthn_session(bytea,bytea,bigint)', 'EXECUTE'),
  'public cannot confirm');
SELECT ok(NOT has_function_privilege('ductus_auth', 'app.operator_session_state()', 'EXECUTE')
          AND NOT has_function_privilege('public', 'app.operator_session_state()', 'EXECUTE')
          AND has_function_privilege('ductus_app', 'app.operator_session_state()', 'EXECUTE'),
  'the state reader belongs to the application, not auth or public');
SELECT is(left(pg_temp.ask('ana', $$ SELECT identity.confirm_webauthn_session(decode(repeat('00',32),'hex'),'\x01',1)::text $$), 5),
  '42501', 'an application SQL caller cannot fake signature confirmation');

INSERT INTO identity.webauthn_credential (user_id,institution_id,credential_id,public_key)
VALUES (pg_temp.id('ana'),pg_temp.id('fak_a'),'\x01','\x0102'),
       (pg_temp.id('tomo'),pg_temp.id('fak_b'),'\x02','\x0304');
INSERT INTO identity.platform_operator (user_id,institution_id)
VALUES (pg_temp.id('ana'),pg_temp.id('fak_a'));
CREATE FUNCTION pg_temp.confirm(p_actor text, p_credential bytea, p_count bigint) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth','anon',format(
    'SELECT identity.confirm_webauthn_session(%L::bytea,%L::bytea,%s)::text',
    sha256(convert_to(t.token,'UTF8')),p_credential,coalesce(p_count::text,'NULL')))
    FROM tok t WHERE t.name=p_actor
$$;

SELECT is(pg_temp.ask('ana','SELECT app.operator_session_state()'), 'unconfirmed',
  'listed account without a proof is unconfirmed');
SELECT is(pg_temp.ask(a.name,'SELECT app.operator_session_state()'), 'not_listed',
  a.name || ' has no operator authority from an ordinary role')
FROM person a WHERE a.name <> 'ana';
SELECT is(left(pg_temp.ask(a.name,'SELECT app.operator_session_state()'),5), 'ZD401',
  a.name || ' has no live session')
FROM (VALUES ('anon'),('unknown'),('closed'),('expired')) a(name);
SELECT is(left(pg_temp.confirm(a.name,'\x01',1),5), 'ZD401', a.name || ' cannot confirm')
FROM (VALUES ('unknown'),('closed'),('expired')) a(name);
SELECT is(left(pg_temp.confirm('ana','\x02',1),5), 'ZD403', 'another institution key cannot confirm');
SELECT is(left(pg_temp.confirm('ana','\x99',1),5), 'ZD403', 'an unknown key has the same refusal');
SELECT is(left(pg_temp.confirm('ana',c.id,c.counter),5), 'ZD422', c.label)
FROM (VALUES (NULL::bytea,1::bigint,'missing credential'),('\x',1,'empty credential'),
             ('\x01',NULL,'missing counter'),('\x01',-1,'negative counter'),
             ('\x01',4294967296,'counter above uint32')) c(id,counter,label);

SELECT is(pg_temp.ask('ana',$$ SELECT identity.use_webauthn_credential('\x01',1)::text $$), '',
  'the existing counter-only RPC still works');
SELECT is(pg_temp.ask('ana','SELECT app.operator_session_state()'), 'unconfirmed',
  'counter use and last_used_at alone grant no operator proof');
SELECT is(pg_temp.confirm('ana','\x01',2), 'true', 'the trusted verifier confirms');
SELECT is(pg_temp.ask('ana','SELECT app.operator_session_state()'), 'confirmed',
  'the listed account and confirmed session pass');
SELECT ok((SELECT f.expires_at=f.confirmed_at+interval '15 minutes' AND f.expires_at<=s.expires_at
             FROM identity.session_webauthn_confirmation f JOIN identity.session s ON s.id=f.session_id),
  'proof has a 15 minute bound and does not outlive the session');
SELECT is(left(pg_temp.confirm('ana','\x01',2),5), 'ZD409', 'a replayed counter cannot refresh the proof');
SELECT is((SELECT count(*)::integer FROM identity.session_webauthn_confirmation),1,
  'a replay did not create an extra proof');

INSERT INTO tok VALUES ('other', repeat('O',43));
INSERT INTO identity.session (token_hash,user_id,institution_id,expires_at)
SELECT sha256(convert_to(t.token,'UTF8')),pg_temp.id('ana'),pg_temp.id('fak_a'),clock_timestamp()+interval '2 minutes'
  FROM tok t WHERE t.name='other';
SELECT is(pg_temp.ask('other','SELECT app.operator_session_state()'), 'unconfirmed',
  'another session of the same operator inherits no proof');
SELECT is(pg_temp.confirm('other','\x01',3), 'true', 'the other session needs its own assertion');
SELECT ok((SELECT f.expires_at=s.expires_at FROM identity.session_webauthn_confirmation f
             JOIN identity.session s ON s.id=f.session_id JOIN tok t ON s.token_hash=sha256(convert_to(t.token,'UTF8'))
            WHERE t.name='other'), 'short session expiry caps proof expiry');

UPDATE identity.session_webauthn_confirmation SET confirmed_at=clock_timestamp()-interval '16 minutes',
  expires_at=clock_timestamp()-interval '2 minutes'
 WHERE session_id=(SELECT s.id FROM identity.session s JOIN tok t ON s.token_hash=sha256(convert_to(t.token,'UTF8')) WHERE t.name='ana');
SELECT is(pg_temp.ask('ana','SELECT app.operator_session_state()'), 'unconfirmed', 'expired proof is refused');
SELECT is(pg_temp.confirm('ana','\x01',4), 'true', 'a new assertion refreshes an expired proof');
UPDATE identity.webauthn_credential SET revoked_at=clock_timestamp() WHERE credential_id='\x01';
SELECT is(pg_temp.ask('ana','SELECT app.operator_session_state()'), 'unconfirmed', 'revoking the key invalidates proof immediately');
SELECT is(left(pg_temp.confirm('ana','\x01',5),5), 'ZD403', 'a revoked key cannot confirm again');
UPDATE identity.webauthn_credential SET revoked_at=NULL WHERE credential_id='\x01';
UPDATE identity.platform_operator SET revoked_at=clock_timestamp() WHERE user_id=pg_temp.id('ana');
SELECT is(pg_temp.ask('ana','SELECT app.operator_session_state()'), 'not_listed', 'revoking membership wins over a fresh proof');
SELECT is(pg_temp.ask('ana','SELECT identity.close_current_session()::text'), 'true', 'operator session logs out');
SELECT is(left(pg_temp.ask('ana','SELECT app.operator_session_state()'),5), 'ZD401', 'logout invalidates the stored proof');
DELETE FROM identity.session WHERE user_id=pg_temp.id('ana');
SELECT is((SELECT count(*)::integer FROM identity.session_webauthn_confirmation),0,
  'session retention removes its proof without blocking deletion');

SELECT * FROM finish();
ROLLBACK;
