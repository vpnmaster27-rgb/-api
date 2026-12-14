ALTER TABLE public.assets ADD COLUMN IF NOT EXISTS maintenance_minutes integer
  CHECK (maintenance_minutes > 0);

CREATE TABLE IF NOT EXISTS public.routine_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id text NOT NULL REFERENCES public.asset_facilities(id),
  name text NOT NULL UNIQUE,
  cycle text NOT NULL CHECK (cycle IN ('日','週','月','季','半年','年')),
  people integer NOT NULL CHECK (people > 0),
  legacy_minutes integer CHECK (legacy_minutes > 0),
  source text NOT NULL DEFAULT '系統管理員'
);
ALTER TABLE public.routine_templates
  ADD COLUMN IF NOT EXISTS dispatch_time text NOT NULL DEFAULT '08:00'
    CHECK (dispatch_time ~ '^([01][0-9]|2[0-3]):(00|30)$'),
  ADD COLUMN IF NOT EXISTS manual_minutes integer CHECK (manual_minutes > 0),
  ADD COLUMN IF NOT EXISTS explicit_assets boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edited boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS public.routine_template_assets (
  template_id uuid NOT NULL REFERENCES public.routine_templates(id),
  asset_id uuid NOT NULL REFERENCES public.assets(id),
  PRIMARY KEY (template_id, asset_id)
);
ALTER TABLE public.routine_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.routine_template_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.routine_templates, public.routine_template_assets FROM anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.maintenance_master_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT now(),
  operator text NOT NULL DEFAULT '系統管理員',
  section text NOT NULL, record_id text NOT NULL, changed_fields text[] NOT NULL
);
ALTER TABLE public.maintenance_master_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.maintenance_master_changes FROM anon, authenticated, service_role;

-- The existing annual maintenance plan belongs to the imported p7 facility.
INSERT INTO public.routine_templates (facility_id,name,cycle,people,legacy_minutes,source)
SELECT f.id, t.* FROM public.asset_facilities f CROSS JOIN (VALUES
  ('水電度數紀錄表','日',1,60,'水電每日度數紀錄表'),
  ('電梯電力回升紀錄表','週',1,60,'電梯電力回升裝置每週紀錄查表'),
  ('廢棄物紀錄表','週',1,60,'使用者新增週紀錄工項'),
  ('發電機保養','月',2,60,'發電機無載測試及檢查、保養、清潔'),
  ('發電機檢查','月',2,60,'發電機無載測試及檢查、保養、清潔'),
  ('消防栓','季',2,420,'消防栓箱點檢'),
  ('滅火器','季',2,420,'滅火器檢查'),
  ('緊急照明','季',2,120,'緊急照明燈、避難指示燈點檢'),
  ('避難指示燈','季',2,120,'緊急照明燈、避難指示燈點檢'),
  ('消防灑水、泡沫、消防泵','季',2,240,'消防撒水、泡沬、消防泵浦設備保養及啟動檢查'),
  ('消防排煙','季',2,180,'消防排煙系統保養及啟動檢查'),
  ('消防受信總機','半年',2,60,'消防受信總機清潔保養檢查'),
  ('冰水主機','季',4,90,'冰水主機清潔、冷卻水泵浦保養檢查'),
  ('冷卻水泵','季',4,90,'冰水主機清潔、冷卻水泵浦保養檢查'),
  ('冷卻水塔清洗','月',4,240,'空調冷卻水塔清洗'),
  ('空調回風濾網','季',4,90,'空調回風濾網清洗及出風口清潔'),
  ('空調出風口','季',4,90,'空調回風濾網清洗及出風口清潔'),
  ('空調室內送風機','半年',4,420,'空調室內送風機排水盤清潔及排水檢查'),
  ('冷卻水管除鏽及油漆','年',4,120,'冷卻水管及防震基座除鏽及油漆'),
  ('防震基座除鏽及油漆','年',4,120,'冷卻水管及防震基座除鏽及油漆'),
  ('頂樓雜草清理','月',2,60,'大樓頂樓、週遭雜草拔除及廢棄物清理'),
  ('頂樓廢棄物清理','月',2,60,'大樓頂樓、週遭雜草拔除及廢棄物清理'),
  ('低壓電盤點檢','年',2,420,'低壓配電盤設備檢查清潔螺絲上緊'),
  ('監視器外觀','季',2,90,'監視器外觀擦拭及監視主機檢查'),
  ('監視設備主機','季',2,90,'監視器外觀擦拭及監視主機檢查'),
  ('下水池揚水、汙水、廢水泵','月',2,240,'下水池頂部、揚水、汙水、廢水泵浦檢測'),
  ('連續壁','季',2,240,'連續壁檢查'),
  ('機電工具清點','年',2,180,'機電工具清點'),
  ('機電耗材','月',2,240,'機電耗材清點'),
  ('停車場進風機','月',2,120,'停車場進、排氣風機檢查'),
  ('停車場排風機','月',2,120,'停車場進、排氣風機檢查'),
  ('全棟機房門鎖','半年',2,120,'全棟各機房、管道間門鎖及排風扇檢查清潔'),
  ('全棟管道間門鎖','半年',2,180,'全棟各機房、管道間門鎖及排風扇檢查清潔'),
  ('所有排風扇護網','半年',2,180,'全棟各機房、管道間門鎖及排風扇檢查清潔'),
  ('沙包／防水閘門檢查','半年',2,120,'檢查沙包及防水閘門測試'),
  ('上水池與頂樓警報','月',2,120,'上水池頂部、頂樓警報系統、避雷針、航空警示燈及爬梯檢查'),
  ('航警燈與避雷針','月',2,120,'上水池頂部、頂樓警報系統、避雷針、航空警示燈及爬梯檢查'),
  ('爬梯檢查','月',2,240,'上水池頂部、頂樓警報系統、避雷針、航空警示燈及爬梯檢查'),
  ('機械保全','月',2,120,'機械保全系統測試檢查'),
  ('自動門','月',2,60,'自動門測試檢查'),
  ('飲水機','月',2,240,'生飲水機測試檢查'),
  ('電梯關人狀況處理流程演練','年',4,60,'電梯關人狀況處理流程演練'),
  ('防水閘門處理流程演練','年',4,60,'防水閘門處理流程演練'),
  ('無預警停水狀況處理流程演練','年',4,60,'無預警停水狀況處理流程演練'),
  ('無預警停、復電狀況處理流程演練','年',4,60,'無預警停、復電狀況處理流程演練')
) AS t(name,cycle,people,minutes,source)
WHERE f.id='p7' AND NOT EXISTS (
  SELECT 1 FROM public.routine_templates WHERE facility_id=f.id AND legacy_minutes IS NOT NULL
) ON CONFLICT(name) DO NOTHING;
