CREATE TABLE IF NOT EXISTS public.asset_facilities (
  id TEXT PRIMARY KEY, external_code TEXT NOT NULL UNIQUE, name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS public.asset_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  source_file TEXT NOT NULL, source_sha256 TEXT NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(facility_id,source_sha256)
);
CREATE TABLE IF NOT EXISTS public.asset_floors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  name TEXT NOT NULL, category TEXT, level_order NUMERIC, mezzanine_order NUMERIC,
  source_row INTEGER NOT NULL, source_data JSONB NOT NULL,
  import_id UUID NOT NULL REFERENCES public.asset_imports(id), UNIQUE(facility_id,name)
);
CREATE TABLE IF NOT EXISTS public.asset_spaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  floor_id UUID NOT NULL REFERENCES public.asset_floors(id),
  source_name TEXT NOT NULL, display_name TEXT NOT NULL, category TEXT,
  source_row INTEGER NOT NULL, source_data JSONB NOT NULL,
  import_id UUID NOT NULL REFERENCES public.asset_imports(id), UNIQUE(facility_id,source_name)
);
CREATE TABLE IF NOT EXISTS public.asset_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  name TEXT NOT NULL, description TEXT, source_data JSONB NOT NULL,
  import_id UUID NOT NULL REFERENCES public.asset_imports(id), UNIQUE(facility_id,name)
);
CREATE TABLE IF NOT EXISTS public.asset_models (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  category_id UUID REFERENCES public.asset_categories(id),
  manufacturer TEXT NOT NULL, model_number TEXT NOT NULL, description TEXT,
  source_row INTEGER NOT NULL, source_data JSONB NOT NULL,
  import_id UUID NOT NULL REFERENCES public.asset_imports(id), UNIQUE(facility_id,manufacturer,model_number)
);
CREATE TABLE IF NOT EXISTS public.assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  source_key TEXT NOT NULL, name TEXT NOT NULL,
  space_id UUID NOT NULL REFERENCES public.asset_spaces(id),
  category_id UUID NOT NULL REFERENCES public.asset_categories(id),
  model_id UUID REFERENCES public.asset_models(id),
  manufacturer TEXT, model_number TEXT, tag_number TEXT, serial_number TEXT, property_number TEXT,
  description TEXT, property_memo TEXT, active BOOLEAN NOT NULL DEFAULT TRUE,
  source_row INTEGER NOT NULL, source_data JSONB NOT NULL,
  import_id UUID NOT NULL REFERENCES public.asset_imports(id), UNIQUE(facility_id,source_key)
);
CREATE INDEX IF NOT EXISTS assets_space_idx ON public.assets(space_id);
CREATE INDEX IF NOT EXISTS assets_category_idx ON public.assets(category_id);
CREATE TABLE IF NOT EXISTS public.maintenance_asset_rules (
  facility_id TEXT NOT NULL REFERENCES public.asset_facilities(id),
  task_title TEXT NOT NULL, category_id UUID NOT NULL REFERENCES public.asset_categories(id),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY(facility_id,task_title)
);
CREATE TABLE IF NOT EXISTS public.work_order_assets (
  work_order_id TEXT NOT NULL REFERENCES public.mechanical_work_orders(maintenance_id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES public.assets(id),
  match_source TEXT NOT NULL CHECK(match_source IN ('rule','explicit')),
  PRIMARY KEY(work_order_id,asset_id)
);
CREATE INDEX IF NOT EXISTS work_order_assets_asset_idx ON public.work_order_assets(asset_id);
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['asset_facilities','asset_imports','asset_floors','asset_spaces','asset_categories','asset_models','assets','maintenance_asset_rules','work_order_assets'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon,authenticated,service_role',t);
  END LOOP;
END $$;
