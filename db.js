const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { studioSvg } = require('./studio_art');

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const DB_PATH = path.join(DATA_DIR, 'landa_pos_v3.db');

if(!process.env.POS_DATABASE_URL?.trim() && !process.env.RENDER)fs.mkdirSync(DATA_DIR,{recursive:true});
const db = require('./storage').open(DB_PATH);
if (!db.postgres) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalDateTime(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatLocalDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function shiftDays(baseDateStr, deltaDays) {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays, 12, 0, 0);
  return formatLocalDate(dt);
}

function plain(row) {
  return row ? { ...row } : null;
}

function plainAll(rows) {
  return (rows || []).map((r) => ({ ...r }));
}

function hashSecret(secret, existingSalt = null) {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  return { salt, hash };
}

function verifySecret(secret, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const computed = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(expectedHash, 'hex'));
  } catch {
    return false;
  }
}

const DEFAULT_CATEGORIES = [
  // Blankets & Bedding
  { name: 'Double Mink & Korean Blankets', group: 'Blankets & Bedding', icon: 'blanket', color: '#ec4899' },
  { name: 'Single & Baby Plush Blankets', group: 'Blankets & Bedding', icon: 'layers', color: '#f472b6' },
  { name: 'Comforters, Razai & Quilts', group: 'Blankets & Bedding', icon: 'quilt', color: '#a855f7' },
  { name: 'Sherpa, Fleece & AC Throws', group: 'Blankets & Bedding', icon: 'wind', color: '#06b6d4' },
  { name: 'Bedsheets, Covers & Cushions', group: 'Blankets & Bedding', icon: 'bed', color: '#6366f1' },
  { name: 'Sleeping Bags & Floor Quilts', group: 'Blankets & Bedding', icon: 'camp', color: '#14b8a6' },

  // Winter & Outerwear Apparel
  { name: 'Puffer, Down & Winter Jackets', group: 'Outerwear & Apparel', icon: 'jacket', color: '#3b82f6' },
  { name: 'Leather, Suede & Trench Coats', group: 'Outerwear & Apparel', icon: 'coat', color: '#f59e0b' },
  { name: 'Hoodies & Heavy Sweatshirts', group: 'Outerwear & Apparel', icon: 'hoodie', color: '#10b981' },
  { name: 'Sweaters, Cardigans & Thermals', group: 'Outerwear & Apparel', icon: 'sweater', color: '#8b5cf6' },
  { name: 'Jeans, Cargo & Trousers', group: 'Outerwear & Apparel', icon: 'pants', color: '#2563eb' },
  { name: 'Shirts, Polos & T-Shirts', group: 'Outerwear & Apparel', icon: 'shirt', color: '#0ea5e9' },
  { name: 'Ladies Coats, Shawls & Stoles', group: 'Outerwear & Apparel', icon: 'sparkle', color: '#e11d48' },
  { name: 'Kids & Infant Winter Wear', group: 'Outerwear & Apparel', icon: 'kids', color: '#f97316' },

  // Footwear, Bags & Per-KG Tol Maal
  { name: 'Branded Sneakers & Joggers', group: 'Footwear & Bags', icon: 'sneaker', color: '#06b6d4' },
  { name: 'Leather Boots, Loafers & Heels', group: 'Footwear & Bags', icon: 'boot', color: '#d97706' },
  { name: 'Handbags, Backpacks & Luggage', group: 'Footwear & Bags', icon: 'bag', color: '#b45309' },
  { name: 'Belts, Wallets, Caps & Gloves', group: 'Footwear & Bags', icon: 'tag', color: '#64748b' },
  { name: 'Per-KG Tol Maal & Cut-Piece', group: 'Special & Wholesale', icon: 'scale', color: '#eab308' },

  // Home Textiles, Toys, Kitchen & Container Surplus
  { name: 'Curtains, Velvet Drapes & Rugs', group: 'Home & Container Surplus', icon: 'curtain', color: '#9333ea' },
  { name: 'Bath Towels, Bathrobes & Mats', group: 'Home & Container Surplus', icon: 'droplet', color: '#0284c7' },
  { name: 'Stuffed Plush Toys & Games', group: 'Home & Container Surplus', icon: 'toy', color: '#f43f5e' },
  { name: 'Electronics, Heaters & Gadgets', group: 'Home & Container Surplus', icon: 'headphones', color: '#38bdf8' },
  { name: 'Imported Crockery & Thermos', group: 'Home & Container Surplus', icon: 'cup', color: '#10b981' },
  { name: 'Sports, Gym & Hiking Gear', group: 'Home & Container Surplus', icon: 'trophy', color: '#22c55e' },
  { name: 'Mixed Container Surplus', group: 'Special & Wholesale', icon: 'box', color: '#94a3b8' }
];

async function initSchema() {
  const autoID = db.postgres ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const decimal = db.postgres ? 'NUMERIC' : 'REAL';
  await db.exec(`
    CREATE TABLE IF NOT EXISTS shops (
      id ${autoID},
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
      id ${autoID},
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
      id ${autoID},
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
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      supplier_name TEXT DEFAULT '',
      category TEXT DEFAULT 'Mixed Container Surplus',
      purchase_cost ${decimal} NOT NULL DEFAULT 0,
      transport_cost ${decimal} NOT NULL DEFAULT 0,
      total_cost ${decimal} NOT NULL DEFAULT 0,
      amount_paid ${decimal} NOT NULL DEFAULT 0,
      balance_due ${decimal} NOT NULL DEFAULT 0,
      expected_pieces INTEGER NOT NULL DEFAULT 1,
      avg_unit_cost ${decimal} NOT NULL DEFAULT 0,
      purchased_at TEXT NOT NULL,
      notes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      UNIQUE (shop_id, code)
    );

    CREATE TABLE IF NOT EXISTS items (
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      sku TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Mixed Container Surplus',
      grade TEXT NOT NULL DEFAULT 'Grade A',
      size_label TEXT DEFAULT 'Free',
      color_hex TEXT DEFAULT '#475569',
      color_name TEXT DEFAULT 'Multi',
      image_url TEXT DEFAULT '',
      asking_price ${decimal} NOT NULL DEFAULT 0,
      original_asking_price ${decimal} NOT NULL DEFAULT 0,
      cost_price ${decimal} NOT NULL DEFAULT 0,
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
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phone TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      total_spent ${decimal} NOT NULL DEFAULT 0,
      credit_balance ${decimal} NOT NULL DEFAULT 0,
      visits_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales (
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      receipt_no TEXT NOT NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT DEFAULT 'Walk-in Customer',
      customer_phone TEXT DEFAULT '',
      cashier_name TEXT DEFAULT 'Owner Counter',
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      items_count INTEGER NOT NULL DEFAULT 0,
      asking_subtotal ${decimal} NOT NULL DEFAULT 0,
      item_discount_total ${decimal} NOT NULL DEFAULT 0,
      bill_discount ${decimal} NOT NULL DEFAULT 0,
      total_discount ${decimal} NOT NULL DEFAULT 0,
      tax_amount ${decimal} NOT NULL DEFAULT 0,
      grand_total ${decimal} NOT NULL DEFAULT 0,
      total_cost ${decimal} NOT NULL DEFAULT 0,
      gross_profit ${decimal} NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'CASH',
      cash_paid ${decimal} NOT NULL DEFAULT 0,
      digital_paid ${decimal} NOT NULL DEFAULT 0,
      digital_channel TEXT DEFAULT '',
      digital_ref TEXT DEFAULT '',
      udhaar_amount ${decimal} NOT NULL DEFAULT 0,
      cash_tendered ${decimal} NOT NULL DEFAULT 0,
      change_returned ${decimal} NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'COMPLETED',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (shop_id, receipt_no)
    );

    CREATE INDEX IF NOT EXISTS idx_sales_shop_created ON sales(shop_id, created_at);

    CREATE TABLE IF NOT EXISTS sale_items (
      id ${autoID},
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
      sku TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT DEFAULT 'Mixed',
      image_url TEXT DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 1,
      qty_returned INTEGER NOT NULL DEFAULT 0,
      asking_price ${decimal} NOT NULL DEFAULT 0,
      sold_price ${decimal} NOT NULL DEFAULT 0,
      discount_amount ${decimal} NOT NULL DEFAULT 0,
      cost_price ${decimal} NOT NULL DEFAULT 0,
      line_total ${decimal} NOT NULL DEFAULT 0,
      line_cost ${decimal} NOT NULL DEFAULT 0,
      line_profit ${decimal} NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      amount ${decimal} NOT NULL DEFAULT 0,
      payment_source TEXT NOT NULL DEFAULT 'CASH',
      expense_date TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS khata_transactions (
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      amount ${decimal} NOT NULL DEFAULT 0,
      payment_method TEXT DEFAULT 'CASH',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS day_closures (
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      closure_date TEXT NOT NULL,
      opening_cash ${decimal} NOT NULL DEFAULT 0,
      cash_sales ${decimal} NOT NULL DEFAULT 0,
      khata_cash_in ${decimal} NOT NULL DEFAULT 0,
      cash_expenses ${decimal} NOT NULL DEFAULT 0,
      cash_refunds ${decimal} NOT NULL DEFAULT 0,
      expected_cash ${decimal} NOT NULL DEFAULT 0,
      counted_cash ${decimal} NOT NULL DEFAULT 0,
      variance ${decimal} NOT NULL DEFAULT 0,
      digital_total ${decimal} NOT NULL DEFAULT 0,
      net_revenue ${decimal} NOT NULL DEFAULT 0,
      net_profit ${decimal} NOT NULL DEFAULT 0,
      closed_by TEXT DEFAULT 'Shop Owner',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS checkout_requests (
      shop_id INTEGER NOT NULL, request_id TEXT NOT NULL, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(shop_id,request_id)
    );
    CREATE TABLE IF NOT EXISTS sale_returns (
      id ${autoID}, shop_id INTEGER NOT NULL, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, amount ${decimal} NOT NULL, cash ${decimal} NOT NULL, digital ${decimal} NOT NULL,
      credit ${decimal} NOT NULL, cash_from_sale ${decimal} NOT NULL, note TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_return_shop ON sale_returns(shop_id,created_at);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id ${autoID},
      shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'INFO',
      actor TEXT NOT NULL DEFAULT 'Owner',
      entity_ref TEXT DEFAULT '',
      summary TEXT NOT NULL,
      details_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);
}

async function hasAnyRegisteredUsers() {
  const row = plain(await db.prepare('SELECT COUNT(*) AS cnt FROM users').get());
  return Number(row?.cnt || 0) > 0;
}

async function provisionDefaultShopConfig(shopId, shopInfo, ownerName, printerWidth = '58mm', demo=false) {
  const defaults = {
    shop_name: shopInfo.shop_name,
    shop_tagline: shopInfo.shop_tagline || '',
    shop_address: shopInfo.shop_address || '',
    shop_phone: shopInfo.shop_phone || '',
    currency: shopInfo.currency || 'Rs.',
    printer_width: printerWidth || '58mm',
    auto_print_on_sale: 'false',
    show_savings_on_slip: 'true',
    show_barcode_on_slip: 'true',
    receipt_header_note: '',
    receipt_footer_note: 'Thank you for shopping with us!',
    default_cost_ratio: '0.42',
    max_discount_warn_pct: '20',
    opening_cash_float: demo ? '5000' : '0',
    daily_sales_target: demo ? '18000' : '0',
    owner_pin: '',
    pos_sound_fx: 'true',
    ui_theme: 'light',
    cashier_name: ownerName || 'Owner Counter',
    tax_rate_pct: '0'
  };

  const stmt = db.prepare('INSERT INTO shop_settings (shop_id, key, value) VALUES (?, ?, ?) ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value');
  for (const [k, v] of Object.entries(defaults)) {
    await stmt.run(shopId, k, String(v));
  }

  const insCat = db.prepare(`
    INSERT INTO categories (shop_id, name, group_name, icon_key, accent_color, is_custom, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT(shop_id,name) DO NOTHING
  `);
  const nowTs = formatLocalDateTime();
  if(!demo) await insCat.run(shopId,'General','General','tag','#126650',0,nowTs);
  for (const [idx, c] of DEFAULT_CATEGORIES.entries()) {
    await insCat.run(shopId, c.name, c.group, c.icon, c.color, idx + 1, nowTs);
  }
}

async function seedStarterSampleStockForShop(shopId, ownerName = 'Owner') {
  const today = formatLocalDate();
  const dMinus1 = shiftDays(today, -1);
  const dMinus3 = shiftDays(today, -3);
  const dMinus5 = shiftDays(today, -5);

  const insertLot = db.prepare(`
    INSERT INTO lots (shop_id, code, name, supplier_name, category, purchase_cost, transport_cost, total_cost, amount_paid, balance_due, expected_pieces, avg_unit_cost, purchased_at, notes, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `);

  const lot1 = Number((await insertLot.run(shopId, 'BALE-01', 'Korean Plush Mink Blankets & Cloud Comforters (100kg)', 'Quetta Imported Bedding Depot', 'Double Mink & Korean Blankets', 52000, 2000, 54000, 40000, 14000, 36, 1500, dMinus3, '2-Ply embossed Korean blankets & Razai sets', `${dMinus3} 09:30:00`)).lastInsertRowid);
  const lot2 = Number((await insertLot.run(shopId, 'BALE-02', 'Korea Grade-A Puffer & Winter Jackets (80kg)', 'Haji Sherazi Container Market', 'Puffer, Down & Winter Jackets', 42000, 2000, 44000, 44000, 0, 55, 800, dMinus5, 'Branded puffers & windbreakers', `${dMinus5} 10:15:00`)).lastInsertRowid);
  const lot3 = Number((await insertLot.run(shopId, 'BALE-03', 'UK/USA Imported Branded Sneakers Lot', 'Karachi Shershah Wholesale', 'Branded Sneakers & Joggers', 35000, 1500, 36500, 30000, 6500, 40, 912.5, dMinus1, 'Clean soles, high margin', `${dMinus1} 11:00:00`)).lastInsertRowid);

  const sampleItems = [
    { file: 'studio_royal_mink_double.svg', art: 'mink_blanket', bg: '#0c162c', a1: '#2563eb', a2: '#1e3a8a', title: '2-Ply Embossed Korean King Mink Blanket (5.5kg)', cat: 'Double Mink & Korean Blankets', grade: 'A+ Branded', size: 'King Double', hex: '#1e40af', cname: 'Sapphire Blue', ask: 4200, cost: 1500, lot: lot1, rack: 'Blanket Wall A1', created: `${today} 08:20:00`, qty: 3 },
    { file: 'studio_cloud_comforter.svg', art: 'comforter_quilt', bg: '#180c29', a1: '#9333ea', a2: '#581c87', title: 'Hotel Cloud Microfiber Quilted Comforter / Razai Set', cat: 'Comforters, Razai & Quilts', grade: 'A+ Branded', size: 'Double 3-Pc', hex: '#7e22ce', cname: 'Plum Purple', ask: 3850, cost: 1500, lot: lot1, rack: 'Blanket Wall A2', created: `${dMinus1} 11:15:00`, qty: 2 },
    { file: 'studio_sherpa_fleece_throw.svg', art: 'sherpa_throw', bg: '#081c19', a1: '#0d9488', a2: '#115e59', title: 'Reversible Lambswool Sherpa Fleece Sofa/AC Blanket', cat: 'Sherpa, Fleece & AC Throws', grade: 'Grade A', size: 'Single/Throw', hex: '#0f766e', cname: 'Emerald Teal', ask: 1750, cost: 720, lot: lot1, rack: 'Table B-1', created: `${dMinus1} 14:10:00`, qty: 4 },
    { file: 'studio_baby_plush_blanket.svg', art: 'mink_blanket', bg: '#260b19', a1: '#ec4899', a2: '#be185d', title: 'Soft Raschel Baby Embossed Crib Blanket Wrap', cat: 'Single & Baby Plush Blankets', grade: 'A+ Branded', size: 'Baby/Junior', hex: '#db2777', cname: 'Rose Pink', ask: 1250, cost: 480, lot: lot1, rack: 'Kids & Baby Zone', created: `${today} 08:35:00`, qty: 3 },
    { file: 'demo_jacket_black.svg', art: 'puffer_jacket', bg: '#090d16', a1: '#334155', a2: '#0f172a', title: 'North-Style Insulated Puffer Down Jacket', cat: 'Puffer, Down & Winter Jackets', grade: 'A+ Branded', size: 'L', hex: '#1e293b', cname: 'Black', ask: 2400, cost: 800, lot: lot2, rack: 'Rack A-1', created: `${dMinus3} 10:20:00`, qty: 1 },
    { file: 'demo_sneaker_white.svg', art: 'sneaker', bg: '#09152b', a1: '#3b82f6', a2: '#1d4ed8', title: 'Imported Running Mesh Sneakers (42)', cat: 'Branded Sneakers & Joggers', grade: 'A+ Branded', size: '42', hex: '#2563eb', cname: 'Sapphire Blue', ask: 2800, cost: 912.5, lot: lot3, rack: 'Shoe Wall 2', created: `${dMinus1} 11:10:00`, qty: 1 },
    { file: 'demo_hoodie_olive.svg', art: 'hoodie', bg: '#0c1910', a1: '#4d7c0f', a2: '#1a2e05', title: 'Heavy Fleece Oversized Street Hoodie', cat: 'Hoodies & Heavy Sweatshirts', grade: 'Grade A', size: 'XL', hex: '#3f6212', cname: 'Emerald/Olive', ask: 1450, cost: 500, lot: lot2, rack: 'Rack B-2', created: `${dMinus3} 12:00:00`, qty: 2 },
    { file: 'demo_jeans_indigo.svg', art: 'denim_jeans', bg: '#0a1228', a1: '#2563eb', a2: '#1e3a8a', title: 'Vintage Straight-Fit Selvedge Denim', cat: 'Jeans, Cargo & Trousers', grade: 'A+ Branded', size: '34', hex: '#1e3a8a', cname: 'Sapphire Blue', ask: 1350, cost: 500, lot: null, rack: 'Table C-1', created: `${dMinus3} 14:30:00`, qty: 2 },
    { file: 'demo_bag_brown.svg', art: 'leather_bag', bg: '#1c1008', a1: '#b45309', a2: '#78350f', title: 'Genuine Crossbody Leather Messenger Bag', cat: 'Handbags, Backpacks & Luggage', grade: 'A+ Branded', size: 'Free', hex: '#78350f', cname: 'Chestnut Brown', ask: 2100, cost: 750, lot: null, rack: 'Glass Shelf 1', created: `${today} 08:45:00`, qty: 1 },
    { file: 'studio_velvet_curtains.svg', art: 'curtain_rug', bg: '#1e1209', a1: '#d97706', a2: '#78350f', title: 'Imported Thermal Blackout Velvet Ring Curtain Pair (8ft)', cat: 'Curtains, Velvet Drapes & Rugs', grade: 'A+ Branded', size: '8ft Pair', hex: '#b45309', cname: 'Warm Gold', ask: 2950, cost: 1150, lot: null, rack: 'Home Textile Rack', created: `${dMinus1} 16:40:00`, qty: 2 }
  ];

  const ins = db.prepare(`
    INSERT INTO items (
      shop_id, sku, title, category, grade, size_label, color_hex, color_name, image_url,
      asking_price, original_asking_price, cost_price, cost_source, lot_id,
      qty_total, qty_available, qty_sold, status, rack_location, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'lot_auto', ?, ?, ?, 0, 'available', ?, '', ?)
  `);

  let seq = 1001;
  for (const s of sampleItems) {
    const file = 's' + shopId + '_' + s.file;
    const url = '/uploads/' + file;
    const svg = studioSvg(s.art, s.bg, s.a1, s.a2);
    await db.prepare('INSERT INTO media_files(filename,shop_id,mime_type,data_b64,created_at) VALUES(?,?,?,?,?)')
      .run(file,shopId,'image/svg+xml', Buffer.from(svg).toString('base64'),formatLocalDateTime());
    await ins.run(shopId, `LM-${seq++}`, s.title, s.cat, s.grade, s.size, s.hex, s.cname, url, s.ask, s.ask, s.cost, s.lot, s.qty, s.qty, s.rack, s.created);
  }

  await logAudit(shopId, 'STARTER_SEED', 'INFO', ownerName, 'CATALOG', 'Loaded example products and stock lots', { count: sampleItems.length });
}

async function registerShopAndOwner({
  shop_name,
  shop_tagline,
  shop_address,
  shop_phone,
  currency,
  printer_width,
  full_name,
  login_id,
  password,
  recovery_pin,
  load_sample_data
}) {
  const cleanShopName = String(shop_name || '').trim();
  const cleanOwnerName = String(full_name || '').trim();
  const cleanLogin = String(login_id || '').trim().toLowerCase();
  const rawPass = String(password || '');

  if (!cleanShopName) throw new Error('Shop Name is required to register your shop');
  if (!cleanOwnerName) throw new Error('Owner Full Name is required');
  if (!cleanLogin || cleanLogin.length < 3) throw new Error('Valid Email, Username, or Phone Login ID is required (min 3 chars)');
  if (rawPass.length < 6) throw new Error('Password must be at least 6 characters');

  const existingUser = plain(await db.prepare('SELECT id FROM users WHERE login_id = ?').get(cleanLogin));
  if (existingUser) throw new Error(`Login ID "${cleanLogin}" is already registered. Please sign in instead.`);

  const nowTs = formatLocalDateTime();
  const { salt: pwSalt, hash: pwHash } = hashSecret(rawPass);
  const recClean = String(recovery_pin || '').trim();
  const recObj = recClean ? hashSecret(recClean) : { salt: '', hash: '' };

  let shopId = null;
  let userId = null;

  await db.exec('BEGIN');
  try {
    const sRes = await db.prepare(`
      INSERT INTO shops (shop_name, shop_tagline, shop_address, shop_phone, currency, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      cleanShopName,
      String(shop_tagline || '').trim(),
      String(shop_address || '').trim(),
      String(shop_phone || '').trim(),
      String(currency || 'Rs.').trim() || 'Rs.',
      nowTs
    );
    shopId = Number(sRes.lastInsertRowid);

    const uRes = await db.prepare(`
      INSERT INTO users (shop_id, full_name, login_id, phone, role, password_salt, password_hash, recovery_salt, recovery_hash, is_active, last_login_at, created_at)
      VALUES (?, ?, ?, ?, 'OWNER', ?, ?, ?, ?, 1, ?, ?)
    `).run(
      shopId,
      cleanOwnerName,
      cleanLogin,
      String(shop_phone || '').trim(),
      pwSalt,
      pwHash,
      recObj.salt,
      recObj.hash,
      nowTs,
      nowTs
    );
    userId = Number(uRes.lastInsertRowid);

    await provisionDefaultShopConfig(shopId, {
      shop_name: cleanShopName,
      shop_tagline,
      shop_address,
      shop_phone,
      currency: currency || 'Rs.'
    }, cleanOwnerName, printer_width || '58mm', load_sample_data===true);

    await logAudit(shopId, 'SHOP_REGISTER', 'INFO', cleanOwnerName, cleanShopName, `Registered shop "${cleanShopName}" & Owner account (${cleanLogin})`, { shopId, login: cleanLogin });

    if (load_sample_data===true) {
      await seedStarterSampleStockForShop(shopId, cleanOwnerName);
    }

    await db.exec('COMMIT');
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }

  const session = await createSession(userId, shopId);
  return { session, user: await getPublicUser(userId), shop: await getShop(shopId) };
}

async function authenticateUser(loginId, password) {
  const cleanLogin = String(loginId || '').trim().toLowerCase();
  const user = plain(await db.prepare('SELECT * FROM users WHERE login_id = ?').get(cleanLogin));
  if (!user) throw new Error('Account not found. Check your Email/Username or Register your shop first.');
  if (!Number(user.is_active)) throw new Error('This staff account has been disabled by the Shop Owner.');

  if (!verifySecret(String(password || ''), user.password_salt, user.password_hash)) {
    throw new Error('Incorrect password. Please try again.');
  }

  const nowTs = formatLocalDateTime();
  if(db.postgres)await db.prepare('SELECT pg_advisory_xact_lock(452100,?)').get(user.shop_id);
  await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowTs, user.id);
  await logAudit(user.shop_id, 'USER_LOGIN', 'INFO', user.full_name, user.role, `${user.full_name} (${user.role}) signed in`, { login_id: user.login_id });

  const session = await createSession(user.id, user.shop_id);
  return { session, user: await getPublicUser(user.id), shop: await getShop(user.shop_id) };
}

async function resetPasswordWithRecoveryPin(loginId, recoveryPin, newPassword) {
  const cleanLogin = String(loginId || '').trim().toLowerCase();
  const user = plain(await db.prepare('SELECT * FROM users WHERE login_id = ?').get(cleanLogin));
  if (!user) throw new Error('Account not found');
  if (!user.recovery_hash || !user.recovery_salt) {
    throw new Error('No Recovery Key was configured for this account. Ask your Shop Owner to reset your password.');
  }
  if (!verifySecret(String(recoveryPin || '').trim(), user.recovery_salt, user.recovery_hash)) {
    throw new Error('Invalid Security Recovery PIN/Key');
  }
  if (String(newPassword || '').length < 6) {
    throw new Error('New password must be at least 6 characters');
  }

  if(db.postgres)await db.prepare('SELECT pg_advisory_xact_lock(452100,?)').get(user.shop_id);
  const { salt, hash } = hashSecret(String(newPassword));
  await db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, user.id);
  await logAudit(user.shop_id, 'PASSWORD_RESET', 'WARN', user.full_name, user.login_id, `Password reset completed via Recovery Key`, {});
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  return user.id;
}

async function createSession(userId, shopId, ttlDays = 30) {
  await db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + ttlDays * 86400 * 1000;
  await db.prepare(`
    INSERT INTO sessions (token, user_id, shop_id, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(token, userId, shopId, expiresAt, formatLocalDateTime());
  return { token, user_id: userId, shop_id: shopId, expires_at: expiresAt };
}

async function getSessionAuth(token) {
  if (!token) return null;
  const sess = plain(await db.prepare('SELECT * FROM sessions WHERE token = ?').get(String(token)));
  if (!sess) return null;
  if (Number(sess.expires_at) < Date.now()) return null;
  const user = await getPublicUser(sess.user_id);
  if (!user || !Number(user.is_active) || user.shop_id !== sess.shop_id) return null;
  const shop = await getShop(sess.shop_id);
  return { token: sess.token, expiresAt: Number(sess.expires_at), user, shop, shopId: sess.shop_id };
}

async function destroySession(token) {
  if (token) await db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
}

async function getPublicUser(userId) {
  const u = plain(await db.prepare(`
    SELECT id, shop_id, full_name, login_id, phone, role, is_active, last_login_at, created_at
    FROM users WHERE id = ?
  `).get(Number(userId)));
  return u;
}

async function getShop(shopId) {
  const shop=plain(await db.prepare('SELECT s.*,i.workspace_key FROM shops s LEFT JOIN shop_identity i ON i.shop_id=s.id WHERE s.id=?').get(Number(shopId)));
  if(shop && !shop.workspace_key) {
    shop.workspace_key=crypto.randomUUID();
    await db.prepare('INSERT INTO shop_identity(shop_id,workspace_key) VALUES(?,?)').run(shop.id,shop.workspace_key);
  }
  return shop;
}

async function listShopStaff(shopId) {
  return plainAll(await db.prepare(`
    SELECT id, shop_id, full_name, login_id, phone, role, is_active, last_login_at, created_at
    FROM users WHERE shop_id = ?
    ORDER BY CASE WHEN role = 'OWNER' THEN 0 WHEN role = 'MANAGER' THEN 1 ELSE 2 END, id ASC
  `).all(Number(shopId)));
}

async function createStaffMember(shopId, { full_name, login_id, phone, role, password }, actor = 'Owner') {
  const cleanName = String(full_name || '').trim();
  const cleanLogin = String(login_id || '').trim().toLowerCase();
  const cleanRole = ['MANAGER', 'CASHIER'].includes(String(role || '').toUpperCase()) ? String(role).toUpperCase() : 'CASHIER';
  const rawPass = String(password || '');

  if (!cleanName) throw new Error('Staff full name is required');
  if (!cleanLogin || cleanLogin.length < 3) throw new Error('Login username/email is required (min 3 chars)');
  if (rawPass.length < 6) throw new Error('Staff password must be at least 6 characters');

  if (await db.prepare('SELECT 1 FROM users WHERE login_id = ?').get(cleanLogin)) {
    throw new Error(`Login ID "${cleanLogin}" is already taken`);
  }

  const { salt, hash } = hashSecret(rawPass);
  const nowTs = formatLocalDateTime();
  const r = await db.prepare(`
    INSERT INTO users (shop_id, full_name, login_id, phone, role, password_salt, password_hash, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(shopId, cleanName, cleanLogin, String(phone || '').trim(), cleanRole, salt, hash, nowTs);

  await logAudit(shopId, 'STAFF_ADD', 'INFO', actor, cleanLogin, `Created ${cleanRole} login for ${cleanName} (${cleanLogin})`, { role: cleanRole });
  return await getPublicUser(Number(r.lastInsertRowid));
}

async function updateStaffMember(shopId, targetUserId, { is_active, new_password, role }, actor = 'Owner') {
  const target = plain(await db.prepare('SELECT * FROM users WHERE id = ? AND shop_id = ?').get(Number(targetUserId), Number(shopId)));
  if (!target) throw new Error('Staff user not found');
  if (target.role === 'OWNER' && is_active !== undefined && !is_active) throw new Error('Primary Shop Owner account cannot be deactivated');

  if (is_active !== undefined) {
    await db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(is_active ? 1 : 0, target.id);

  }
  if (role && target.role !== 'OWNER' && ['MANAGER', 'CASHIER'].includes(role)) {
    await db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, target.id);
  }
  if (new_password && String(new_password).length >= 6) {
    const { salt, hash } = hashSecret(String(new_password));
    await db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, target.id);
  }
  if ((is_active !== undefined && !is_active) || new_password || (role && role !== target.role)) {
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }
  await logAudit(shopId, 'STAFF_UPDATE', 'WARN', actor, target.login_id, `Updated staff account ${target.full_name}`, { is_active, role });
  return await getPublicUser(target.id);
}

async function getSettings(shopId) {
  const rows = plainAll(await db.prepare('SELECT key, value FROM shop_settings WHERE shop_id = ?').all(Number(shopId)));
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  // The registration record is the source of truth even for older imports.
  const shop=await getShop(shopId);
  if(shop) for(const k of ['shop_name','shop_tagline','shop_address','shop_phone','currency']) out[k]=shop[k];
  return out;
}

async function updateSettings(shopId, updates, actor = 'Owner') {
  const stmt = db.prepare(`
    INSERT INTO shop_settings (shop_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(shop_id, key) DO UPDATE SET value = excluded.value
  `);
  await db.exec('BEGIN');
  try {
    for (const [k, v] of Object.entries(updates)) {
      if (v !== undefined && v !== null) {
        await stmt.run(shopId, k, String(v));
      }
    }
    if (['shop_name','shop_tagline','shop_address','shop_phone','currency'].some(k=>updates[k]!=null)) {
      const currShop = await getShop(shopId);
      if (currShop) {
        await db.prepare(`
          UPDATE shops SET shop_name = ?, shop_tagline = ?, shop_address = ?, shop_phone = ?, currency = ? WHERE id = ?
        `).run(
          updates.shop_name || currShop.shop_name,
          updates.shop_tagline ?? currShop.shop_tagline,
          updates.shop_address ?? currShop.shop_address,
          updates.shop_phone ?? currShop.shop_phone,
          updates.currency || currShop.currency,
          shopId
        );
      }
    }
    await logAudit(shopId, 'SETTINGS_UPDATE', 'INFO', actor, 'SETTINGS', 'Shop profile & Mini Thermal Printer configuration updated', { fields: Object.keys(updates) });
    await db.exec('COMMIT');
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
  return await getSettings(shopId);
}

async function getCategories(shopId) {
  return plainAll(await db.prepare(`
    SELECT * FROM categories
    WHERE shop_id = ?
    ORDER BY is_custom DESC, sort_order ASC, name ASC
  `).all(Number(shopId)));
}

async function addCustomCategory(shopId, { name, group_name, icon_key, accent_color }, actor = 'Owner') {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Category name cannot be empty');

  const existing = plain(await db.prepare('SELECT * FROM categories WHERE shop_id = ? AND LOWER(name) = LOWER(?)').get(Number(shopId), cleanName));
  if (existing) return existing;

  const nowTs = formatLocalDateTime();
  const r = await db.prepare(`
    INSERT INTO categories (shop_id, name, group_name, icon_key, accent_color, is_custom, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, 1, 0, ?)
  `).run(
    Number(shopId),
    cleanName,
    (group_name && String(group_name).trim()) || 'Custom Shop Categories',
    (icon_key && String(icon_key).trim()) || 'sparkle',
    (accent_color && String(accent_color).trim()) || '#10b981',
    nowTs
  );

  const created = plain(await db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(r.lastInsertRowid)));
  if (actor !== 'Auto') {
    await logAudit(shopId, 'CATEGORY_ADD', 'INFO', actor, created.name, `Created custom category "${created.name}"`, created);
  }
  return created;
}

async function deleteCategory(shopId, catId, actor = 'Owner') {
  const existing = plain(await db.prepare('SELECT * FROM categories WHERE id = ? AND shop_id = ?').get(Number(catId), Number(shopId)));
  if (!existing) throw new Error('Category not found');
  await db.prepare('DELETE FROM categories WHERE id = ? AND shop_id = ?').run(Number(catId), Number(shopId));
  await logAudit(shopId, 'CATEGORY_DELETE', 'WARN', actor, existing.name, `Removed category "${existing.name}"`, existing);
  return true;
}

async function logAudit(shopId, eventType, severity, actor, entityRef, summary, detailsObj = {}) {
  await db.prepare(`
    INSERT INTO audit_logs (shop_id, event_type, severity, actor, entity_ref, summary, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    Number(shopId),
    eventType,
    severity || 'INFO',
    actor || 'Owner',
    entityRef || '',
    summary,
    JSON.stringify(detailsObj || {}),
    formatLocalDateTime()
  );
}

async function generateNextSku(shopId) {
  const row = plain(await db.prepare('SELECT COUNT(*) AS cnt FROM items WHERE shop_id = ?').get(Number(shopId)));
  let nextNum = (row ? Number(row.cnt) : 0) + 1001;
  let candidate = `LM-${nextNum}`;
  while (await db.prepare('SELECT 1 FROM items WHERE shop_id = ? AND sku = ?').get(Number(shopId), candidate)) {
    nextNum++;
    candidate = `LM-${nextNum}`;
  }
  return candidate;
}

async function generateNextLotCode(shopId) {
  const row = plain(await db.prepare('SELECT COUNT(*) AS cnt FROM lots WHERE shop_id = ?').get(Number(shopId)));
  let nextNum = (row ? Number(row.cnt) : 0) + 1;
  let candidate = `BALE-${String(nextNum).padStart(2, '0')}`;
  while (await db.prepare('SELECT 1 FROM lots WHERE shop_id = ? AND code = ?').get(Number(shopId), candidate)) {
    nextNum++;
    candidate = `BALE-${String(nextNum).padStart(2, '0')}`;
  }
  return candidate;
}

async function generateNextReceiptNo(shopId, dateObj = new Date()) {
  const ymd = `${String(dateObj.getFullYear()).slice(-2)}${pad2(dateObj.getMonth() + 1)}${pad2(dateObj.getDate())}`;
  const todayStr = formatLocalDate(dateObj);
  const countRow = plain(await db.prepare(`SELECT COUNT(*) AS cnt FROM sales WHERE shop_id = ? AND substr(created_at, 1, 10) = ?`).get(Number(shopId), todayStr));
  const marker=(await db.prepare("SELECT value FROM shop_settings WHERE shop_id=? AND key='receipt_floor'").get(shopId))?.value;
  const offset=marker?.startsWith(todayStr+'/')?Number(marker.split('/')[1]):0;
  const seq = (countRow ? Number(countRow.cnt) : 0) + 1 + offset;
  let candidate = `RCP-${ymd}-${String(seq).padStart(3, '0')}`;
  while (await db.prepare('SELECT 1 FROM sales WHERE shop_id = ? AND receipt_no = ?').get(Number(shopId), candidate)) {
    candidate = `RCP-${ymd}-${String(seq).padStart(3, '0')}-${Math.floor(10 + Math.random() * 89)}`;
  }
  return candidate;
}

async function computeAuditReport(shopId, startDate, endDate) {
  const sid = Number(shopId);
  const salesSummary = plain(await db.prepare(`
    SELECT
      COUNT(*) AS transactions_count,
      COALESCE(SUM(items_count), 0) AS items_sold_count,
      COALESCE(SUM(asking_subtotal), 0) AS gross_asking_sales,
      COALESCE(SUM(total_discount), 0) AS total_discounts_given,
      COALESCE(SUM(grand_total), 0) AS net_sales_revenue,
      COALESCE(SUM(total_cost), 0) AS total_cogs,
      COALESCE(SUM(gross_profit), 0) AS gross_merchandise_profit,
      COALESCE(SUM(cash_paid), 0) AS cash_sales_collected,
      COALESCE(SUM(digital_paid), 0) AS digital_sales_collected,
      COALESCE(SUM(udhaar_amount), 0) AS udhaar_credit_issued,
      COALESCE(SUM(CASE WHEN digital_channel = 'EASYPAISA' OR payment_method = 'EASYPAISA' THEN digital_paid ELSE 0 END), 0) AS easypaisa_total,
      COALESCE(SUM(CASE WHEN digital_channel = 'JAZZCASH' OR payment_method = 'JAZZCASH' THEN digital_paid ELSE 0 END), 0) AS jazzcash_total,
      COALESCE(SUM(CASE WHEN digital_channel = 'BANK' OR payment_method = 'BANK' THEN digital_paid ELSE 0 END), 0) AS bank_total
    FROM sales
    WHERE shop_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
      AND status != 'REFUNDED'
  `).get(sid, startDate, endDate));

  const refundSummary = plain(await db.prepare(`
    SELECT
      COUNT(*) AS refunded_bills_count,
      COALESCE(SUM(grand_total), 0) AS refunded_amount
    FROM sales
    WHERE shop_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
      AND status = 'REFUNDED' AND NOT EXISTS (SELECT 1 FROM sale_returns WHERE sale_id=sales.id)
  `).get(sid, startDate, endDate));

  const returns = await db.prepare(`SELECT COUNT(DISTINCT sale_id) AS bills, coalesce(sum(amount),0) AS amount,
    coalesce(sum(cash),0) AS cash, coalesce(sum(digital),0) AS digital FROM sale_returns
    WHERE shop_id=? AND substr(created_at,1,10) BETWEEN ? AND ?`).get(sid,startDate,endDate);
  // Receipt totals are net of returns. Move tender adjustments to the day the money moved.
  const original = await db.prepare(`SELECT coalesce(sum(r.cash_from_sale),0) AS cash, coalesce(sum(r.digital),0) AS digital
    FROM sale_returns r JOIN sales s ON s.id=r.sale_id WHERE r.shop_id=? AND substr(s.created_at,1,10) BETWEEN ? AND ?`).get(sid,startDate,endDate);
  salesSummary.cash_sales_collected += original.cash - returns.cash;
  salesSummary.digital_sales_collected += original.digital - returns.digital;
  refundSummary.refunded_bills_count += returns.bills;
  refundSummary.refunded_amount += returns.amount;
  const expenseSummary = plain(await db.prepare(`
    SELECT
      COUNT(*) AS expenses_count,
      COALESCE(SUM(amount), 0) AS total_expenses,
      COALESCE(SUM(CASE WHEN payment_source = 'CASH' THEN amount ELSE 0 END), 0) AS cash_expenses,
      COALESCE(SUM(CASE WHEN payment_source != 'CASH' THEN amount ELSE 0 END), 0) AS digital_expenses
    FROM expenses
    WHERE shop_id = ? AND expense_date >= ? AND expense_date <= ?
  `).get(sid, startDate, endDate));

  const expensesByCategory = plainAll(await db.prepare(`
    SELECT category, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total
    FROM expenses
    WHERE shop_id = ? AND expense_date >= ? AND expense_date <= ?
    GROUP BY category
    ORDER BY total DESC
  `).all(sid, startDate, endDate));

  const khataRecovery = plain(await db.prepare(`
    SELECT
      COALESCE(SUM(amount), 0) AS total_recovered,
      COALESCE(SUM(CASE WHEN payment_method = 'CASH' THEN amount ELSE 0 END), 0) AS cash_recovered,
      COALESCE(SUM(CASE WHEN payment_method != 'CASH' THEN amount ELSE 0 END), 0) AS digital_recovered
    FROM khata_transactions
    WHERE shop_id = ? AND type = 'PAYMENT_RECEIVED'
      AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
  `).get(sid, startDate, endDate));

  const uploadsInPeriod = plain(await db.prepare(`
    SELECT
      COUNT(*) AS items_uploaded_rows,
      COALESCE(SUM(qty_total), 0) AS units_uploaded,
      COALESCE(SUM(asking_price * qty_total), 0) AS asking_value_uploaded,
      COALESCE(SUM(cost_price * qty_total), 0) AS cost_value_uploaded
    FROM items
    WHERE shop_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
  `).get(sid, startDate, endDate));

  const categoryBreakdown = plainAll(await db.prepare(`
    SELECT
      si.category,
      SUM(si.qty - si.qty_returned) AS units_sold,
      SUM(si.line_total) AS revenue,
      SUM(si.line_cost) AS cost,
      SUM(si.line_profit) AS profit,
      SUM(si.discount_amount * (si.qty - si.qty_returned)) AS discounts
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    WHERE s.shop_id = ? AND substr(s.created_at, 1, 10) >= ? AND substr(s.created_at, 1, 10) <= ?
      AND s.status != 'REFUNDED' AND (si.qty - si.qty_returned) > 0
    GROUP BY si.category
    ORDER BY revenue DESC
  `).all(sid, startDate, endDate));

  // Per-Cashier / Staff Counter Performance Audit
  const cashierBreakdown = plainAll(await db.prepare(`
    SELECT
      cashier_name,
      COUNT(*) AS bills_count,
      SUM(items_count) AS items_sold,
      SUM(grand_total) AS revenue,
      SUM(total_discount) AS discounts_given,
      SUM(gross_profit) AS gross_profit
    FROM sales
    WHERE shop_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
      AND status != 'REFUNDED'
    GROUP BY cashier_name
    ORDER BY revenue DESC
  `).all(sid, startDate, endDate));

  const dailySalesRows = plainAll(await db.prepare(`
    SELECT
      substr(created_at, 1, 10) AS day,
      COUNT(*) AS bills,
      SUM(items_count) AS units,
      SUM(grand_total) AS revenue,
      SUM(gross_profit) AS gross_profit,
      SUM(total_discount) AS discounts
    FROM sales
    WHERE shop_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
      AND status != 'REFUNDED'
    GROUP BY substr(created_at, 1, 10)
    ORDER BY day ASC
  `).all(sid, startDate, endDate));

  const dailyExpRows = plainAll(await db.prepare(`
    SELECT expense_date AS day, SUM(amount) AS expenses
    FROM expenses
    WHERE shop_id = ? AND expense_date >= ? AND expense_date <= ?
    GROUP BY expense_date
  `).all(sid, startDate, endDate));

  const expMap = {};
  for (const r of dailyExpRows) expMap[r.day] = Number(r.expenses || 0);
  for (const day of Object.keys(expMap)) {
    if (!dailySalesRows.some(row=>row.day===day)) dailySalesRows.push({day,bills:0,units:0,revenue:0,gross_profit:0,discounts:0});
  }
  const dailyTrend = dailySalesRows.sort((a,b)=>a.day.localeCompare(b.day)).map((r) => ({
    ...r,
    expenses: expMap[r.day] || 0,
    net_profit: Number(r.gross_profit || 0) - (expMap[r.day] || 0)
  }));

  const todayStr = formatLocalDate();
  const availableItems = plainAll(await db.prepare(`
    SELECT id, sku, title, category, grade, image_url, asking_price, cost_price, qty_available, created_at
    FROM items
    WHERE shop_id = ? AND status = 'available' AND qty_available > 0
    ORDER BY created_at ASC
  `).all(sid));

  let liveStockUnits = 0;
  let liveStockAskingValue = 0;
  let liveStockCostValue = 0;
  const agingBuckets = {
    fresh_0_7: { count: 0, value: 0 },
    moderate_8_14: { count: 0, value: 0 },
    aging_15_30: { count: 0, value: 0 },
    dead_30_plus: { count: 0, value: 0 }
  };
  const agingAlerts = [];

  const todayMs = new Date(`${todayStr}T12:00:00`).getTime();
  for (const it of availableItems) {
    const qty = Number(it.qty_available || 0);
    const val = Number(it.asking_price || 0) * qty;
    liveStockUnits += qty;
    liveStockAskingValue += val;
    liveStockCostValue += Number(it.cost_price || 0) * qty;

    const itemDateStr = (it.created_at || todayStr).slice(0, 10);
    const ageDays = Math.max(0, Math.round((todayMs - new Date(`${itemDateStr}T12:00:00`).getTime()) / 86400000));
    if (ageDays <= 7) {
      agingBuckets.fresh_0_7.count += qty;
      agingBuckets.fresh_0_7.value += val;
    } else if (ageDays <= 14) {
      agingBuckets.moderate_8_14.count += qty;
      agingBuckets.moderate_8_14.value += val;
    } else if (ageDays <= 30) {
      agingBuckets.aging_15_30.count += qty;
      agingBuckets.aging_15_30.value += val;
      agingAlerts.push({ ...it, age_days: ageDays });
    } else {
      agingBuckets.dead_30_plus.count += qty;
      agingBuckets.dead_30_plus.value += val;
      agingAlerts.push({ ...it, age_days: ageDays });
    }
  }

  const lotsRaw = plainAll(await db.prepare(`SELECT * FROM lots WHERE shop_id = ? ORDER BY id DESC`).all(sid));
  const byLot = rows => new Map(rows.map(r => [r.lot_id, r]));
  const stock = byLot(await db.prepare(`
    SELECT lot_id, SUM(qty_total) AS uploaded_pieces, SUM(qty_available) AS remaining_pieces,
      SUM(qty_sold) AS sold_pieces, SUM(qty_available * asking_price) AS unsold_asking_value
    FROM items WHERE shop_id = ? AND lot_id IS NOT NULL GROUP BY lot_id`).all(sid));
  const proceeds = byLot(await db.prepare(`
    SELECT i.lot_id, SUM(si.line_total) AS realized_revenue
    FROM sale_items si JOIN items i ON i.id=si.item_id JOIN sales s ON s.id=si.sale_id
    WHERE s.shop_id = ? AND i.shop_id=s.shop_id AND i.lot_id IS NOT NULL AND s.status != 'REFUNDED'
    GROUP BY i.lot_id`).all(sid));
  let totalSupplierPayable = 0;
  const lotsAudit = lotsRaw.map((lot) => {
    totalSupplierPayable += Number(lot.balance_due || 0);
    const itemStats = stock.get(lot.id) || {};
    const revStats = proceeds.get(lot.id) || {};
    const totalCost = Number(lot.total_cost || 0);
    const realizedRev = Number(revStats.realized_revenue || 0);
    const recoveryPct = totalCost > 0 ? Math.round((realizedRev / totalCost) * 1000) / 10 : 100;
    const netCashPosition = realizedRev - totalCost;

    return {
      ...lot,
      uploaded_pieces: Number(itemStats.uploaded_pieces || 0),
      remaining_pieces: Number(itemStats.remaining_pieces || 0),
      sold_pieces: Number(itemStats.sold_pieces || 0),
      unsold_asking_value: Number(itemStats.unsold_asking_value || 0),
      realized_revenue: realizedRev,
      recovery_pct: recoveryPct,
      is_breakeven: realizedRev >= totalCost,
      net_cash_position: netCashPosition,
      projected_total_revenue: realizedRev + Number(itemStats.unsold_asking_value || 0),
      projected_total_profit: realizedRev + Number(itemStats.unsold_asking_value || 0) - totalCost
    };
  });

  const settings = await getSettings(sid);
  const openingFloat = Number(settings.opening_cash_float || 0);
  const netRevenue = Number(salesSummary.net_sales_revenue || 0);
  const grossMerchProfit = Number(salesSummary.gross_merchandise_profit || 0);
  const totalExpenses = Number(expenseSummary.total_expenses || 0);
  const pureNetProfit = grossMerchProfit - totalExpenses;
  const grossAsking = Number(salesSummary.gross_asking_sales || 0);
  const totalDisc = Number(salesSummary.total_discounts_given || 0);
  const discountRatePct = grossAsking > 0 ? Math.round((totalDisc / grossAsking) * 1000) / 10 : 0;
  const netMarginPct = netRevenue > 0 ? Math.round((pureNetProfit / netRevenue) * 1000) / 10 : 0;

  const expectedCashInDrawer =
    openingFloat +
    Number(salesSummary.cash_sales_collected || 0) +
    Number(khataRecovery.cash_recovered || 0) -
    Number(expenseSummary.cash_expenses || 0);

  const totalUdhaarReceivable = Number(plain(await db.prepare(`SELECT COALESCE(SUM(credit_balance), 0) AS total FROM customers WHERE shop_id = ?`).get(sid)).total || 0);

  const smartInsights = [];
  if (categoryBreakdown.length > 0) {
    const topProfitCat = [...categoryBreakdown].sort((a, b) => Number(b.profit) - Number(a.profit))[0];
    smartInsights.push({
      type: 'success',
      title: 'Top Profit Category',
      detail: `${topProfitCat.category} generated ${settings.currency || 'Rs.'} ${Math.round(topProfitCat.profit).toLocaleString()} profit across ${topProfitCat.units_sold} pcs sold.`
    });
  }
  if (discountRatePct > Number(settings.max_discount_warn_pct || 20)) {
    smartInsights.push({
      type: 'warning',
      title: 'High Counter Bargain Leakage',
      detail: `Bargain discounts reached ${discountRatePct}% of asking price (above ${settings.max_discount_warn_pct}% guard). Check Staff Counter breakdown below.`
    });
  } else if (grossAsking > 0) {
    smartInsights.push({
      type: 'info',
      title: 'Healthy Bargain Discipline',
      detail: `Counter haggling leakage is well-controlled at ${discountRatePct}% of asking value, protecting a ${netMarginPct}% net margin.`
    });
  }
  if (totalSupplierPayable > 0) {
    smartInsights.push({
      type: 'warning',
      title: 'Wholesale Bale Dealer Payable',
      detail: `${settings.currency || 'Rs.'} ${Math.round(totalSupplierPayable).toLocaleString()} balance is payable to wholesale bale suppliers. Settle from Bales / Lots tab.`
    });
  }
  if (totalUdhaarReceivable > 0) {
    smartInsights.push({
      type: 'info',
      title: 'Customer Khata Receivable',
      detail: `${settings.currency || 'Rs.'} ${Math.round(totalUdhaarReceivable).toLocaleString()} is receivable from Khata customers. Send 1-click WhatsApp reminders from Khata tab.`
    });
  }
  if (agingAlerts.length > 0) {
    smartInsights.push({
      type: 'warning',
      title: `${agingAlerts.length} Slow-Moving Rack Item(s)`,
      detail: `Apply a -20% clearance markdown on 15d+ stock to unlock ${settings.currency || 'Rs.'} ${Math.round(agingBuckets.aging_15_30.value + agingBuckets.dead_30_plus.value).toLocaleString()} in cash.`
    });
  } else if (liveStockUnits > 0) {
    smartInsights.push({
      type: 'success',
      title: 'Zero Dead-Stock Bottleneck',
      detail: `All ${liveStockUnits} active rack pieces are fresh (<15 days old) with ${settings.currency || 'Rs.'} ${Math.round(liveStockAskingValue - liveStockCostValue).toLocaleString()} unrealized profit.`
    });
  }

  return {
    period: { start_date: startDate, end_date: endDate, generated_at: formatLocalDateTime() },
    pnl: {
      transactions_count: Number(salesSummary.transactions_count || 0),
      items_sold_count: Number(salesSummary.items_sold_count || 0),
      gross_asking_sales: grossAsking,
      total_discounts_given: totalDisc,
      discount_leakage_pct: discountRatePct,
      refunded_bills_count: Number(refundSummary.refunded_bills_count || 0),
      refunded_amount: Number(refundSummary.refunded_amount || 0),
      net_sales_revenue: netRevenue,
      total_cogs: Number(salesSummary.total_cogs || 0),
      gross_merchandise_profit: grossMerchProfit,
      total_expenses: totalExpenses,
      pure_net_profit: pureNetProfit,
      net_margin_pct: netMarginPct
    },
    payments_and_drawer: {
      cash_refunds: returns.cash,
      opening_cash_float: openingFloat,
      cash_sales_collected: Number(salesSummary.cash_sales_collected || 0),
      khata_cash_recovered: Number(khataRecovery.cash_recovered || 0),
      cash_expenses_paid: Number(expenseSummary.cash_expenses || 0),
      expected_cash_in_drawer: expectedCashInDrawer,
      digital_sales_collected: Number(salesSummary.digital_sales_collected || 0),
      khata_digital_recovered: Number(khataRecovery.digital_recovered || 0),
      easypaisa_total: Number(salesSummary.easypaisa_total || 0),
      jazzcash_total: Number(salesSummary.jazzcash_total || 0),
      bank_total: Number(salesSummary.bank_total || 0),
      udhaar_issued_in_period: Number(salesSummary.udhaar_credit_issued || 0),
      total_udhaar_receivable_all_time: totalUdhaarReceivable,
      total_supplier_payable_all_time: totalSupplierPayable
    },
    uploads_in_period: uploadsInPeriod,
    expenses_by_category: expensesByCategory,
    category_breakdown: categoryBreakdown,
    cashier_breakdown: cashierBreakdown,
    daily_trend: dailyTrend,
    live_inventory_audit: {
      available_units: liveStockUnits,
      asking_value: liveStockAskingValue,
      cost_value: liveStockCostValue,
      projected_unrealized_profit: liveStockAskingValue - liveStockCostValue,
      aging_buckets: agingBuckets,
      aging_alerts: agingAlerts.slice(0, 25)
    },
    lots_roi_audit: lotsAudit,
    smart_insights: smartInsights
  };
}

module.exports = {
  initSchema,
  db,
  DATA_DIR,
  UPLOADS_DIR,
  BACKUPS_DIR,
  DB_PATH,
  plain,
  plainAll,
  formatLocalDate,
  formatLocalDateTime,
  shiftDays,
  hashSecret,
  verifySecret,
  hasAnyRegisteredUsers,
  registerShopAndOwner,
  authenticateUser,
  resetPasswordWithRecoveryPin,
  getSessionAuth,
  destroySession,
  getPublicUser,
  getShop,
  listShopStaff,
  createStaffMember,
  updateStaffMember,
  getSettings,
  updateSettings,
  getCategories,
  addCustomCategory,
  deleteCategory,
  logAudit,
  generateNextSku,
  generateNextLotCode,
  generateNextReceiptNo,
  computeAuditReport
};
