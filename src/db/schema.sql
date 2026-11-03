CREATE TABLE IF NOT EXISTS organizations (
  id uuid PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS warehouses (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('own', 'fulfillment', 'marketplace_fbo', 'transit'))
);

CREATE TABLE IF NOT EXISTS locations (
  id uuid PRIMARY KEY,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  code text NOT NULL,
  barcode text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('receiving', 'storage', 'shipping', 'assembly')),
  UNIQUE (warehouse_id, barcode)
);

CREATE TABLE IF NOT EXISTS items (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  sku text NOT NULL,
  name text NOT NULL,
  barcode text NOT NULL,
  requires_marking boolean NOT NULL DEFAULT false,
  UNIQUE (organization_id, sku),
  UNIQUE (organization_id, barcode)
);

CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  type text NOT NULL,
  status text NOT NULL,
  number integer NOT NULL,
  payload jsonb NOT NULL,
  external_id text,
  basis_document_id uuid REFERENCES documents(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS documents_external_idx
  ON documents (organization_id, external_id)
  WHERE external_id IS NOT NULL;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS basis_document_id uuid REFERENCES documents(id);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  item_id uuid NOT NULL REFERENCES items(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  location_id uuid NOT NULL,
  ref_document_id uuid NOT NULL,
  on_hand_delta integer NOT NULL,
  reserved_delta integer NOT NULL,
  defect_delta integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balances (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  location_id uuid NOT NULL,
  item_id uuid NOT NULL REFERENCES items(id),
  ref_document_id uuid NOT NULL,
  on_hand integer NOT NULL CHECK (on_hand >= 0),
  reserved integer NOT NULL CHECK (reserved >= 0),
  defect integer NOT NULL CHECK (defect >= 0),
  PRIMARY KEY (organization_id, warehouse_id, location_id, item_id, ref_document_id)
);

CREATE TABLE IF NOT EXISTS marking_codes (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  item_id uuid NOT NULL REFERENCES items(id),
  status text NOT NULL CHECK (status IN ('in_stock', 'shipped')),
  PRIMARY KEY (organization_id, code)
);

CREATE TABLE IF NOT EXISTS warehouse_tasks (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  type text NOT NULL CHECK (type IN ('putaway', 'pick', 'count')),
  status text NOT NULL CHECK (status IN ('open', 'done', 'cancelled')),
  action text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS operation_keys (
  client_operation_id text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS marketplace_accounts (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  platform text NOT NULL CHECK (platform IN ('ozon', 'wildberries', 'yandex_market')),
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  mode text NOT NULL DEFAULT 'mock',
  own_warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  fbo_warehouse_id uuid NOT NULL REFERENCES warehouses(id)
);

CREATE TABLE IF NOT EXISTS marketplace_orders (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL REFERENCES marketplace_accounts(id),
  external_id text NOT NULL,
  status text NOT NULL,
  reservation_document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, external_id)
);

CREATE TABLE IF NOT EXISTS marketplace_order_lines (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES marketplace_orders(id),
  item_id uuid NOT NULL REFERENCES items(id),
  location_id uuid NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  shipped_qty integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS marketplace_inbox (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES marketplace_accounts(id),
  external_id text NOT NULL,
  payload jsonb NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  UNIQUE (account_id, external_id)
);

CREATE TABLE IF NOT EXISTS marketplace_pushes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES marketplace_accounts(id),
  payload jsonb NOT NULL,
  mode text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fbo_supplies (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL REFERENCES marketplace_accounts(id),
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fbo_supply_lines (
  id uuid PRIMARY KEY,
  supply_id uuid NOT NULL REFERENCES fbo_supplies(id),
  item_id uuid NOT NULL REFERENCES items(id),
  location_id uuid NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  shipped_qty integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS fbo_supply_transfers (
  supply_id uuid NOT NULL REFERENCES fbo_supplies(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  PRIMARY KEY (supply_id, document_id)
);

CREATE TABLE IF NOT EXISTS fulfillment_inbox (
  warehouse_id uuid PRIMARY KEY REFERENCES warehouses(id),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fulfillment_receipts (
  external_ref text PRIMARY KEY,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  status text NOT NULL CHECK (status IN ('pending', 'accepted'))
);

CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL
);

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'person';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS inn text NOT NULL DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS kpp text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'person';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS inn text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS kpp text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  login text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'manager', 'warehouse', 'fulfillment')),
  warehouse_id uuid REFERENCES warehouses(id),
  UNIQUE (organization_id, login)
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);

ALTER TABLE marketplace_accounts ADD COLUMN IF NOT EXISTS credentials jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS api_token text;

CREATE TABLE IF NOT EXISTS item_barcodes (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  item_id uuid NOT NULL REFERENCES items(id),
  barcode text NOT NULL,
  PRIMARY KEY (organization_id, barcode)
);

INSERT INTO item_barcodes (organization_id, item_id, barcode)
SELECT organization_id, id, barcode FROM items
ON CONFLICT (organization_id, barcode) DO NOTHING;

CREATE TABLE IF NOT EXISTS supplier_products (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  item_id uuid REFERENCES items(id),
  sku text NOT NULL,
  name text NOT NULL,
  barcode text NOT NULL DEFAULT '',
  UNIQUE (organization_id, supplier_id, sku)
);

CREATE TABLE IF NOT EXISTS marketplace_products (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  item_id uuid REFERENCES items(id),
  platform text NOT NULL CHECK (platform IN ('wildberries', 'ozon')),
  article text NOT NULL,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  barcode text NOT NULL DEFAULT '',
  UNIQUE (organization_id, platform, article)
);

ALTER TABLE warehouse_tasks ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES documents(id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS guide_completed boolean NOT NULL DEFAULT false;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS responsible_user_id uuid REFERENCES users(id);

CREATE TABLE IF NOT EXISTS companies (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('legal', 'person')),
  inn text NOT NULL,
  kpp text NOT NULL DEFAULT '',
  wb_warehouse_id text NOT NULL DEFAULT '',
  wb_token text NOT NULL DEFAULT '',
  wb_finance_token text NOT NULL DEFAULT ''
);

ALTER TABLE documents ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES companies(id);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;
ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS quantity_accounting boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS notification_channels (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  telegram_enabled boolean NOT NULL DEFAULT false,
  telegram_token text NOT NULL DEFAULT '',
  telegram_chat_id text NOT NULL DEFAULT '',
  max_enabled boolean NOT NULL DEFAULT false,
  max_token text NOT NULL DEFAULT '',
  max_chat_id text NOT NULL DEFAULT '',
  events text NOT NULL DEFAULT 'receipt,sale,supplier_return,customer_return,transfer,inventory,marketplace_order'
);

ALTER TABLE notification_channels ADD COLUMN IF NOT EXISTS telegram_update_offset bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS telegram_chats (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  chat_id text NOT NULL,
  title text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'group',
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE (organization_id, chat_id)
);

CREATE TABLE IF NOT EXISTS warehouse_employees (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  position text NOT NULL DEFAULT '',
  badge_code text NOT NULL,
  user_id uuid REFERENCES users(id),
  menus text NOT NULL DEFAULT '',
  UNIQUE (organization_id, badge_code)
);

CREATE TABLE IF NOT EXISTS tracker_items (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('backlog', 'bug')),
  status text NOT NULL CHECK (status IN ('open', 'in_progress', 'done')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_runs (
  id varchar(64) PRIMARY KEY,
  job varchar(64) NOT NULL,
  trigger_kind varchar(32) NOT NULL DEFAULT 'schedule',
  status varchar(16) NOT NULL,
  started_at bigint NOT NULL,
  finished_at bigint,
  duration_ms bigint,
  result text
);

CREATE INDEX IF NOT EXISTS job_runs_job_started ON job_runs (job, started_at);

CREATE TABLE IF NOT EXISTS cz_fbs_codes (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  order_id varchar(64) NOT NULL,
  item_id uuid,
  created_at bigint NOT NULL,
  sent_at bigint,
  PRIMARY KEY (organization_id, code)
);
