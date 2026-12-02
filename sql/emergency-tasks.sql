CREATE TABLE public.emergency_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_event_id text UNIQUE NOT NULL,
  category text NOT NULL,
  occurred_at timestamptz NOT NULL,
  location text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('YELLOW','RED')),
  description text DEFAULT '',
  images jsonb DEFAULT '[]'::jsonb,
  status text DEFAULT 'DISPATCHING',
  created_at timestamptz DEFAULT now(),
  CONSTRAINT emergency_tasks_images_array CHECK (images IS NULL OR jsonb_typeof(images)='array')
);
ALTER TABLE public.emergency_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.emergency_tasks FROM anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.emergency_tasks TO service_role;
