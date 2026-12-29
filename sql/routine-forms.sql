-- Provision during db:maintenance. Importing a workbook requires DML only.
CREATE TABLE IF NOT EXISTS public.routine_forms (
  template_id uuid PRIMARY KEY REFERENCES public.routine_templates(id),
  version text NOT NULL,
  questions jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS public.routine_form_submissions (
  task_id text PRIMARY KEY,
  template_id uuid NOT NULL,
  version text NOT NULL,
  questions jsonb NOT NULL,
  answers jsonb NOT NULL,
  account text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.routine_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.routine_form_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.routine_forms,public.routine_form_submissions FROM PUBLIC,anon,authenticated,service_role;
