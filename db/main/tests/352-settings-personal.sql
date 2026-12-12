-- POST-SRV-OSOBNO-TEMELJ (Daniel 12. 12. 2026., settings and sounds): the
-- personal settings of GET and PATCH /api/v1/settings/personal are rows of
-- settings.value at the personal level, read through settings.read_values and
-- written through settings.set_value (no new table, no new function). Another
-- person's personal row is neither visible nor changeable: the person always
-- comes from the session, never from a parameter, and the web process holds no
-- right on the table itself. Several writes in one transaction are all or
-- none. Personas of institution.inc, plus Boris as network engineer of fak-a;
-- every person and value is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by, appointed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), pg_temp.id('iva'), now() - interval '1 day');

-- Vesna's and Tomo's own rows, written as the owner.
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('vesna'), 'notifications.email', 'false'),
       ('personal', pg_temp.id('fak_b'), pg_temp.id('tomo'), 'notifications.email', 'false');

-- The personal rows p_actor reads, as "key=value" in order; '' for none.
CREATE FUNCTION pg_temp.mine(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor,
    $q$SELECT string_agg(key || '=' || value::text, ', ' ORDER BY key)
       FROM settings.read_values('personal', NULL)$q$), '')
$$;

-- Every personal row of the table, as "person:key=value" in order.
CREATE FUNCTION pg_temp.stored() RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(p.name || ':' || v.key || '=' || v.value::text, ', '
                             ORDER BY p.name, v.key), '')
  FROM settings.value v JOIN person p ON p.id = v.user_id
  WHERE v.level = 'personal'
$$;

-- 1. Student, teacher, administrator and network engineer each write their own row.
SELECT ok(pg_temp.ask(c.actor, format(
            $q$SELECT settings.set_value('personal', NULL, 'display.reduced_motion', %L)::text$q$, c.value))
          ~ '^[0-9]+$', format('%s writes their own personal row', c.actor))
FROM (VALUES ('ana', 'true'), ('vesna', 'false'), ('iva', 'true'), ('boris', 'true')) AS c (actor, value);

-- 2. Each reads exactly their own rows and nobody else's.
SELECT is(pg_temp.mine(c.actor), c.expected, format('%s reads only their own personal rows', c.actor))
FROM (VALUES
  ('ana', 'display.reduced_motion=true'),
  ('vesna', 'display.reduced_motion=false, notifications.email=false'),
  ('iva', 'display.reduced_motion=true'),
  ('boris', 'display.reduced_motion=true'),
  ('tomo', 'notifications.email=false'),
  ('dora', '')
) AS c (actor, expected);

-- 3. A write of a key another person holds makes the writer's own row and
-- leaves the other's as it was; removing removes only the caller's own row.
SELECT ok(pg_temp.ask('ana', $q$SELECT settings.set_value('personal', NULL, 'notifications.email', 'true')::text$q$)
          ~ '^[0-9]+$', 'ana writes notifications.email, which vesna and tomo hold too');
SELECT ok(pg_temp.ask('dora', $q$SELECT coalesce(settings.set_value('personal', NULL, 'notifications.email', NULL)::text, 'none')$q$)
          = 'none', 'dora removing a row she does not hold changes nothing');
SELECT is(pg_temp.stored(),
  'ana:display.reduced_motion=true, ana:notifications.email=true, boris:display.reduced_motion=true, '
  || 'iva:display.reduced_motion=true, tomo:notifications.email=false, '
  || 'vesna:display.reduced_motion=false, vesna:notifications.email=false',
  'every other person''s personal row is unchanged');
SELECT ok(pg_temp.ask('ana', $q$SELECT settings.set_value('personal', NULL, 'notifications.email', NULL)::text$q$)
          ~ '^[0-9]+$', 'ana removes her own notifications.email');
SELECT is(pg_temp.stored(),
  'ana:display.reduced_motion=true, boris:display.reduced_motion=true, '
  || 'iva:display.reduced_motion=true, tomo:notifications.email=false, '
  || 'vesna:display.reduced_motion=false, vesna:notifications.email=false',
  'removing removes only the caller''s own row');

-- 4. The web process cannot reach the table around the functions.
SELECT is(left(pg_temp.ask('ana', c.sql), 5), '42501', c.label)
FROM (VALUES
  ($q$SELECT count(*)::text FROM settings.value$q$, 'ductus_app reads no row of settings.value'),
  ($q$UPDATE settings.value SET value = 'true' WHERE user_id = {vesna} RETURNING 'x'$q$,
   'ductus_app changes no row of settings.value'),
  ($q$DELETE FROM settings.value WHERE user_id = {vesna} RETURNING 'x'$q$,
   'ductus_app deletes no row of settings.value'),
  ($q$INSERT INTO settings.value (level, institution_id, user_id, key, value)
      VALUES ('personal', {fak_a}, {vesna}, 'display.reduced_motion', 'true') RETURNING 'x'$q$,
   'ductus_app writes no row for another person')
) AS c (sql, label);

-- 5. Several writes in one transaction are all or none: an institution lock
-- on the second key refuses it (ZD409), and the first is undone with it.
INSERT INTO settings.value (level, institution_id, key, value, bound)
VALUES ('institution', pg_temp.id('fak_a'), 'notifications.email', 'true', '{"locked": true}');
SELECT is(left(pg_temp.ask('boris',
  $q$SELECT concat(settings.set_value('personal', NULL, 'display.reduced_motion', 'false'), ',',
                   settings.set_value('personal', NULL, 'notifications.email', 'false'))$q$), 5),
  'ZD409', 'the second write crosses the institution lock');
SELECT is(pg_temp.mine('boris'), 'display.reduced_motion=true',
  'the first write of the refused transaction is undone');
SELECT ok(pg_temp.ask('tomo', $q$SELECT settings.set_value('personal', NULL, 'display.reduced_motion', 'true')::text$q$)
          ~ '^[0-9]+$', 'fak-b is outside fak-a''s lock');

-- 6. Without a live session nothing is read or written.
SELECT is(left(pg_temp.ask(c.actor, c.sql), 5), 'ZD401', format('%s: %s', c.actor, c.label))
FROM (VALUES
  ('expired', $q$SELECT count(*)::text FROM settings.read_values('personal', NULL)$q$, 'no read'),
  ('closed', $q$SELECT count(*)::text FROM settings.read_values('personal', NULL)$q$, 'no read'),
  ('unknown', $q$SELECT settings.set_value('personal', NULL, 'display.reduced_motion', 'true')::text$q$, 'no write')
) AS c (actor, sql, label);

SELECT * FROM finish();
ROLLBACK;
