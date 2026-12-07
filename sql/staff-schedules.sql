CREATE TABLE IF NOT EXISTS public.staff_schedule_days (
  work_date date PRIMARY KEY,
  source_name text NOT NULL,
  source_digest text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.staff_schedules (
  work_date date NOT NULL REFERENCES public.staff_schedule_days(work_date) ON DELETE CASCADE,
  account bigint NOT NULL REFERENCES public.users(account) ON DELETE CASCADE,
  building text NOT NULL,
  shift_code text NOT NULL,
  is_working boolean NOT NULL,
  start_minute integer,
  end_minute integer,
  PRIMARY KEY(work_date,account),
  CHECK ((is_working AND start_minute IS NOT NULL AND end_minute IS NOT NULL AND start_minute BETWEEN 0 AND 1439 AND end_minute BETWEEN 1 AND 2880 AND end_minute>start_minute)
    OR (NOT is_working AND start_minute IS NULL AND end_minute IS NULL))
);
ALTER TABLE public.staff_schedule_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_schedules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_schedule_days,public.staff_schedules FROM anon,authenticated,service_role;
