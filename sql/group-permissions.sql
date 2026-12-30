CREATE TABLE dispatch_private.group_permissions (
 group_label text PRIMARY KEY CHECK (length(group_label) BETWEEN 1 AND 64 AND btrim(group_label)=group_label),
 can_settings boolean NOT NULL DEFAULT false,
 can_web boolean NOT NULL DEFAULT false,
 can_beacon boolean NOT NULL DEFAULT false,
 can_app boolean NOT NULL DEFAULT false,
 sort_order integer NOT NULL,
 updated_by integer,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (can_settings=(group_label='資訊人員') AND (NOT can_settings OR can_web))
);
ALTER TABLE dispatch_private.group_permissions ENABLE ROW LEVEL SECURITY;
