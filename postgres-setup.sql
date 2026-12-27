SET LOCAL search_path = public;
CREATE TABLE IF NOT EXISTS shops (
  id SERIAL PRIMARY KEY,
  shop_name TEXT NOT NULL,
  shop_tagline TEXT DEFAULT '',
  shop_address TEXT DEFAULT '',
  shop_phone TEXT DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'Rs.',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shop_identity (
  shop_id INTEGER PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
  workspace_key TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  login_id TEXT UNIQUE NOT NULL,
  phone TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'OWNER',
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  recovery_salt TEXT DEFAULT '',
  recovery_hash TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shop_settings (
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (shop_id, key)
);

CREATE TABLE IF NOT EXISTS media_files (
  filename TEXT PRIMARY KEY,
  shop_id INTEGER DEFAULT 1,
  mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
  data_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shop_snapshots (
  shop_id INTEGER PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
  saved_at TEXT NOT NULL,
  payload BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_shop ON media_files(shop_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT 'Custom Categories',
  icon_key TEXT NOT NULL DEFAULT 'tag',
  accent_color TEXT NOT NULL DEFAULT '#38bdf8',
  is_custom INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  UNIQUE (shop_id, name)
);

CREATE TABLE IF NOT EXISTS lots (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  supplier_name TEXT DEFAULT '',
  category TEXT DEFAULT 'Mixed Container Surplus',
  purchase_cost NUMERIC NOT NULL DEFAULT 0,
  transport_cost NUMERIC NOT NULL DEFAULT 0,
  total_cost NUMERIC NOT NULL DEFAULT 0,
  amount_paid NUMERIC NOT NULL DEFAULT 0,
  balance_due NUMERIC NOT NULL DEFAULT 0,
  expected_pieces INTEGER NOT NULL DEFAULT 1,
  avg_unit_cost NUMERIC NOT NULL DEFAULT 0,
  purchased_at TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  UNIQUE (shop_id, code)
);

CREATE TABLE IF NOT EXISTS items (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Mixed Container Surplus',
  grade TEXT NOT NULL DEFAULT 'Grade A',
  size_label TEXT DEFAULT 'Free',
  color_hex TEXT DEFAULT '#475569',
  color_name TEXT DEFAULT 'Multi',
  image_url TEXT DEFAULT '',
  asking_price NUMERIC NOT NULL DEFAULT 0,
  original_asking_price NUMERIC NOT NULL DEFAULT 0,
  cost_price NUMERIC NOT NULL DEFAULT 0,
  cost_source TEXT NOT NULL DEFAULT 'margin_auto',
  lot_id INTEGER REFERENCES lots(id) ON DELETE SET NULL,
  qty_total INTEGER NOT NULL DEFAULT 1,
  qty_available INTEGER NOT NULL DEFAULT 1,
  qty_sold INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'available',
  rack_location TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  sold_at TEXT DEFAULT NULL,
  UNIQUE (shop_id, sku)
);

CREATE INDEX IF NOT EXISTS idx_items_shop_status ON items(shop_id, status);
CREATE INDEX IF NOT EXISTS idx_items_shop_cat ON items(shop_id, category);

CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  total_spent NUMERIC NOT NULL DEFAULT 0,
  credit_balance NUMERIC NOT NULL DEFAULT 0,
  visits_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  receipt_no TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT DEFAULT 'Walk-in Customer',
  customer_phone TEXT DEFAULT '',
  cashier_name TEXT DEFAULT 'Owner Counter',
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  items_count INTEGER NOT NULL DEFAULT 0,
  asking_subtotal NUMERIC NOT NULL DEFAULT 0,
  item_discount_total NUMERIC NOT NULL DEFAULT 0,
  bill_discount NUMERIC NOT NULL DEFAULT 0,
  total_discount NUMERIC NOT NULL DEFAULT 0,
  tax_amount NUMERIC NOT NULL DEFAULT 0,
  grand_total NUMERIC NOT NULL DEFAULT 0,
  total_cost NUMERIC NOT NULL DEFAULT 0,
  gross_profit NUMERIC NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'CASH',
  cash_paid NUMERIC NOT NULL DEFAULT 0,
  digital_paid NUMERIC NOT NULL DEFAULT 0,
  digital_channel TEXT DEFAULT '',
  digital_ref TEXT DEFAULT '',
  udhaar_amount NUMERIC NOT NULL DEFAULT 0,
  cash_tendered NUMERIC NOT NULL DEFAULT 0,
  change_returned NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (shop_id, receipt_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_shop_created ON sales(shop_id, created_at);

CREATE TABLE IF NOT EXISTS sale_items (
  id SERIAL PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
  sku TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT DEFAULT 'Mixed',
  image_url TEXT DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 1,
  qty_returned INTEGER NOT NULL DEFAULT 0,
  asking_price NUMERIC NOT NULL DEFAULT 0,
  sold_price NUMERIC NOT NULL DEFAULT 0,
  discount_amount NUMERIC NOT NULL DEFAULT 0,
  cost_price NUMERIC NOT NULL DEFAULT 0,
  line_total NUMERIC NOT NULL DEFAULT 0,
  line_cost NUMERIC NOT NULL DEFAULT 0,
  line_profit NUMERIC NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  payment_source TEXT NOT NULL DEFAULT 'CASH',
  expense_date TEXT NOT NULL,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS khata_transactions (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  payment_method TEXT DEFAULT 'CASH',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS day_closures (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  closure_date TEXT NOT NULL,
  opening_cash NUMERIC NOT NULL DEFAULT 0,
  cash_sales NUMERIC NOT NULL DEFAULT 0,
  khata_cash_in NUMERIC NOT NULL DEFAULT 0,
  cash_expenses NUMERIC NOT NULL DEFAULT 0,
  cash_refunds NUMERIC NOT NULL DEFAULT 0,
  expected_cash NUMERIC NOT NULL DEFAULT 0,
  counted_cash NUMERIC NOT NULL DEFAULT 0,
  variance NUMERIC NOT NULL DEFAULT 0,
  digital_total NUMERIC NOT NULL DEFAULT 0,
  net_revenue NUMERIC NOT NULL DEFAULT 0,
  net_profit NUMERIC NOT NULL DEFAULT 0,
  closed_by TEXT DEFAULT 'Shop Owner',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checkout_requests (
  shop_id INTEGER NOT NULL, request_id TEXT NOT NULL, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(shop_id,request_id)
);
CREATE TABLE IF NOT EXISTS sale_returns (
  id SERIAL PRIMARY KEY, shop_id INTEGER NOT NULL, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, amount NUMERIC NOT NULL, cash NUMERIC NOT NULL, digital NUMERIC NOT NULL,
  credit NUMERIC NOT NULL, cash_from_sale NUMERIC NOT NULL, note TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_return_shop ON sale_returns(shop_id,created_at);
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'INFO',
  actor TEXT NOT NULL DEFAULT 'Owner',
  entity_ref TEXT DEFAULT '',
  summary TEXT NOT NULL,
  details_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);
