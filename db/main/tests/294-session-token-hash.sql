-- SRV-WITHACTOR-LOG: the web process sends the SHA-256 of the session token
-- as app.session_token_hash, never the token itself. app.session_key() is
-- the one place that turns the settings into the key the session functions
-- look up; a hash that is set decides alone, and the raw token is read only
-- when no hash is set. Synthetic fixtures only.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL lc_messages TO 'C';
GRANT USAGE ON SCHEMA public TO ductus_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ductus_app;

SELECT plan(19);

INSERT INTO identity.institution (id, slug) VALUES
  ('00000000-0000-4000-8000-00000000294a', 'test-294-a'),
  ('00000000-0000-4000-8000-00000000294b', 'test-294-b');
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id) VALUES
  ('00000000-0000-4000-8000-0000000294a1', '00000000-0000-4000-8000-00000000294a', 'https://issuer.test', 'sub-294-a', 'a@test-294-a.invalid'),
  ('00000000-0000-4000-8000-0000000294b1', '00000000-0000-4000-8000-00000000294b', 'https://issuer.test', 'sub-294-b', 'b@test-294-b.invalid');

-- Tokens are 43 base64url characters; the stored value is their SHA-256.
CREATE TEMP TABLE tok (name text PRIMARY KEY, token text NOT NULL, hash text NOT NULL);
GRANT SELECT ON tok TO PUBLIC;
INSERT INTO tok
SELECT n, t, encode(sha256(convert_to(t, 'UTF8')), 'hex')
FROM (VALUES ('a', repeat('A', 43)), ('b', repeat('B', 43)), ('idle', repeat('I', 43))) AS v (n, t);

INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, expires_at, last_seen_at)
SELECT decode(t.hash, 'hex'), s.user_id::uuid, s.institution_id::uuid,
       s.created_at, now() + interval '1 hour', s.last_seen_at
FROM (VALUES
  ('a', '00000000-0000-4000-8000-0000000294a1', '00000000-0000-4000-8000-00000000294a',
   now(), now()),
  ('b', '00000000-0000-4000-8000-0000000294b1', '00000000-0000-4000-8000-00000000294b',
   now(), now()),
  ('idle', '00000000-0000-4000-8000-0000000294a1', '00000000-0000-4000-8000-00000000294a',
   now() - interval '10 minutes', now() - interval '5 minutes')
) AS s (name, user_id, institution_id, created_at, last_seen_at)
JOIN tok t USING (name);

-- 1. The helper: no PUBLIC or app EXECUTE, runs as its caller, pinned path.
SELECT ok(NOT has_function_privilege('ductus_app', 'app.session_key()', 'EXECUTE'),
  'ductus_app cannot call app.session_key()');
SELECT ok((SELECT NOT prosecdef AND proowner = 'ductus_identity'::regrole
                  AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = 'app.session_key()'::regprocedure),
  'app.session_key() is SECURITY INVOKER, owned by ductus_identity, with an empty search_path');

-- 2. current_actor() from the hash.
SET LOCAL ROLE ductus_app;
SELECT set_config('app.session_token', '', true);
SELECT set_config('app.session_token_hash', (SELECT hash FROM tok WHERE name = 'a'), true);
SELECT is(app.current_user_id(), '00000000-0000-4000-8000-0000000294a1'::uuid, 'hash A: user A');
SELECT is(app.current_institution_id(), '00000000-0000-4000-8000-00000000294a'::uuid, 'hash A: institution A');
SELECT set_config('app.session_token_hash', (SELECT hash FROM tok WHERE name = 'b'), true);
SELECT is(app.current_user_id(), '00000000-0000-4000-8000-0000000294b1'::uuid, 'hash B: user B, never A');

-- 3. Only 64 lowercase hex characters are a key.
SELECT set_config('app.session_token_hash', upper((SELECT hash FROM tok WHERE name = 'a')), true);
SELECT is(app.current_user_id(), NULL, 'upper-case hash: anonymous');
SELECT set_config('app.session_token_hash', left((SELECT hash FROM tok WHERE name = 'a'), 63), true);
SELECT is(app.current_user_id(), NULL, 'truncated hash: anonymous');
SELECT set_config('app.session_token_hash', (SELECT token FROM tok WHERE name = 'a'), true);
SELECT is(app.current_user_id(), NULL, 'raw token in the hash setting: anonymous');

-- 4. A hash that is set decides alone; the raw token counts only without one.
SELECT set_config('app.session_token', (SELECT token FROM tok WHERE name = 'b'), true);
SELECT set_config('app.session_token_hash', (SELECT hash FROM tok WHERE name = 'a'), true);
SELECT is(app.current_user_id(), '00000000-0000-4000-8000-0000000294a1'::uuid, 'hash A wins over raw token B');
SELECT set_config('app.session_token_hash', 'not-a-hash', true);
SELECT is(app.current_user_id(), NULL, 'a malformed hash is anonymous and does not fall back to the raw token');
SELECT set_config('app.session_token_hash', '', true);
SELECT is(app.current_user_id(), '00000000-0000-4000-8000-0000000294b1'::uuid, 'no hash: the raw token still works');
SELECT set_config('app.session_token', '', true);
SELECT is(app.current_user_id(), NULL, 'neither hash nor token: anonymous');

-- 5. The session functions read the same key.
SELECT set_config('app.session_token_hash', (SELECT hash FROM tok WHERE name = 'idle'), true);
SELECT is(identity.touch_current_session(), true, 'touch_current_session() records activity from the hash');
SELECT set_config('app.session_token_hash', (SELECT hash FROM tok WHERE name = 'a'), true);
SELECT is(identity.set_interface_locale('en'), 'en', 'set_interface_locale() writes for the hash');
SELECT is(identity.interface_locale(), 'en', 'interface_locale() reads it back');
SELECT ok(settings.set_value('personal', NULL, 'ui.size', '16') IS NOT NULL, 'set_value() writes for the hash');
SELECT is(identity.close_current_session(), true, 'close_current_session() closes the session of the hash');
SELECT is(app.current_user_id(), NULL, 'after logout hash A is anonymous');
SELECT is(identity.close_current_session(), false, 'a second logout is a no-op');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
