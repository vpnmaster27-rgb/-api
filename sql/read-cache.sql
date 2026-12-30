CREATE TABLE IF NOT EXISTS public.read_revisions(source text PRIMARY KEY,version bigint NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS public.read_changes(source text NOT NULL,record_id text NOT NULL,version bigint NOT NULL,deleted boolean NOT NULL DEFAULT false,PRIMARY KEY(source,record_id));
CREATE INDEX IF NOT EXISTS read_changes_version_idx ON public.read_changes(source,version);
ALTER TABLE public.read_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.read_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.read_revisions,public.read_changes FROM anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.track_read_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE v bigint; key text;
BEGIN
  INSERT INTO public.read_revisions(source,version) VALUES(TG_TABLE_NAME,1)
    ON CONFLICT(source) DO UPDATE SET version=public.read_revisions.version+1 RETURNING version INTO v;
  IF TG_ARGV[0]='rows' THEN
    IF TG_OP='TRUNCATE' THEN
      UPDATE public.read_changes SET deleted=true,version=v WHERE source=TG_TABLE_NAME;
    ELSE
      IF TG_OP='DELETE' THEN key=OLD.id::text; ELSE key=NEW.id::text; END IF;
      INSERT INTO public.read_changes(source,record_id,version,deleted) VALUES(TG_TABLE_NAME,key,v,TG_OP='DELETE')
        ON CONFLICT(source,record_id) DO UPDATE SET version=EXCLUDED.version,deleted=EXCLUDED.deleted;
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.track_read_change() FROM PUBLIC,anon,authenticated,service_role;
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['task_work_times'] LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE',name);
    INSERT INTO public.read_revisions(source,version) VALUES(name,1) ON CONFLICT DO NOTHING;
    EXECUTE format('INSERT INTO public.read_changes(source,record_id,version,deleted) SELECT %L,id::text,1,false FROM public.%I ON CONFLICT DO NOTHING',name,name);
    EXECUTE format('DROP TRIGGER IF EXISTS track_read_rows ON public.%I',name);
    EXECUTE format('CREATE TRIGGER track_read_rows AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.track_read_change(''rows'')',name);
    EXECUTE format('DROP TRIGGER IF EXISTS track_read_truncate ON public.%I',name);
    EXECUTE format('CREATE TRIGGER track_read_truncate AFTER TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.track_read_change(''rows'')',name);
  END LOOP;
  FOREACH name IN ARRAY ARRAY['assets','asset_categories','asset_spaces','asset_floors','maintenance_asset_rules','work_order_assets'] LOOP
    INSERT INTO public.read_revisions(source,version) VALUES(name,1) ON CONFLICT DO NOTHING;
    EXECUTE format('DROP TRIGGER IF EXISTS track_read_catalog ON public.%I',name);
    EXECUTE format('CREATE TRIGGER track_read_catalog AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.track_read_change(''catalog'')',name);
  END LOOP;
END $$;

-- Stable stream names are revision keys, independent of relation names.
LOCK TABLE public.mechanical_work_orders IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.read_revisions(source,version) VALUES ('work_orders',1),('repair_tasks',1),('emergency_tasks',1) ON CONFLICT DO NOTHING;
INSERT INTO public.read_changes(source,record_id,version,deleted)
 SELECT CASE kind WHEN 'maintenance' THEN 'work_orders' WHEN 'repair' THEN 'repair_tasks' ELSE 'emergency_tasks' END,id,1,false
 FROM public.mechanical_work_orders WHERE kind<>'manual' ON CONFLICT DO NOTHING;
  CREATE OR REPLACE FUNCTION public.track_mechanical_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
    SET search_path=pg_catalog,pg_temp AS $cache$
  DECLARE src text; sources text[]; ver bigint;
  BEGIN
    IF TG_OP='TRUNCATE' THEN sources:=ARRAY['work_orders','repair_tasks','emergency_tasks'];
    ELSE
      IF TG_OP='UPDATE' AND (NEW.kind,NEW.id) IS DISTINCT FROM (OLD.kind,OLD.id) THEN
        RAISE EXCEPTION 'Order identity is immutable';
      END IF;
      IF TG_OP='UPDATE' AND NEW.remarks IS DISTINCT FROM OLD.remarks THEN
        IF (to_jsonb(NEW)-'remarks')=(to_jsonb(OLD)-'remarks') THEN RETURN NULL; END IF;
      END IF;
      src:=CASE coalesce(NEW.kind,OLD.kind) WHEN 'maintenance' THEN 'work_orders'
        WHEN 'repair' THEN 'repair_tasks' WHEN 'emergency' THEN 'emergency_tasks' END;
      IF src IS NULL THEN RETURN NULL; END IF;
      sources:=ARRAY[src];
    END IF;
    FOREACH src IN ARRAY sources LOOP
      INSERT INTO public.read_revisions(source,version) VALUES(src,1) ON CONFLICT(source)
        DO UPDATE SET version=public.read_revisions.version+1 RETURNING version INTO ver;
      IF TG_OP='TRUNCATE' THEN UPDATE public.read_changes SET deleted=true,version=ver WHERE source=src;
      ELSE
        INSERT INTO public.read_changes(source,record_id,version,deleted)
          VALUES(src,coalesce(NEW.id,OLD.id),ver,TG_OP='DELETE') ON CONFLICT(source,record_id)
          DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
      END IF;
    END LOOP;
    RETURN NULL;
  END $cache$;
  REVOKE ALL ON FUNCTION public.track_mechanical_order() FROM PUBLIC,anon,authenticated,service_role;
  DROP TRIGGER IF EXISTS track_read_rows ON public.mechanical_work_orders;
  CREATE TRIGGER track_read_rows AFTER INSERT OR DELETE OR UPDATE ON public.mechanical_work_orders
    FOR EACH ROW EXECUTE FUNCTION public.track_mechanical_order();
  DROP TRIGGER IF EXISTS track_read_truncate ON public.mechanical_work_orders;
  CREATE TRIGGER track_read_truncate AFTER TRUNCATE ON public.mechanical_work_orders
    FOR EACH STATEMENT EXECUTE FUNCTION public.track_mechanical_order();
