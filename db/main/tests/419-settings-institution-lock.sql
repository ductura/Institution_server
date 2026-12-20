-- POST-SRV-USTANOVA-ZADANO (Daniel 12. 12. 2026., settings and sounds): the
-- institution's administrator locks a personal key for every person of the
-- institution through the institution level of settings.value and its bound
-- (settings.set_value, no new table, no new function). A teacher, a student and
-- a person without a confirmed role write no row of the institution level and
-- read none of these keys there; a lock refuses every personal value of the
-- key (ZD409) and removes the personal rows it breaks, only in its own
-- institution. Personas of institution.inc; every person and value is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Ana's and Tomo's own rows, written as the owner, before any lock.
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), 'sound.enabled', 'true'),
       ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), 'display.reduced_motion', 'true'),
       ('personal', pg_temp.id('fak_b'), pg_temp.id('tomo'), 'sound.enabled', 'true');

-- Every row of the institution level, as "institution:key=value bound" in order.
CREATE FUNCTION pg_temp.institution_rows() RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(i.slug || ':' || v.key || '=' || v.value::text || ' ' || coalesce(v.bound::text, '-'),
                             ', ' ORDER BY i.slug, v.key), '')
  FROM settings.value v JOIN identity.institution i ON i.id = v.institution_id
  WHERE v.level = 'institution'
$$;

-- Every personal row of the table, as "person:key=value" in order.
CREATE FUNCTION pg_temp.stored() RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(p.name || ':' || v.key || '=' || v.value::text, ', '
                             ORDER BY p.name, v.key), '')
  FROM settings.value v JOIN person p ON p.id = v.user_id
  WHERE v.level = 'personal'
$$;

-- 1. A teacher, a student, a student in no course and a person whose teacher
-- role nobody confirmed write no institution row of a lockable key, neither a
-- lock nor a bare value.
SELECT is(left(pg_temp.ask(a.actor, format(
            $q$SELECT settings.set_value('institution', NULL, %L, %L, %L)::text$q$, k.key, k.value, b.bound)), 5),
          'ZD403', format('%s does not write %s at the institution level (bound %s)', a.actor, k.key, coalesce(b.bound, 'none')))
FROM (VALUES ('vesna'), ('marko'), ('ana'), ('dora'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (actor)
CROSS JOIN (VALUES
  ('sound.enabled', 'false'),
  ('messages.allow_from', '"institution"'),
  ('display.theme', '"system"'),
  ('locale.time_zone', '"Europe/Zagreb"'),
  ('notifications.email.rokovi', 'true')
) AS k (key, value)
CROSS JOIN (VALUES ('{"locked": true}'), (NULL)) AS b (bound);

SELECT is(pg_temp.institution_rows(), '', 'no institution row was written by them');

-- 2. Nor do they read the institution level of these keys: the level read is
-- the administrator's, and the editor read gives them only its two keys.
SELECT is(left(pg_temp.ask(a.actor, $q$SELECT count(*)::text FROM settings.read_values('institution', NULL)$q$), 5),
          'ZD403', format('%s does not read the institution level', a.actor))
FROM (VALUES ('vesna'), ('ana'), ('boris'), ('nina')) AS a (actor);

-- 3. The administrator locks sound off for fak-a. Ana's sound row breaks the
-- lock and is removed; her other row and Tomo's row of fak-b stay.
SELECT ok(pg_temp.ask('iva', $q$SELECT settings.set_value('institution', NULL, 'sound.enabled', 'false', '{"locked": true}')::text$q$)
          ~ '^[0-9]+$', 'iva locks sound.enabled off for her institution');
SELECT ok(pg_temp.ask('iva', $q$SELECT settings.set_value('institution', NULL, 'messages.allow_from', '"institution"', '{"locked": true}')::text$q$)
          ~ '^[0-9]+$', 'iva locks messages.allow_from for her institution');
SELECT is(pg_temp.institution_rows(),
  'fak-a:messages.allow_from="institution" {"locked": true}, fak-a:sound.enabled=false {"locked": true}',
  'the locks are rows of fak-a''s institution level');
SELECT is(pg_temp.stored(), 'ana:display.reduced_motion=true, tomo:sound.enabled=true',
  'the lock removes the personal rows of its key in its own institution only');

-- 4. Under the lock no person of fak-a writes the key, not even the locked
-- value; removing the own row is still allowed. fak-b is outside the lock.
SELECT is(left(pg_temp.ask(c.actor, format(
            $q$SELECT settings.set_value('personal', NULL, %L, %L)::text$q$, c.key, c.value)), 5),
          'ZD409', format('%s: %s=%s crosses the lock', c.actor, c.key, c.value))
FROM (VALUES
  ('ana', 'sound.enabled', 'true'),
  ('ana', 'sound.enabled', 'false'),
  ('vesna', 'sound.enabled', 'true'),
  ('iva', 'sound.enabled', 'true'),
  ('dora', 'messages.allow_from', '"staff"'),
  ('vesna', 'messages.allow_from', '"courses_and_mentors"')
) AS c (actor, key, value);
SELECT is(pg_temp.ask('ana', $q$SELECT coalesce(settings.set_value('personal', NULL, 'sound.enabled', NULL)::text, 'none')$q$),
  'none', 'removing a row ana no longer holds changes nothing');
SELECT ok(pg_temp.ask('tomo', $q$SELECT settings.set_value('personal', NULL, 'sound.enabled', 'false')::text$q$)
          ~ '^[0-9]+$', 'tomo of fak-b still writes sound.enabled');

-- 5. Lea, administrator of fak-b, writes only her own institution's row.
SELECT ok(pg_temp.ask('lea', $q$SELECT settings.set_value('institution', NULL, 'sound.enabled', NULL, NULL)::text$q$)
          IS NULL, 'lea removing sound.enabled touches no row of fak-a');
SELECT alike(pg_temp.institution_rows(), '%fak-a:sound.enabled=false {"locked": true}%',
  'fak-a''s lock is unchanged');

-- 6. A lock never reaches the system level or another administrator's view:
-- the person's own read still gives only the own rows.
SELECT is(pg_temp.ask('ana', $q$SELECT string_agg(key, ', ' ORDER BY key) FROM settings.read_values('personal', NULL)$q$),
  'display.reduced_motion', 'ana reads only her own personal rows under the lock');

-- 7. When the administrator removes the lock, the person writes the key again.
SELECT ok(pg_temp.ask('iva', $q$SELECT settings.set_value('institution', NULL, 'sound.enabled', NULL, NULL)::text$q$)
          ~ '^[0-9]+$', 'iva removes the lock');
SELECT ok(pg_temp.ask('ana', $q$SELECT settings.set_value('personal', NULL, 'sound.enabled', 'true')::text$q$)
          ~ '^[0-9]+$', 'ana turns sound on again');

SELECT * FROM finish();
ROLLBACK;
