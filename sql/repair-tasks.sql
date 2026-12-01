-- Accessed through authenticated Render API only, never through the public Data API.
CREATE TABLE IF NOT EXISTS public.repair_tasks (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS repair_tasks_owner_idx ON public.repair_tasks ((payload->>'assignedToId'));
ALTER TABLE public.repair_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.repair_tasks FROM anon, authenticated, service_role;
