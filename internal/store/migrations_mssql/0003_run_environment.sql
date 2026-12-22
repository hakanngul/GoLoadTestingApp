-- 0003_run_environment (SQL Server): the environment a run was started in
-- (docs/environments-plan.md). '' for runs from before environments.
-- Mirrors migrations_sqlite/0014_run_environment.sql.

ALTER TABLE runs ADD environment NVARCHAR(200) NOT NULL CONSTRAINT runs_environment_df DEFAULT N'';
