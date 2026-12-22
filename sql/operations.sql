-- Run after asset-master.sql, schema.sql, repair-tasks.sql. No backfill of inferred events.
ALTER TABLE public.asset_facilities
 ADD COLUMN IF NOT EXISTS district text, ADD COLUMN IF NOT EXISTS owner_type text,
 ADD COLUMN IF NOT EXISTS site_type text, ADD COLUMN IF NOT EXISTS address text,
 ADD COLUMN IF NOT EXISTS short_name text, ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true,
 ADD COLUMN IF NOT EXISTS starts date, ADD COLUMN IF NOT EXISTS ends date,
 ADD COLUMN IF NOT EXISTS director bigint REFERENCES public.users(account);
CREATE TABLE IF NOT EXISTS public.ops_postings(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), facility_id text NOT NULL REFERENCES public.asset_facilities(id),
 account bigint NOT NULL REFERENCES public.users(account), kind text NOT NULL CHECK(kind IN ('主要','支援')),
 department text, duty text, manager bigint REFERENCES public.users(account), starts date NOT NULL, ends date,
 CHECK(ends IS NULL OR ends>=starts), UNIQUE(account,facility_id,starts));
CREATE TABLE IF NOT EXISTS public.ops_links(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity text NOT NULL, local_id text NOT NULL,
 origin text NOT NULL, external_id text NOT NULL, active boolean NOT NULL DEFAULT true,
 modified_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS ops_remote_key ON public.ops_links(entity,origin,external_id) WHERE active;
CREATE UNIQUE INDEX IF NOT EXISTS ops_local_key ON public.ops_links(entity,origin,local_id) WHERE active;
CREATE TABLE IF NOT EXISTS public.ops_sops(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL, title text NOT NULL, version text NOT NULL,
 facility_id text REFERENCES public.asset_facilities(id), asset_id uuid REFERENCES public.assets(id),
 category text, url text NOT NULL, active boolean NOT NULL DEFAULT true,
 published_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS ops_sop_version ON public.ops_sops(code,coalesce(facility_id,''),coalesce(asset_id::text,''),coalesce(category,''),version);
CREATE UNIQUE INDEX IF NOT EXISTS ops_sop_current ON public.ops_sops(code,coalesce(facility_id,''),coalesce(asset_id::text,''),coalesce(category,'')) WHERE active;
CREATE TABLE IF NOT EXISTS public.ops_events(
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL, task_id text NOT NULL, action text NOT NULL,
 previous_status text, status text, operator_name text, facility_id text, asset_id text, detail jsonb,
 occurred_at bigint NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX IF NOT EXISTS ops_history ON public.ops_events(kind,task_id,seq);
CREATE TABLE IF NOT EXISTS public.ops_files(
 id uuid PRIMARY KEY, kind text NOT NULL, task_id text NOT NULL, stage text NOT NULL, author bigint NOT NULL,
 mime text NOT NULL, content bytea NOT NULL, preview bytea NOT NULL, captured_at bigint, uploaded_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS ops_file_task ON public.ops_files(kind,task_id);
-- Manual alerts have no lamp, sensor ID, or physical control workflow.
CREATE TABLE IF NOT EXISTS public.manual_emergencies(
 id uuid PRIMARY KEY, payload jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
 status text NOT NULL, updated_at bigint NOT NULL);
CREATE INDEX IF NOT EXISTS manual_owner ON public.manual_emergencies ((payload->>'assignedToId'));
CREATE TABLE IF NOT EXISTS public.ops_receipts(
 account bigint NOT NULL, op_id uuid NOT NULL, task_id text NOT NULL, action text NOT NULL, PRIMARY KEY(account,op_id));
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['manual_emergencies','ops_postings','ops_links','ops_sops','ops_events','ops_files','ops_receipts'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON public.%I FROM anon,authenticated,service_role',t);
 END LOOP;
END $$;

-- Store only event fields, never photos or a full copy of the task.
CREATE OR REPLACE FUNCTION public.ops_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 p jsonb; oldp jsonb; prior text; current_state text; label text; actor text; last_event jsonb;
 stamp bigint := floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF TG_OP <> 'INSERT' THEN oldp:=OLD.payload::jsonb; END IF;
 IF TG_OP = 'DELETE' THEN p:=oldp; ELSE p:=NEW.payload::jsonb; END IF;
 prior:=coalesce(oldp->>'mobileStatus',oldp->>'status');
 current_state:=coalesce(p->>'mobileStatus',p->>'status');
 actor:=coalesce(p->>'lastModifiedBy',p->>'assignedTo',p->>'technicianName');
 IF TG_OP='DELETE' THEN label:='移除'; actor:=null;
 ELSIF TG_OP='INSERT' THEN label:=CASE WHEN p->>'legacyImport'='true' THEN '歷史匯入' ELSE '建單' END; actor:=p->>'assignedBy';
 ELSIF p#>'{sensorCase,history}' IS DISTINCT FROM oldp#>'{sensorCase,history}' AND p#>'{sensorCase,history}' IS NOT NULL THEN
  last_event:=p#>'{sensorCase,history,-1}';
  label:=coalesce(last_event->>'type','感測器'); actor:=coalesce(last_event->>'by',last_event->>'name',last_event->>'account');
 ELSIF p->>'transferredAt' IS DISTINCT FROM oldp->>'transferredAt' THEN label:='轉派'; actor:=p->>'transferredBy';
 ELSIF current_state='done' AND prior IS DISTINCT FROM current_state THEN label:='完工';
 ELSIF current_state='parts' AND prior IS DISTINCT FROM current_state THEN label:='暫停';
 ELSIF prior='parts' AND prior IS DISTINCT FROM current_state THEN label:='恢復';
 ELSIF p->>'acceptedAt' IS DISTINCT FROM oldp->>'acceptedAt' AND p->>'acceptedAt' IS NOT NULL THEN label:='接單';
 ELSIF p->>'assignedToId' IS DISTINCT FROM oldp->>'assignedToId' OR p->>'technicianId' IS DISTINCT FROM oldp->>'technicianId' THEN label:='指派';
 ELSIF p IS DISTINCT FROM oldp THEN label:='更新';
 ELSE RETURN NULL; END IF;
 IF TG_TABLE_NAME='repair_tasks' AND TG_OP<>'DELETE' AND p->>'operationAt' ~ '^[0-9]{13}$' THEN stamp:=(p->>'operationAt')::bigint; END IF;
 INSERT INTO public.ops_events(kind,task_id,action,previous_status,status,operator_name,facility_id,asset_id,detail,occurred_at)
 VALUES(TG_ARGV[0],coalesce(NEW.id,OLD.id)::text,label,prior,current_state,actor,
 coalesce(p->>'facilityId',p->>'routineFacilityId',p->>'propertyId'),p->>'assetId',
 jsonb_strip_nulls(jsonb_build_object('title',p->>'title','account',p->>'assignedToId','source',p->>'source',
 'target',p->>'assignedTo','sensor',last_event->>'sensorId','cycle',last_event->>'cycle','reason',coalesce(last_event->>'reason',last_event->>'note'),'simulated',last_event->>'simulated')),stamp);
 RETURN NULL;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['repair_tasks','work_orders','emergency_tasks','manual_emergencies'] LOOP
 IF to_regclass('public.'||t) IS NOT NULL THEN
 EXECUTE format('DROP TRIGGER IF EXISTS capture_ops ON public.%I',t);
 EXECUTE format('CREATE TRIGGER capture_ops AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.ops_capture(%L)',t, CASE t WHEN 'repair_tasks' THEN 'repair' WHEN 'work_orders' THEN 'maintenance' WHEN 'manual_emergencies' THEN 'manual' ELSE 'emergency' END);
 END IF;
 END LOOP;
END $$;
