ALTER TABLE public.emergency_tasks ADD COLUMN payload jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.emergency_tasks ADD COLUMN revision integer NOT NULL DEFAULT 1;
ALTER TABLE public.emergency_tasks ADD COLUMN updated_at bigint NOT NULL DEFAULT (extract(epoch from now())*1000)::bigint;

CREATE FUNCTION public.initialize_emergency_dispatch() RETURNS trigger LANGUAGE plpgsql
SET search_path=public,pg_temp AS $$
BEGIN
  NEW.status := 'UNASSIGNED';
  NEW.payload := jsonb_build_object(
    'id','emergency-'||NEW.id::text,'externalEventId',NEW.external_event_id,'source','partner',
    'title',NEW.category||'｜'||NEW.location,'category',NEW.category,'item','外部異常通報',
    'date',to_char(NEW.occurred_at AT TIME ZONE 'Asia/Taipei','YYYY/MM/DD'),
    'occurredAt',NEW.occurred_at,'createdAt',(extract(epoch from coalesce(NEW.created_at,now()))*1000)::bigint,
    'location',NEW.location,'building',NEW.location,'severity',NEW.severity,
    'description',coalesce(NEW.description,''),'images',coalesce(NEW.images,'[]'::jsonb),
    'photo',coalesce(NEW.images->>0,''),'status','unassigned','mobileStatus','unassigned',
    'assignedToId',null,'assignedTo',null,'acceptedAt',null,'completedAt',null,
    'pausedMs',0,'pausedAt',null,'timeline',jsonb_build_array(jsonb_build_object(
      'time',(extract(epoch from now())*1000)::bigint,'text','外部異常通報：進入主管未分派')));
  RETURN NEW;
END $$;
CREATE TRIGGER initialize_emergency_dispatch BEFORE INSERT ON public.emergency_tasks
FOR EACH ROW EXECUTE FUNCTION public.initialize_emergency_dispatch();

-- Populate the already received events using the same initialization logic.
DO $$ DECLARE r public.emergency_tasks%ROWTYPE; BEGIN
  FOR r IN SELECT * FROM public.emergency_tasks WHERE payload='{}'::jsonb FOR UPDATE LOOP
    UPDATE public.emergency_tasks SET status='UNASSIGNED',payload=jsonb_build_object(
      'id','emergency-'||r.id::text,'externalEventId',r.external_event_id,'source','partner',
      'title',r.category||'｜'||r.location,'category',r.category,'item','外部異常通報',
      'date',to_char(r.occurred_at AT TIME ZONE 'Asia/Taipei','YYYY/MM/DD'),
      'occurredAt',r.occurred_at,'createdAt',(extract(epoch from coalesce(r.created_at,now()))*1000)::bigint,
      'location',r.location,'building',r.location,'severity',r.severity,
      'description',coalesce(r.description,''),'images',coalesce(r.images,'[]'::jsonb),
      'photo',coalesce(r.images->>0,''),'status','unassigned','mobileStatus','unassigned',
      'assignedToId',null,'assignedTo',null,'acceptedAt',null,'completedAt',null,'pausedMs',0,'pausedAt',null,
      'timeline',jsonb_build_array(jsonb_build_object('time',(extract(epoch from now())*1000)::bigint,
        'text','外部異常通報：進入主管未分派'))) WHERE id=r.id;
  END LOOP;
END $$;
