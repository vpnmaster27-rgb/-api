ALTER TABLE public.users ADD COLUMN IF NOT EXISTS can_create_accounts boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.users.can_create_accounts IS '可透過登入後的新增帳號功能建立人員；與主管及組別權限獨立';
