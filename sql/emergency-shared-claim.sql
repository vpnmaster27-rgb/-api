CREATE OR REPLACE FUNCTION public.initialize_emergency_dispatch() RETURNS trigger LANGUAGE plpgsql
SET search_path=public,pg_temp AS $$
BEGIN
  NEW.status := 'OPEN';
  NEW.payload := jsonb_build_object(
    'id','emergency-'||NEW.id::text,'externalEventId',NEW.external_event_id,'source','partner',
    'title',NEW.category||'｜'||NEW.location,'category',NEW.category,'item','外部異常通報',
    'date',to_char(NEW.occurred_at AT TIME ZONE 'Asia/Taipei','YYYY/MM/DD'),
    'occurredAt',NEW.occurred_at,'createdAt',(extract(epoch from coalesce(NEW.created_at,now()))*1000)::bigint,
    'location',NEW.location,'building',NEW.location,'severity',NEW.severity,
    'description',coalesce(NEW.description,''),'images',coalesce(NEW.images,'[]'::jsonb),
    'photo',coalesce(NEW.images->>0,''),'status','todo','mobileStatus','todo',
    'assignedToId',null,'assignedTo',null,'acceptedAt',null,'completedAt',null,
    'pausedMs',0,'pausedAt',null,'timeline',jsonb_build_array(jsonb_build_object(
      'time',(extract(epoch from now())*1000)::bigint,'text','外部異常通報：進入緊急異常共同待接取')));
  RETURN NEW;
END $$;
UPDATE public.emergency_tasks SET status='OPEN',revision=revision+1,updated_at=(extract(epoch from now())*1000)::bigint,
 payload=jsonb_set(jsonb_set(payload,'{status}','"todo"'::jsonb),'{mobileStatus}','"todo"'::jsonb)
 ||jsonb_build_object('timeline',coalesce(payload->'timeline','[]'::jsonb)||jsonb_build_array(jsonb_build_object('time',(extract(epoch from now())*1000)::bigint,'text','規則更新：開放所有人自行接取，主管可指派')))
 WHERE status='UNASSIGNED' AND payload->>'assignedToId' IS NULL;
