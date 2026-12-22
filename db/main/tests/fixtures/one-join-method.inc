-- pg_temp.ask with one join method left to the planner ('nestloop', 'hashjoin' or
-- 'mergejoin'). Any join over an empty table may never run its other
-- side, so a refusal raised only there turns into an empty answer. A test that
-- does not choose the plan passes or fails by chance.
CREATE FUNCTION pg_temp.ask_by(p_method text, p_actor text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_method text;
  v_result text;
BEGIN
  FOREACH v_method IN ARRAY ARRAY['nestloop', 'hashjoin', 'mergejoin'] LOOP
    PERFORM set_config('enable_' || v_method, CASE WHEN v_method = p_method THEN 'on' ELSE 'off' END, true);
  END LOOP;
  v_result := pg_temp.ask(p_actor, p_sql);
  FOREACH v_method IN ARRAY ARRAY['nestloop', 'hashjoin', 'mergejoin'] LOOP
    PERFORM set_config('enable_' || v_method, 'on', true);
  END LOOP;
  RETURN v_result;
END
$$;
