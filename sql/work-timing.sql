CREATE TABLE IF NOT EXISTS public.task_work_times (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_title TEXT NOT NULL,
  task_kind TEXT NOT NULL CHECK(task_kind IN ('routine','nonroutine')),
  account BIGINT NOT NULL,
  employee_name TEXT NOT NULL,
  started_at DOUBLE PRECISION,
  completed_at DOUBLE PRECISION,
  revision INTEGER NOT NULL,
  status TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS task_work_times_report_idx ON public.task_work_times(task_kind,task_title,account);
ALTER TABLE public.task_work_times ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.task_work_times FROM anon,authenticated,service_role;

-- Add pause-aware timing to existing installations.
ALTER TABLE public.task_work_times ADD COLUMN IF NOT EXISTS paused_ms DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE public.task_work_times ADD COLUMN IF NOT EXISTS paused_at DOUBLE PRECISION;
