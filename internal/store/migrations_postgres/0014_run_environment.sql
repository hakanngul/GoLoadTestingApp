-- 0014_run_environment (PostgreSQL): the environment a run was started in
-- (docs/environments-plan.md). '' for runs from before environments.

ALTER TABLE runs ADD COLUMN environment text NOT NULL DEFAULT '';
