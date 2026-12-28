-- IDN-1-SRV: app.confirm_study_status refuses a fixed snapshot, in which it could miss a status
-- AAI or ISVU has given meanwhile. The level is chosen before the first statement, so this has a
-- file of its own; everything else is in 518-study-confirmation.sql.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lc_messages TO 'C';
CREATE EXTENSION IF NOT EXISTS pgtap;
SELECT plan(2);
SELECT is(current_setting('transaction_isolation'), 'repeatable read', 'this file runs under REPEATABLE READ');
SELECT throws_ok(
  $$ SELECT app.confirm_study_status(gen_random_uuid(), 'graduate', 1, 2) $$,
  '25000', 'read committed required', 'a confirmation needs READ COMMITTED');
SELECT * FROM finish();
ROLLBACK;
