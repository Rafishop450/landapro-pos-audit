process.env.TZ = process.env.TZ || 'Asia/Karachi';
const crypto = require('node:crypto');
const http = require('node:http');
const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const validMoney = v => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1e10 && Math.abs(round2(v)-Number(v)) < 1e-7;
const { gzip, gunzip } = require("node:zlib");
const { promisify } = require("node:util");
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { URL } = require('node:url');

const {
  db, initSchema,
  UPLOADS_DIR,
  BACKUPS_DIR,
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
  listShopStaff,
  createStaffMember,
  updateStaffMember,
  getSettings,
  getShop,
  updateSettings,
  getCategories,
  addCustomCategory,
  deleteCategory,
  logAudit,
  generateNextSku,
  generateNextLotCode,
  generateNextReceiptNo,
  computeAuditReport
} = require('./db');

const archive = require('./archive');
const temporaryStorage = Boolean(process.env.RENDER) && !db.postgres;
const storage = db.postgres ? 'postgresql' : 'sqlite';
const PORT = Number(process.env.PORT || 4550);
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'landapro_session';

// Only committed changes may send an event to the corresponding shop.
const sseClients = new Map();

function broadcastEvent(shopId, eventName, payload = {}) {
  db.afterCommit(() => publishEvent(shopId, eventName, payload));
}

function publishEvent(shopId, eventName, payload) {
  if (payload.action==='reset') {
    clearTimeout(backupTimers.get(shopId)?.timer);
    backupTimers.delete(shopId);
  } else scheduleBackup(shopId, eventName === 'day_closed'||payload.action==='restore'||payload.action==='cleanup');
  if(['reset','restore'].includes(payload.action))notifyShop(shopId,'period_changed');
  notifyShop(shopId, eventName);
}

function closeSessions(predicate) {
  db.afterCommit(() => {
    for (const [res, session] of sseClients) if (predicate(session)) res.end();
  });
}

function notifyShop(shopId, eventName, info = {}) {
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(info)}\n\n`;
  for (const [res, session] of sseClients) {
    if (session.shopId !== shopId || res.writableEnded) continue;
    if (eventName === 'snapshot' && session.role !== 'OWNER') continue;
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

function getLanUrls(port) {
  let nets;
  if (process.env.RENDER) return [];
  try { nets = os.networkInterfaces(); } catch { return []; }
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function sendJson(res, statusCode, obj, extraHeaders = {}) {
  if (db.stage(statusCode, () => sendJson(res, statusCode, obj, extraHeaders))) return;
  const hiddenFields = new Set(['owner_pin','cost_price','line_cost','line_profit','gross_profit','total_cost','avg_unit_cost','default_cost_ratio','purchase_cost','transport_cost','balance_due','amount_paid']);
  const body = JSON.stringify(obj, res.cashier ? (key,val)=>hiddenFields.has(key)?undefined:val : undefined);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function extractSessionToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${SESSION_COOKIE}=`)) {
      return trimmed.slice(SESSION_COOKIE.length + 1).trim();
    }
  }
  return '';
}

function buildSessionCookieHeader(token, maxAgeSeconds = 30 * 86400) {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${process.env.RENDER ? '; Secure' : ''}`;
}

function readJsonBody(req, maxBytes = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large (max 40MB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

async function saveBase64Image(shopId, dataUrl, prefix = 'item') {
  if (!dataUrl || typeof dataUrl !== 'string') return '';
  if (dataUrl.startsWith('/uploads/')) {
    const media = await db.prepare('SELECT filename FROM media_files WHERE shop_id=? AND filename=?')
      .get(shopId, path.basename(dataUrl));
    if (!media) throw new Error('Choose a photo from this shop.');
    return '/uploads/' + media.filename;
  }

  const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) throw new Error('Invalid photo data. Choose the photo again.');

  let ext = match[1].toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  if (ext === 'svg+xml') ext = 'svg';
  if (!['jpg', 'png', 'webp', 'svg', 'gif'].includes(ext)) throw new Error('Unsupported photo format.');

  const mime = MIME_TYPES['.' + ext] || 'image/jpeg';
  const b64 = match[2];
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 === 1) throw new Error('Invalid photo data.');

  const filename = `${prefix}_s${shopId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  await db.prepare(`INSERT INTO media_files (filename, shop_id, mime_type, data_b64, created_at)
    VALUES (?, ?, ?, ?, ?)`).run(filename, Number(shopId), mime, b64, formatLocalDateTime());
  return `/uploads/${filename}`;
}

function resolvePeriodDates(period, customStart, customEnd) {
  const today = formatLocalDate();
  if (period === 'custom' && customStart && customEnd) {
    return {
      startDate: customStart,
      endDate: customEnd,
      prevStartDate: shiftDays(customStart, -1 - Math.round((Date.parse(customEnd)-Date.parse(customStart))/86400000)),
      prevEndDate: shiftDays(customStart, -1)
    };
  }
  if (period === 'yesterday') {
    const y = shiftDays(today, -1);
    const yPrev = shiftDays(today, -2);
    return { startDate: y, endDate: y, prevStartDate: yPrev, prevEndDate: yPrev };
  }
  if (period === 'weekly') {
    const start = shiftDays(today, -6);
    return {
      startDate: start,
      endDate: today,
      prevStartDate: shiftDays(start, -7),
      prevEndDate: shiftDays(start, -1)
    };
  }
  if (period === 'monthly') {
    const start = `${today.slice(0, 7)}-01`;
    const [yr, mo] = today.split('-').map(Number);
    const prevMonthEnd = formatLocalDate(new Date(yr, mo - 1, 0, 12, 0, 0));
    const prevMonthStart = `${prevMonthEnd.slice(0, 7)}-01`;
    return {
      startDate: start,
      endDate: today,
      prevStartDate: prevMonthStart,
      prevEndDate: prevMonthEnd
    };
  }
  if (period === 'last30') {
    const start = shiftDays(today, -29);
    return {
      startDate: start,
      endDate: today,
      prevStartDate: shiftDays(start, -30),
      prevEndDate: shiftDays(start, -1)
    };
  }
  if (period === 'all') {
    return {
      startDate: '2000-01-01',
      endDate: '2099-12-31',
      prevStartDate: '1999-01-01',
      prevEndDate: '1999-12-31'
    };
  }
  const y = shiftDays(today, -1);
  return { startDate: today, endDate: today, prevStartDate: y, prevEndDate: y };
}

async function getSaleWithItems(shopId, saleIdOrReceipt) {
  let sale = null;
  if (/^\d+$/.test(String(saleIdOrReceipt))) {
    sale = plain(await db.prepare('SELECT * FROM sales WHERE shop_id = ? AND id = ?').get(Number(shopId), Number(saleIdOrReceipt)));
  }
  if (!sale) {
    sale = plain(await db.prepare('SELECT * FROM sales WHERE shop_id = ? AND UPPER(receipt_no) = UPPER(?)').get(Number(shopId), String(saleIdOrReceipt)));
  }
  if (!sale) return null;
  const items = plainAll(await db.prepare('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id ASC').all(sale.id));
  const returns = plainAll(await db.prepare('SELECT * FROM sale_returns WHERE shop_id=? AND sale_id=? ORDER BY id').all(shopId,sale.id));
  return { ...sale, items, returns };
}

async function buildShopBackupObject(shopId) {
  const sid = Number(shopId);
  const sales = plainAll(await db.prepare('SELECT * FROM sales WHERE shop_id = ? ORDER BY id ASC').all(sid));
  const saleItems = plainAll(await db.prepare('SELECT si.* FROM sale_items si JOIN sales s ON si.sale_id=s.id WHERE s.shop_id=? ORDER BY si.id').all(sid));

  return {
    exported_at: formatLocalDateTime(),
    app: 'Retail POS 4.3.1',
    workspace_key: (await getShop(sid)).workspace_key,
    format_version: 4,
    shop_id: sid,
    settings: { ...await getSettings(sid), owner_pin: undefined, archive_verified_at: undefined, receipt_floor: undefined },
    categories: await getCategories(sid),
    lots: plainAll(await db.prepare('SELECT * FROM lots WHERE shop_id = ? ORDER BY id ASC').all(sid)),
    items: plainAll(await db.prepare('SELECT * FROM items WHERE shop_id = ? ORDER BY id ASC').all(sid)),
    customers: plainAll(await db.prepare('SELECT * FROM customers WHERE shop_id = ? ORDER BY id ASC').all(sid)),
    sales,
    sale_items: saleItems,
    sale_returns: plainAll(await db.prepare('SELECT * FROM sale_returns WHERE shop_id=? ORDER BY id').all(sid)),
    expenses: plainAll(await db.prepare('SELECT * FROM expenses WHERE shop_id = ? ORDER BY id ASC').all(sid)),
    khata_transactions: plainAll(await db.prepare('SELECT * FROM khata_transactions WHERE shop_id = ? ORDER BY id ASC').all(sid)),
    day_closures: plainAll(await db.prepare('SELECT * FROM day_closures WHERE shop_id = ? ORDER BY id ASC').all(sid)),
    audit_logs: plainAll(await db.prepare('SELECT * FROM audit_logs WHERE shop_id = ? ORDER BY id DESC').all(sid)).map(r=>r.event_type==='SETTINGS_UPDATE'?{...r,details_json:'{}'}:r),
    media_files: plainAll(await db.prepare('SELECT * FROM media_files WHERE shop_id = ?').all(sid))
  };
}

const backupTimers = new Map();
function scheduleBackup(shopId, closing) {
  const pending = backupTimers.get(shopId);
  if (pending) { pending.closing ||= closing; return; }
  const entry = { closing };
  backupTimers.set(shopId, entry);
  entry.timer=setTimeout(() => {
    backupTimers.delete(shopId);
    db.transaction(() => performAutoDailyBackup(shopId, entry.closing), {write: db.postgres, snapshot:true, snapshotShop:shopId})
      .then(savedAt => { if (savedAt===false) notifyShop(shopId,'snapshot',{limited:true}); else if (savedAt) notifyShop(shopId, 'snapshot', {savedAt}); })
      .catch(() => {
        console.error('Could not save the automatic shop snapshot.');
        notifyShop(shopId, 'snapshot', {failed:true});
      });
  }, 2500).unref();
}

async function performAutoDailyBackup(shopId, closing) {
    const today = formatLocalDate();
    if (db.postgres) {
      const previous = await db.prepare('SELECT saved_at FROM shop_snapshots WHERE shop_id=?').get(shopId);
      if (!closing && previous?.saved_at.startsWith(today)) return;
      const size = await db.prepare('SELECT SUM(length(data_b64)) AS bytes FROM media_files WHERE shop_id=?').get(shopId);
      if (size.bytes > 55 * 1024 * 1024 || await archive.nearLimit()) return false;
      const snapshot = await buildShopBackupObject(shopId);
      const json = JSON.stringify(snapshot);
      if (Buffer.byteLength(json) > 60 * 1024 * 1024) return false;
      const payload = await promisify(gzip)(json);
      await db.prepare(`INSERT INTO shop_snapshots (shop_id,saved_at,payload) VALUES(?,?,?)
        ON CONFLICT(shop_id) DO UPDATE SET saved_at=excluded.saved_at,payload=excluded.payload`)
        .run(shopId,snapshot.exported_at,payload);
      return snapshot.exported_at;
    }
    const targetFile = path.join(BACKUPS_DIR, `auto_backup_shop${shopId}_${today}.json`);
    // Refresh the daily snapshot after changes, including the final close.
    const snapshot = await buildShopBackupObject(shopId);
    fs.writeFileSync(targetFile + '.tmp', JSON.stringify(snapshot), { mode: 0o600 });
    fs.renameSync(targetFile + '.tmp',targetFile);
    const prefix = 'auto_backup_shop' + shopId + '_';
    for (const name of fs.readdirSync(BACKUPS_DIR).filter(n=>n.startsWith(prefix) && n.endsWith('.json')).sort().slice(0,-7)) {
      fs.unlinkSync(path.join(BACKUPS_DIR,name));
    }

}

function serveStaticFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheHdr = (base === 'sw.js' || base === 'manifest.webmanifest' || base === 'index.html')
    ? 'no-store, no-cache, must-revalidate'
    : 'no-cache';
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cacheHdr
    });
    res.end(content);
  });
}

function requireOwnerOrManager(auth, res) {
  if (!['OWNER', 'MANAGER'].includes(auth.user.role)) {
    sendJson(res, 403, { ok: false, error: 'Restricted to Shop Owner or Manager account' });
    return false;
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(parsedUrl.pathname);
    const method = req.method.toUpperCase();

    // 0. Public Render Cloud Healthcheck
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        status: 'healthy',
        app: 'Retail POS 4.4.3',
        node: process.version,
        uptime_sec: Math.round(process.uptime()),
        temporaryStorage, storage
      });
    }

    // Serve Public Frontend Shell Assets (supports both ./public/ and root flat layout safely)
    const ALLOWED_FRONTEND_ASSETS = new Set([
      'index.html', 'styles.css', 'app.js', 'icons.js', 'thermal.js',
      'favicon.ico', 'counter.webp', 'retail.css', 'retail.js', 'recovery.js',
      'features.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
      'icon-maskable-192.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'sw.js'
    ]);
    if (method === 'GET' && !pathname.startsWith('/api/') && !pathname.startsWith('/uploads/')) {
      const cleanRel = pathname === '/' ? 'index.html' : path.basename(pathname);
      const targetAsset = ALLOWED_FRONTEND_ASSETS.has(cleanRel) ? cleanRel : 'index.html';
      const inPublic = path.join(PUBLIC_DIR, targetAsset);
      const inRoot = path.join(__dirname, targetAsset);
      if (fs.existsSync(inPublic) && fs.statSync(inPublic).isFile()) {
        return serveStaticFile(res, inPublic);
      }
      if (fs.existsSync(inRoot) && fs.statSync(inRoot).isFile()) {
        return serveStaticFile(res, inRoot);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Frontend asset not found');
      return;
    }

    if (pathname==='/api/archive/part' && method==='POST') {
      try { req.part=await archive.readPart(req); }
      catch { return sendJson(res,400,{ok:false,error:'Upload interrupted. Select the backup again.'}); }
    } else if (['POST','PUT','PATCH'].includes(method)) {
      try { req.json = await readJsonBody(req, pathname === '/api/restore' ? 60*1024*1024 : undefined); }
      catch { return sendJson(res,400,{ok:false,error:'Invalid or oversized request body.'}); }
    }
    const token = extractSessionToken(req);
    await db.transaction(() => handleRequest(req, res, parsedUrl, pathname, method, token),
      {token, write:method !== 'GET'});
  } catch (err) {
    console.error('Request failed', err.code || 'database or application error');
    if (res.headersSent) return res.end();
    sendJson(res,503,{ok:false,error:'Save or connection could not be confirmed. Refresh and check your records before retrying.'});
  }
});

async function handleRequest(req, res, parsedUrl, pathname, method, token) {
    // 1. Public Auth Status, Register, Login, Recover & Logout Endpoints
    const auth = await getSessionAuth(token);
    // A cached tab must not write to a different shop after a shared-browser login.
    const expected = req.headers['x-pos-workspace'];
    if (expected && (!auth || expected !== auth.shop.workspace_key + '-' + auth.user.id)) {
      return sendJson(res,409,{ok:false,code:'ACCOUNT_CHANGED',error:'The active account changed. Please sign in again.'});
    }

    if (method === 'GET' && pathname === '/api/auth/status') {
      return sendJson(res, 200, {
        ok: true,
        authenticated: Boolean(auth),
        temporaryStorage, storage, has_registered_shops: await hasAnyRegisteredUsers(),
        user: auth?.user || null,
        shop: auth?.shop || null
      });
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = req.json;
      try {
        const result = await registerShopAndOwner(body);
        return sendJson(
          res,
          201,
          { ok: true, user: result.user, shop: result.shop },
          { 'Set-Cookie': buildSessionCookieHeader(result.session.token) }
        );
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = req.json;
      try {
        const result = await authenticateUser(body.login_id, body.password);
        return sendJson(
          res,
          200,
          { ok: true, user: result.user, shop: result.shop },
          { 'Set-Cookie': buildSessionCookieHeader(result.session.token) }
        );
      } catch (err) {
        return sendJson(res, 401, { ok: false, error: err.message });
      }
    }

    if (method === 'POST' && pathname === '/api/auth/recover') {
      const body = req.json;
      try {
        const userId = await resetPasswordWithRecoveryPin(body.login_id, body.recovery_pin, body.new_password);
        closeSessions(s => s.userId === userId);
        return sendJson(res, 200, { ok: true, message: 'Password reset successful! You can now sign in.' });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      if (token) {
        await destroySession(token);
        closeSessions(s => s.token === token);
      }
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` }
      );
    }

    // --- ALL ROUTES BELOW REQUIRE AUTHENTICATED SESSION ---
    if (!auth) {
      return sendJson(res, 401, { ok: false, error: 'Please register or sign in to access your shop POS.' });
    }

    const shopId = Number(auth.shopId);
    res.cashier = auth.user.role==='CASHIER';
    const actorName = auth.user.full_name;

    if (pathname.startsWith('/api/archive/')) return archive.route(req,res,parsedUrl,auth,sendJson,broadcastEvent);

    // Uploaded Media (Authenticated)
    if (method === 'GET' && pathname.startsWith('/uploads/')) {
      const safeName = path.basename(pathname);
      const mediaRow = await db.prepare('SELECT * FROM media_files WHERE shop_id=? AND filename=?').get(shopId,safeName);
      const legacy = !db.postgres && /^studio_[a-z0-9_]+\.svg$/.test(safeName) && await db.prepare('SELECT 1 FROM items WHERE shop_id=? AND image_url=?').get(shopId,pathname);
      const fullPath = path.join(UPLOADS_DIR, safeName);
      if (mediaRow || (legacy && fs.existsSync(fullPath))) {
        const buf = mediaRow ? Buffer.from(mediaRow.data_b64, 'base64') : fs.readFileSync(fullPath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(safeName)] || 'application/octet-stream',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store' });
        return res.end(buf);
      }
      return sendJson(res,404,{ok:false,error:'Photo not found'});
    }

    // SSE Live Stream (Scoped to shopId)
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(`event: connected\ndata: {"ts":"${formatLocalDateTime()}","shopId":${shopId}}\n\n`);
      sseClients.set(res, { shopId, userId: auth.user.id, token, role: auth.user.role });
      const heartbeat = db.outside(() => setInterval(() => {
        if (Date.now() >= auth.expiresAt) return res.end();
        res.write(': active\n\n');
      }, 25000));
      res.on('close', () => { clearInterval(heartbeat); sseClients.delete(res); });
      return;
    }

    // Change Own Password
    if (method === 'POST' && pathname === '/api/auth/change-password') {
      const body = req.json;
      const row = plain(await db.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id));
      if (!row || !verifySecret(String(body.current_password || ''), row.password_salt, row.password_hash)) {
        return sendJson(res, 400, { ok: false, error: 'Current password is incorrect' });
      }
      if (String(body.new_password || '').length < 6) {
        return sendJson(res, 400, { ok: false, error: 'New password must be at least 6 characters' });
      }
      const { salt, hash } = hashSecret(String(body.new_password));
      await db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, auth.user.id);
      await logAudit(shopId, 'PASSWORD_CHANGE', 'INFO', actorName, auth.user.login_id, 'Account password updated', {});
      return sendJson(res, 200, { ok: true });
    }

    // Staff & Team Accounts Management (Owner Only)
    if (pathname === '/api/staff') {
      if (!requireOwnerOrManager(auth, res)) return;
      if (method === 'GET') {
        return sendJson(res, 200, { ok: true, staff: await listShopStaff(shopId) });
      }
      if (method === 'POST') {
        if (auth.user.role !== 'OWNER') return sendJson(res, 403, { ok: false, error: 'Only Shop Owner can create staff logins' });
        const body = req.json;
        try {
          const member = await createStaffMember(shopId, body, actorName);
          return sendJson(res, 201, { ok: true, member, staff: await listShopStaff(shopId) });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
    }

    const staffIdMatch = pathname.match(/^\/api\/staff\/(\d+)$/);
    if (staffIdMatch && method === 'PUT') {
      if (auth.user.role !== 'OWNER') return sendJson(res, 403, { ok: false, error: 'Only Shop Owner can modify staff accounts' });
      const body = req.json;
      try {
        const updated = await updateStaffMember(shopId, Number(staffIdMatch[1]), body, actorName);
        if (!updated.is_active || body.new_password || body.role) closeSessions(s => s.userId === updated.id);
        return sendJson(res, 200, { ok: true, member: updated, staff: await listShopStaff(shopId) });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    // 1. Bootstrap Authenticated Shop State
    if (method === 'GET' && pathname === '/api/bootstrap') {
      const today = formatLocalDate();
      const settings = await getSettings(shopId);
      const categories = await getCategories(shopId);
      const items = plainAll(await db.prepare(`
        SELECT i.*, l.code AS lot_code, l.name AS lot_name
        FROM items i
        LEFT JOIN lots l ON l.id = i.lot_id
        WHERE i.shop_id = ? AND i.status != 'archived'
        ORDER BY CASE WHEN i.status = 'available' THEN 0 ELSE 1 END, i.id DESC
      `).all(shopId));
      const lots = plainAll(await db.prepare('SELECT * FROM lots WHERE shop_id = ? ORDER BY id DESC').all(shopId));
      const customers = plainAll(await db.prepare('SELECT * FROM customers WHERE shop_id = ? ORDER BY credit_balance DESC, name ASC').all(shopId));
      const recentSales = plainAll(await db.prepare('SELECT * FROM sales WHERE shop_id = ? ORDER BY id DESC LIMIT 45').all(shopId));
      const expenses = plainAll(await db.prepare('SELECT * FROM expenses WHERE shop_id = ? ORDER BY expense_date DESC, id DESC LIMIT 50').all(shopId));
      const staff = auth.user.role === 'CASHIER' ? [] : await listShopStaff(shopId);
      const todayAudit = await computeAuditReport(shopId, today, today);
      const closure = await db.prepare('SELECT * FROM day_closures WHERE shop_id=? AND closure_date=? ORDER BY id DESC LIMIT 1').get(shopId,today);
      if (auth.user.role === 'CASHIER') {
        delete settings.owner_pin;
        for (const x of [...items,...lots,...recentSales]) {
          for (const key of ['cost_price','gross_profit','avg_unit_cost','total_cost','purchase_cost','transport_cost','amount_paid','balance_due']) delete x[key];
        }
        todayAudit.pnl = { net_sales_revenue:todayAudit.pnl.net_sales_revenue };
        todayAudit.live_inventory_audit = { available_units:todayAudit.live_inventory_audit.available_units };
        for (const k of Object.keys(todayAudit)) if (!['pnl','live_inventory_audit'].includes(k)) delete todayAudit[k];
      }

      return sendJson(res, 200, {
        ok: true,
        week: auth.user.role==='CASHIER' ? [] : plainAll(await db.prepare(`SELECT substr(created_at,1,10) AS day, SUM(grand_total) AS revenue
          FROM sales WHERE shop_id=? AND status!='REFUNDED' AND substr(created_at,1,10) BETWEEN ? AND ? GROUP BY 1`).all(shopId,shiftDays(today,-6),today)),
        today, temporaryStorage, storage,
        snapshotAt: db.postgres && auth.user.role === 'OWNER'
          ? (await db.prepare('SELECT saved_at FROM shop_snapshots WHERE shop_id=?').get(shopId))?.saved_at : null,
        closedToday: Boolean(closure),
        user: auth.user,
        shop: auth.shop,
        lanUrls: getLanUrls(PORT),
        settings,
        categories,
        items,
        lots,
        customers,
        recentSales,
        expenses,
        staff,
        todayAudit
      });
    }

    // 1B. Categories & Custom Category Studio API
    if (pathname === '/api/categories') {
      if (method === 'GET') {
        return sendJson(res, 200, { ok: true, categories: await getCategories(shopId) });
      }
      if (method === 'POST') {
        const body = req.json;
        try {
          const created = await addCustomCategory(shopId, body, actorName);
          broadcastEvent(shopId, 'categories_updated', { category: created });
          return sendJson(res, 201, { ok: true, category: created, categories: await getCategories(shopId) });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
    }

    const catDelMatch = pathname.match(/^\/api\/categories\/(\d+)$/);
    if (method === 'DELETE' && catDelMatch) {
      try {
        await deleteCategory(shopId, Number(catDelMatch[1]), actorName);
        broadcastEvent(shopId, 'categories_updated', {});
        return sendJson(res, 200, { ok: true, categories: await getCategories(shopId) });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    // 2. Snap & Price Item Upload
    if (method === 'POST' && pathname === '/api/items') {
      const body = req.json;
      const rawList = Array.isArray(body.items) ? body.items : [body];
      if (rawList.length === 0) return sendJson(res, 400, { ok: false, error: 'No items provided' });

      const settings = await getSettings(shopId);
      const defaultCostRatio = Math.min(0.95, Math.max(0.05, Number(settings.default_cost_ratio || 0.42)));

      const createdItems = [];
      await db.exec('BEGIN');
      try {
        const insertStmt = db.prepare(`
          INSERT INTO items (
            shop_id, sku, title, category, grade, size_label, color_hex, color_name, image_url,
            asking_price, original_asking_price, cost_price, cost_source, lot_id,
            qty_total, qty_available, qty_sold, status, rack_location, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'available', ?, ?, ?)
        `);

        for (const entry of rawList) {
          if(!validMoney(entry.asking_price ?? entry.price ?? 0) || !Number.isSafeInteger(Number(entry.qty ?? 1)) || Number(entry.qty ?? 1)<1) throw new Error('Check item price and quantity.');
          if (entry.lot_id && !await db.prepare('SELECT 1 FROM lots WHERE id=? AND shop_id=?').get(Number(entry.lot_id),shopId)) throw new Error('Choose an existing bale.');
          const askingPrice = Math.max(0, Number(entry.asking_price ?? entry.price ?? 0));
          if (!askingPrice && askingPrice !== 0) continue;

          const sku = (entry.sku && String(entry.sku).trim()) ? String(entry.sku).trim().toUpperCase() : await generateNextSku(shopId);
          const category = (entry.category && String(entry.category).trim()) || 'Mixed Container Surplus';
          await addCustomCategory(shopId, { name: category }, 'Auto');

          const grade = (entry.grade && String(entry.grade).trim()) || 'Grade A';
          const colorName = (entry.color_name && String(entry.color_name).trim()) || 'Assorted';
          const colorHex = (entry.color_hex && String(entry.color_hex).trim()) || '#475569';
          const lotId = entry.lot_id ? Number(entry.lot_id) : null;

          let costPrice = 0;
          let costSource = 'margin_auto';
          if (entry.cost_price !== undefined && entry.cost_price !== '' && entry.cost_price !== null && Number(entry.cost_price) >= 0) {
            costPrice = Number(entry.cost_price);
            costSource = 'manual';
          } else if (lotId) {
            const lotRow = plain(await db.prepare('SELECT avg_unit_cost FROM lots WHERE id = ? AND shop_id = ?').get(lotId, shopId));
            if (lotRow && Number(lotRow.avg_unit_cost) > 0) {
              costPrice = Math.round(Number(lotRow.avg_unit_cost) * 100) / 100;
              costSource = 'lot_auto';
            } else {
              costPrice = Math.round(askingPrice * defaultCostRatio);
            }
          } else {
            costPrice = Math.round(askingPrice * defaultCostRatio);
          }

          const imageUrl = await saveBase64Image(shopId, entry.image_data || entry.image_url || '', 'landa');
          const autoTitle = (entry.title && String(entry.title).trim())
            ? String(entry.title).trim()
            : `${colorName !== 'Assorted' ? colorName + ' ' : ''}${category} (${sku})`;

          const qty = Math.max(1, parseInt(entry.qty || 1, 10) || 1);
          const nowTs = formatLocalDateTime();

          const r = await insertStmt.run(
            shopId,
            sku,
            autoTitle,
            category,
            grade,
            entry.size_label || 'Free',
            colorHex,
            colorName,
            imageUrl,
            askingPrice,
            askingPrice,
            costPrice,
            costSource,
            lotId,
            qty,
            qty,
            entry.rack_location || '',
            entry.notes || '',
            nowTs
          );

          const inserted = plain(await db.prepare(`
            SELECT i.*, l.code AS lot_code, l.name AS lot_name
            FROM items i LEFT JOIN lots l ON l.id = i.lot_id
            WHERE i.id = ?
          `).get(Number(r.lastInsertRowid)));
          createdItems.push(inserted);
        }

        await logAudit(
          shopId,
          createdItems.length > 1 ? 'BULK_UPLOAD' : 'ITEM_UPLOAD',
          'INFO',
          actorName,
          createdItems.map((i) => i.sku).join(','),
          `Uploaded ${createdItems.length} item(s) via Snap & Price`,
          { count: createdItems.length }
        );
        await db.exec('COMMIT');
      } catch (err) {
        await db.exec('ROLLBACK');
        return sendJson(res, 400, { ok: false, error: err.message });
      }

      broadcastEvent(shopId, 'inventory_updated', { action: 'upload', items: createdItems });
      return sendJson(res, 201, { ok: true, items: createdItems });
    }

    // 3. Smart Auto-Markdown
    if (method === 'POST' && pathname === '/api/items/markdown') {
      if (!requireOwnerOrManager(auth, res)) return;
      const body = req.json;
      const pct = Math.min(80, Math.max(5, Number(body.discount_pct || 20)));
      const itemIds = Array.isArray(body.item_ids) ? body.item_ids.map(Number) : [];
      const minAgeDays = Number(body.min_age_days || 14);

      let targets = [];
      if (itemIds.length > 0) {
        const placeholders = itemIds.map(() => '?').join(',');
        targets = plainAll(await db.prepare(`SELECT * FROM items WHERE shop_id = ? AND status = 'available' AND id IN (${placeholders})`).all(shopId, ...itemIds));
      } else {
        const cutoffDate = shiftDays(formatLocalDate(), -minAgeDays);
        targets = plainAll(await db.prepare(`SELECT * FROM items WHERE shop_id = ? AND status = 'available' AND substr(created_at, 1, 10) <= ?`).all(shopId, cutoffDate));
      }

      if (targets.length === 0) {
        return sendJson(res, 200, { ok: true, updatedCount: 0, message: 'No matching items required markdown' });
      }

      await db.exec('BEGIN');
      try {
        const upd = db.prepare(`UPDATE items SET asking_price = ?, grade = CASE WHEN ? >= 25 THEN 'Clearance' ELSE grade END WHERE id = ? AND shop_id = ?`);
        for (const it of targets) {
          const newPrice = Math.max(10, Math.round((Number(it.asking_price) * (1 - pct / 100)) / 10) * 10);
          await upd.run(newPrice, pct, it.id, shopId);
        }
        await logAudit(shopId, 'PRICE_MARKDOWN', 'WARN', actorName, `${targets.length} items`, `Applied -${pct}% clearance markdown to ${targets.length} stock item(s)`, { pct });
        await db.exec('COMMIT');
      } catch (err) {
        await db.exec('ROLLBACK');
        return sendJson(res, 400, { ok: false, error: err.message });
      }

      broadcastEvent(shopId, 'inventory_updated', { action: 'markdown', count: targets.length });
      return sendJson(res, 200, { ok: true, updatedCount: targets.length });
    }

    // 4. Edit or Delete single item
    const itemMatch = pathname.match(/^\/api\/items\/(\d+)$/);
    if (itemMatch) {
      const itemId = Number(itemMatch[1]);
      const existing = plain(await db.prepare('SELECT * FROM items WHERE id = ? AND shop_id = ?').get(itemId, shopId));
      if (!existing) return sendJson(res, 404, { ok: false, error: 'Item not found' });

      if (method === 'PUT') {
        const body = req.json;
        const newPrice = body.asking_price !== undefined ? Number(body.asking_price) : existing.asking_price;
        const newCost = body.cost_price !== undefined ? Number(body.cost_price) : existing.cost_price;
        const newQtyAvail = body.qty_available !== undefined ? Math.max(0, parseInt(body.qty_available, 10)) : existing.qty_available;
        const newImg = body.image_data ? await saveBase64Image(shopId, body.image_data, 'landa') : existing.image_url;
        const newStatus = newQtyAvail > 0 ? 'available' : 'sold';
        const nextCat = body.category ?? existing.category;
        if (nextCat) await addCustomCategory(shopId, { name: nextCat }, actorName);

        await db.prepare(`
          UPDATE items
          SET title = ?, category = ?, grade = ?, size_label = ?, asking_price = ?, cost_price = ?,
              qty_available = ?, qty_total = MAX(qty_total, ? + qty_sold), status = ?, rack_location = ?, notes = ?, image_url = ?
          WHERE id = ? AND shop_id = ?
        `).run(
          body.title ?? existing.title,
          nextCat,
          body.grade ?? existing.grade,
          body.size_label ?? existing.size_label,
          newPrice,
          newCost,
          newQtyAvail,
          newQtyAvail,
          newStatus,
          body.rack_location ?? existing.rack_location,
          body.notes ?? existing.notes,
          newImg,
          itemId,
          shopId
        );

        if (newPrice !== existing.asking_price) {
          await logAudit(shopId, 'ITEM_PRICE_EDIT', 'WARN', actorName, existing.sku, `Price edited for ${existing.sku}: ${existing.asking_price} -> ${newPrice}`, { oldPrice: existing.asking_price, newPrice });
        }

        const updated = plain(await db.prepare('SELECT * FROM items WHERE id = ?').get(itemId));
        broadcastEvent(shopId, 'inventory_updated', { action: 'edit', item: updated });
        return sendJson(res, 200, { ok: true, item: updated });
      }

      if (method === 'DELETE') {
        if (!requireOwnerOrManager(auth, res)) return;
        await db.prepare(`UPDATE items SET status = 'archived', qty_available = 0 WHERE id = ? AND shop_id = ?`).run(itemId, shopId);
        await logAudit(shopId, 'ITEM_ARCHIVE', 'WARN', actorName, existing.sku, `Archived item ${existing.sku} (${existing.title})`, existing);
        broadcastEvent(shopId, 'inventory_updated', { action: 'delete', id: itemId });
        return sendJson(res, 200, { ok: true });
      }
    }

    // 5. Lots / Bales ("Gath") Management & Supplier Payable Settlement
    if (pathname === '/api/lots') {
      if (!requireOwnerOrManager(auth, res)) return;
      if (method === 'GET') {
        const today = formatLocalDate();
        const audit = await computeAuditReport(shopId, today, today);
        return sendJson(res, 200, { ok: true, lots: audit.lots_roi_audit });
      }
      if (method === 'POST') {
        const body = req.json;
        const code = (body.code && String(body.code).trim()) || await generateNextLotCode(shopId);
        const purchaseCost = Math.max(0, Number(body.purchase_cost || 0));
        const transportCost = Math.max(0, Number(body.transport_cost || 0));
        const totalCost = purchaseCost + transportCost;
        const amountPaid = body.amount_paid !== undefined && body.amount_paid !== ''
          ? Math.max(0, Math.min(totalCost, Number(body.amount_paid)))
          : totalCost;
        const balanceDue = Math.max(0, totalCost - amountPaid);
        const expectedPieces = Math.max(1, parseInt(body.expected_pieces || 1, 10));
        const avgUnitCost = Math.round((totalCost / expectedPieces) * 100) / 100;
        const purchasedAt = body.purchased_at || formatLocalDate();
        const lotCat = body.category || 'Mixed Container Surplus';
        await addCustomCategory(shopId, { name: lotCat }, actorName);

        const r = await db.prepare(`
          INSERT INTO lots (shop_id, code, name, supplier_name, category, purchase_cost, transport_cost, total_cost, amount_paid, balance_due, expected_pieces, avg_unit_cost, purchased_at, notes, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
        `).run(
          shopId,
          code,
          body.name || `${code} Mixed Bale`,
          body.supplier_name || '',
          lotCat,
          purchaseCost,
          transportCost,
          totalCost,
          amountPaid,
          balanceDue,
          expectedPieces,
          avgUnitCost,
          purchasedAt,
          body.notes || '',
          formatLocalDateTime()
        );

        const lot = plain(await db.prepare('SELECT * FROM lots WHERE id = ?').get(Number(r.lastInsertRowid)));
        await logAudit(shopId, 'LOT_ADD', 'INFO', actorName, lot.code, `Added Bale ${lot.code} (${lot.name}) • Cost: ${totalCost}, Paid: ${amountPaid}, Supplier Due: ${balanceDue}`, lot);
        broadcastEvent(shopId, 'lots_updated', { lot });
        return sendJson(res, 201, { ok: true, lot });
      }
    }

    const lotPayMatch = pathname.match(/^\/api\/lots\/(\d+)\/pay$/);
    if (method === 'POST' && lotPayMatch) {
      if (!requireOwnerOrManager(auth, res)) return;
      const body = req.json;
      const lotId = Number(lotPayMatch[1]);
      const lot = plain(await db.prepare('SELECT * FROM lots WHERE id = ? AND shop_id = ?').get(lotId, shopId));
      if (!lot) return sendJson(res, 404, { ok: false, error: 'Bale not found' });

      const payAmt=Number(body.amount);
      if (!validMoney(payAmt) || payAmt>round2(lot.balance_due)) return sendJson(res,400,{ok:false,error:'Payment exceeds the balance due.'});
      if (payAmt <= 0) return sendJson(res, 400, { ok: false, error: 'Payment amount must be > 0' });

      await db.prepare(`
        UPDATE lots SET amount_paid = amount_paid + ?, balance_due = MAX(0, balance_due - ?) WHERE id = ? AND shop_id = ?
      `).run(payAmt, payAmt, lotId, shopId);

      await logAudit(shopId, 'SUPPLIER_PAY', 'INFO', actorName, lot.code, `Paid ${payAmt} to wholesale supplier (${lot.supplier_name || lot.code})`, { lotId, payAmt });
      broadcastEvent(shopId, 'lots_updated', {});
      return sendJson(res, 200, { ok: true });
    }

    // 6. POS Checkout & Instant Thermal Slip Creation
    if (method === 'POST' && pathname === '/api/sales') {
      const body = req.json;
      const requestId = String(body.request_id || '');
      const fingerprint = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
      if (requestId) {
        if (requestId.length > 90) return sendJson(res,400,{ok:false,error:'Invalid checkout reference'});
        const prev = await db.prepare('SELECT * FROM checkout_requests WHERE shop_id=? AND request_id=?').get(shopId,requestId);
        if (prev) {
          if (prev.user_id !== auth.user.id || prev.fingerprint !== fingerprint) return sendJson(res,409,{ok:false,error:'Check recent receipts before retrying.'});
          return sendJson(res,200,{ok:true,replayed:true,sale:await getSaleWithItems(shopId,prev.sale_id)});
        }
      }
      const cartItems = Array.isArray(body.items) ? body.items : [];
      if (cartItems.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'Cart is empty' });
      }

      const settings = await getSettings(shopId);
      const defaultCostRatio = Math.min(0.95, Math.max(0.05, Number(settings.default_cost_ratio || 0.42)));
      const maxDiscWarnPct = Number(settings.max_discount_warn_pct || 20);
      const nowObj = new Date();
      const nowTs = formatLocalDateTime(nowObj);
      const receiptNo = await generateNextReceiptNo(shopId, nowObj);

      let createdSaleId = null;

      await db.exec('BEGIN');
      try {
        let totalUnits = 0;
        let askingSubtotal = 0;
        let lineSoldSubtotal = 0;
        let totalCost = 0;
        const preparedLines = [];

        for (const c of cartItems) {
          const qty = Number(c.qty ?? 1);
          if (!Number.isSafeInteger(qty) || qty < 1 || qty > 100000 || !validMoney(c.sold_price ?? c.asking_price ?? 0)
            || !validMoney(c.asking_price ?? 0)) throw new Error('Check the item quantity and price.');

          let itemRecord = null;

          if (c.item_id) {
            itemRecord = plain(await db.prepare('SELECT * FROM items WHERE id = ? AND shop_id = ?').get(Number(c.item_id), shopId));
            if (!itemRecord) throw new Error(`Item #${c.item_id} not found`);
            if (itemRecord.status !== 'available' || (c.asking_price != null && Number(c.asking_price) !== itemRecord.asking_price)) throw new Error('Stock or price changed. Remove the item and scan again.');
            if (Number(itemRecord.qty_available) < qty) {
              throw new Error(`Item ${itemRecord.sku} (${itemRecord.title}) only has ${itemRecord.qty_available} left in stock`);
            }
          } else {
            const quickSku = await generateNextSku(shopId);
            const quickAsk = Math.max(0, Number(c.asking_price ?? c.sold_price ?? 0));
            const quickCost = c.cost_price !== undefined && c.cost_price !== '' ? Number(c.cost_price) : Math.round(quickAsk * defaultCostRatio);
            const quickImg = await saveBase64Image(shopId, c.image_data || '', 'quick');
            const quickCat = c.category || 'Mixed Container Surplus';
            await addCustomCategory(shopId, { name: quickCat }, 'Auto');
            const quickTitle = (c.title && String(c.title).trim()) || `${quickCat} (${quickSku})`;

            const ins = await db.prepare(`
              INSERT INTO items (
                shop_id, sku, title, category, grade, size_label, color_hex, color_name, image_url,
                asking_price, original_asking_price, cost_price, cost_source, lot_id,
                qty_total, qty_available, qty_sold, status, rack_location, notes, created_at, sold_at
              ) VALUES (?, ?, ?, ?, 'Grade A', 'Free', '#0284c7', 'Quick', ?, ?, ?, ?, 'margin_auto', NULL, ?, ?, 0, 'available', 'Counter', 'Quick counter sale', ?, NULL)
            `).run(shopId, quickSku, quickTitle, quickCat, quickImg, quickAsk, quickAsk, quickCost, qty, qty, nowTs);
            itemRecord = plain(await db.prepare('SELECT * FROM items WHERE id = ?').get(Number(ins.lastInsertRowid)));
          }

          const unitAsk = Number(c.asking_price ?? itemRecord.asking_price ?? 0);
          const unitSold = Math.max(0, Number(c.sold_price ?? unitAsk));
          const unitDisc = Math.max(0, unitAsk - unitSold);
          const unitCost = Number(itemRecord.cost_price || 0);
          const lineTotal = unitSold * qty;
          const lineCost = unitCost * qty;

          totalUnits += qty;
          askingSubtotal += unitAsk * qty;
          lineSoldSubtotal += lineTotal;
          totalCost += lineCost;

          const rem = Number(itemRecord.qty_available) - qty;
          await db.prepare(`
            UPDATE items
            SET qty_available = ?, qty_sold = qty_sold + ?, status = ?, sold_at = CASE WHEN ? = 0 THEN ? ELSE sold_at END
            WHERE id = ? AND shop_id = ?
          `).run(rem, qty, rem <= 0 ? 'sold' : 'available', rem, nowTs, itemRecord.id, shopId);

          preparedLines.push({
            item_id: itemRecord.id,
            sku: itemRecord.sku,
            title: itemRecord.title,
            category: itemRecord.category,
            image_url: itemRecord.image_url,
            qty,
            asking_price: unitAsk,
            sold_price: unitSold,
            discount_amount: unitDisc,
            cost_price: unitCost,
            line_total: lineTotal,
            line_cost: lineCost,
            line_profit: lineTotal - lineCost
          });
        }

        lineSoldSubtotal = round2(lineSoldSubtotal);
        askingSubtotal = round2(askingSubtotal);
        totalCost = round2(totalCost);
        if (![body.bill_discount, body.cash_paid, body.digital_paid, body.cash_tendered].every(x => validMoney(x ?? 0)) ||
            Number(body.bill_discount || 0) > lineSoldSubtotal) throw new Error('Check the discount and payment amounts.');
        const itemDiscountTotal = round2(Math.max(0, askingSubtotal - lineSoldSubtotal));
        const billDiscount = Math.max(0, Math.min(lineSoldSubtotal, Number(body.bill_discount || 0)));
        const totalDiscount = round2(itemDiscountTotal + billDiscount);
        const taxPct = Math.max(0, Number(settings.tax_rate_pct || 0));
        const afterDisc = round2(Math.max(0, lineSoldSubtotal - billDiscount));
        const taxAmount = round2((afterDisc * taxPct) / 100);
        const grandTotal = round2(afterDisc + taxAmount);
        if (body.expected_total != null && grandTotal !== round2(body.expected_total)) throw new Error('Total changed. Review the new price before taking payment.');
        const grossProfit = round2(afterDisc - totalCost);

        if (billDiscount > 0 && lineSoldSubtotal > 0) {
          let remaining = billDiscount, base = lineSoldSubtotal;
          for (const ln of preparedLines) {
            const share = base > 0 ? round2(remaining * ln.line_total / base) : 0;
            remaining = round2(remaining - share);
            base = round2(base - ln.line_total);
            ln.line_total = round2(Math.max(0, ln.line_total - share));
            ln.line_profit = ln.line_total - ln.line_cost;
            ln.discount_amount += Math.round((share / ln.qty) * 100) / 100;
          }
        }

        const payMethod = String(body.payment_method || 'CASH').toUpperCase();
        let cashPaid = 0;
        let digitalPaid = 0;
        let digitalChannel = body.digital_channel || '';
        let udhaarAmount = 0;
        let cashTendered = Number(body.cash_tendered || 0);
        let changeReturned = 0;

        if (payMethod === 'CASH') {
          cashPaid = grandTotal;
          if (body.cash_tendered == null || body.cash_tendered === '') cashTendered = grandTotal;
          if (cashTendered < grandTotal) throw new Error('Cash received is below the amount due.');
          changeReturned = round2(cashTendered - grandTotal);
        } else if (['EASYPAISA', 'JAZZCASH', 'BANK'].includes(payMethod)) {
          digitalPaid = grandTotal;
          digitalChannel = payMethod;
          cashTendered = 0;
        } else if (payMethod === 'UDHAAR' || payMethod === 'SPLIT') {
          cashPaid = Number(body.cash_paid || 0);
          digitalPaid = Number(body.digital_paid || 0);
          udhaarAmount = round2(grandTotal - cashPaid - digitalPaid);
          if (udhaarAmount < 0) throw new Error('Payment exceeds the bill total.');
          if (payMethod === 'SPLIT' && udhaarAmount > 0) throw new Error('Split payments must cover the bill. Choose Udhaar to carry a balance.');
          if (udhaarAmount > 0 && !body.customer_id && (!String(body.customer_name || '').trim() || body.customer_name === 'Walk-in Customer')) throw new Error('Choose a customer for Udhaar.');
          if (digitalPaid && !['BANK','JAZZCASH','EASYPAISA'].includes(digitalChannel)) throw new Error('Choose the digital payment channel.');
          cashTendered = cashPaid;
        } else throw new Error('Choose a valid payment method.');

        let customerId = body.customer_id ? Number(body.customer_id) : null;
        let customerName = (body.customer_name && String(body.customer_name).trim()) || 'Walk-in Customer';
        let customerPhone = (body.customer_phone && String(body.customer_phone).trim()) || '';

        if (!customerId && (udhaarAmount > 0 || (customerName !== 'Walk-in Customer' && customerPhone))) {
          const existingCust = customerPhone
            ? plain(await db.prepare('SELECT * FROM customers WHERE shop_id = ? AND phone = ?').get(shopId, customerPhone))
            : null;
          if (existingCust) {
            customerId = existingCust.id;
            customerName = existingCust.name;
          } else {
            const cIns = await db.prepare(`
              INSERT INTO customers (shop_id, name, phone, notes, total_spent, credit_balance, visits_count, created_at, updated_at)
              VALUES (?, ?, ?, 'Auto-added from POS counter', 0, 0, 0, ?, ?)
            `).run(shopId, customerName === 'Walk-in Customer' ? 'Khata Customer' : customerName, customerPhone, nowTs, nowTs);
            customerId = Number(cIns.lastInsertRowid);
            if (customerName === 'Walk-in Customer') customerName = 'Khata Customer';
          }
        }

        if (customerId) {
          const cRow = plain(await db.prepare('SELECT * FROM customers WHERE id = ? AND shop_id = ?').get(customerId, shopId));
          if (!cRow) throw new Error('Customer unavailable. Choose a customer again.');
          if (cRow) {
            customerName = cRow.name;
            customerPhone = customerPhone || cRow.phone;
            await db.prepare(`
              UPDATE customers
              SET total_spent = total_spent + ?, credit_balance = credit_balance + ?, visits_count = visits_count + 1, updated_at = ?
              WHERE id = ? AND shop_id = ?
            `).run(grandTotal, udhaarAmount, nowTs, customerId, shopId);
          }
        }

        const cashierName = actorName;

        const saleRes = await db.prepare(`
          INSERT INTO sales (
            shop_id, receipt_no, customer_id, customer_name, customer_phone, cashier_name, user_id,
            items_count, asking_subtotal, item_discount_total, bill_discount, total_discount,
            tax_amount, grand_total, total_cost, gross_profit,
            payment_method, cash_paid, digital_paid, digital_channel, digital_ref, udhaar_amount,
            cash_tendered, change_returned, status, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?)
        `).run(
          shopId,
          receiptNo,
          customerId,
          customerName,
          customerPhone,
          cashierName,
          auth.user.id,
          totalUnits,
          askingSubtotal,
          itemDiscountTotal,
          billDiscount,
          totalDiscount,
          taxAmount,
          grandTotal,
          totalCost,
          grossProfit,
          payMethod,
          cashPaid,
          digitalPaid,
          digitalChannel,
          body.digital_ref || '',
          udhaarAmount,
          cashTendered,
          changeReturned,
          body.notes || '',
          nowTs
        );

        createdSaleId = Number(saleRes.lastInsertRowid);

        if (requestId) await db.prepare('INSERT INTO checkout_requests VALUES (?,?,?,?,?)').run(shopId,requestId,createdSaleId,auth.user.id,fingerprint);
        const insLine = db.prepare(`
          INSERT INTO sale_items (
            sale_id, item_id, sku, title, category, image_url, qty, qty_returned,
            asking_price, sold_price, discount_amount, cost_price, line_total, line_cost, line_profit
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const ln of preparedLines) {
          await insLine.run(
            createdSaleId,
            ln.item_id,
            ln.sku,
            ln.title,
            ln.category,
            ln.image_url,
            ln.qty,
            ln.asking_price,
            ln.sold_price,
            ln.discount_amount,
            ln.cost_price,
            ln.line_total,
            ln.line_cost,
            ln.line_profit
          );
        }

        if (udhaarAmount > 0 && customerId) {
          await db.prepare(`
            INSERT INTO khata_transactions (shop_id, customer_id, sale_id, type, amount, payment_method, notes, created_at)
            VALUES (?, ?, ?, 'CREDIT_SALE', ?, 'UDHAAR', ?, ?)
          `).run(shopId, customerId, createdSaleId, udhaarAmount, `Udhaar on Receipt ${receiptNo}`, nowTs);
        }

        const discPct = askingSubtotal > 0 ? Math.round((totalDiscount / askingSubtotal) * 1000) / 10 : 0;
        const severity = discPct > maxDiscWarnPct || grossProfit < 0 ? 'WARN' : 'INFO';
        await logAudit(
          shopId,
          discPct > maxDiscWarnPct ? 'HIGH_DISCOUNT' : 'SALE_NEW',
          severity,
          cashierName,
          receiptNo,
          `Sale ${receiptNo}: ${settings.currency} ${grandTotal} (${totalUnits} pcs, Discount: ${totalDiscount} [${discPct}%], Profit: ${grossProfit})`,
          { receiptNo, grandTotal, totalDiscount, discPct, grossProfit, payMethod }
        );

        await db.exec('COMMIT');
      } catch (err) {
        await db.exec('ROLLBACK');
        return sendJson(res, 400, { ok: false, error: err.message });
      }

      const fullSale = await getSaleWithItems(shopId, createdSaleId);
      broadcastEvent(shopId, 'sale_completed', { sale: fullSale });
      return sendJson(res, 201, { ok: true, sale: fullSale, settings: await getSettings(shopId) });
    }

    // 7. Sales List & Single Receipt Lookup
    if (method === 'GET' && pathname === '/api/sales') {
      const q = (parsedUrl.searchParams.get('q') || '').trim();
      const limit = Math.min(200, Math.max(10, parseInt(parsedUrl.searchParams.get('limit') || '60', 10)));
      let rows;
      if (q) {
        rows = plainAll(await db.prepare(`
          SELECT * FROM sales
          WHERE shop_id = ? AND (receipt_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ?)
          ORDER BY id DESC LIMIT ?
        `).all(shopId, `%${q}%`, `%${q}%`, `%${q}%`, limit));
      } else {
        rows = plainAll(await db.prepare('SELECT * FROM sales WHERE shop_id = ? ORDER BY id DESC LIMIT ?').all(shopId, limit));
      }
      return sendJson(res, 200, { ok: true, sales: rows });
    }

    const saleDetailMatch = pathname.match(/^\/api\/sales\/([^/]+)$/);
    if (method === 'GET' && saleDetailMatch) {
      const sale = await getSaleWithItems(shopId, saleDetailMatch[1]);
      if (!sale) return sendJson(res, 404, { ok: false, error: 'Receipt not found' });
      return sendJson(res, 200, { ok: true, sale, settings: await getSettings(shopId) });
    }

    // Read the request before loading mutable rows. The rest of the transaction is synchronous.
    const returnRoute = pathname.match(/^\/api\/sales\/(\d+)\/(return-item|refund)$/);
    if (method === 'POST' && returnRoute) {
      const body = req.json;
      const full = returnRoute[2] === 'refund';
      const saleId = Number(returnRoute[1]);
      const sale = await getSaleWithItems(shopId, saleId);
      if (!sale) return sendJson(res,404,{ok:false,error:'Receipt not found.'});
      if (sale.status === 'REFUNDED') return sendJson(res,409,{ok:false,error:'Already refunded.'});
      if (body.expected_count != null && Number(body.expected_count)!==sale.items_count)
        return sendJson(res,409,{ok:false,error:'Receipt changed. Reopen it to check the remaining items.'});
      let refund;
      await db.exec('BEGIN');
      try {
        let net = 0, cost = 0, ask = 0, count = 0, lineDiscount = 0;
        for (const line of sale.items) {
          const left = line.qty - line.qty_returned;
          if (!left || (!full && line.id !== Number(body.sale_item_id))) continue;
          const n = full ? left : Number(body.return_qty ?? 1);
          if (!Number.isSafeInteger(n) || n <= 0 || n > left) throw new Error('Invalid return quantity.');
          const value = round2(line.line_total * n / left);
          const unitCost = round2(line.line_cost * n / left);
          count += n;
          net += value;
          cost += unitCost;
          ask += line.asking_price * n;
          lineDiscount += Math.max(0,line.asking_price-line.sold_price) * n;
          await db.prepare(`UPDATE sale_items SET qty_returned=qty_returned+?, line_total=?, line_cost=?, line_profit=? WHERE id=?`)
            .run(n,round2(line.line_total-value),round2(line.line_cost-unitCost),round2(line.line_total-value-line.line_cost+unitCost),line.id);
          if (line.item_id && (!full || body.restock !== false)) {
            await db.prepare(`UPDATE items SET qty_available=qty_available+?, qty_sold=MAX(0,qty_sold-?), status='available',sold_at=NULL WHERE id=? AND shop_id=?`)
              .run(n,n,line.item_id,shopId);
          }
        }
        if (!count) throw new Error('No units left to return.');
        const done = count === sale.items_count;
        const tax = done ? sale.tax_amount : Math.min(sale.tax_amount,round2(sale.tax_amount * net / Math.max(0.01,sale.grand_total-sale.tax_amount)));
        const amount = done ? sale.grand_total : round2(net+tax);
        const cust = sale.customer_id && await db.prepare('SELECT * FROM customers WHERE id=? AND shop_id=?').get(sale.customer_id,shopId);
        const creditPart = Math.min(amount,sale.udhaar_amount);
        const credit = round2(Math.min(creditPart,cust?.credit_balance || 0));
        const cashPart = round2(Math.min(amount-creditPart,sale.cash_paid));
        const digital = round2(amount-creditPart-cashPart);
        const cash = round2(cashPart+creditPart-credit);
        if (digital > round2(sale.digital_paid)) throw new Error('Receipt needs manual reconciliation.');
        if (cust) {
          await db.prepare(`UPDATE customers SET credit_balance=MAX(0,round(credit_balance-?,2)),total_spent=MAX(0,round(total_spent-?,2)),updated_at=? WHERE id=? AND shop_id=?`)
            .run(credit,amount,formatLocalDateTime(),cust.id,shopId);
          if (credit > 0) await db.prepare(`INSERT INTO khata_transactions(shop_id,customer_id,sale_id,type,amount,payment_method,notes,created_at)
              VALUES(?,?,?,'CREDIT_RETURN',?,'UDHAAR',?,?)`).run(shopId,cust.id,saleId,credit,'Return '+sale.receipt_no,formatLocalDateTime());
        }
        const remaining = round2(sale.grand_total-amount);
        const newTax = round2(sale.tax_amount-tax);
        const newCost = done ? 0 : round2(sale.total_cost-cost);
        const discounts = done ? 0 : Math.max(0,round2(sale.total_discount-ask+net));
        const itemsOff = Math.min(discounts,Math.max(0,round2(sale.item_discount_total-lineDiscount)));
        await db.prepare(`UPDATE sales SET items_count=?,asking_subtotal=?,total_discount=?,item_discount_total=?,bill_discount=?,
          grand_total=?,tax_amount=?,total_cost=?,gross_profit=?,cash_paid=?,digital_paid=?,udhaar_amount=?,cash_tendered=?,change_returned=0,status=?
          WHERE id=? AND shop_id=?`).run(sale.items_count-count,done?0:round2(sale.asking_subtotal-ask),discounts,itemsOff,round2(discounts-itemsOff),
          remaining,newTax,newCost,round2(remaining-newTax-newCost),round2(sale.cash_paid-cashPart),round2(sale.digital_paid-digital),
          round2(sale.udhaar_amount-creditPart),round2(sale.cash_paid-cashPart),done?'REFUNDED':'PARTIAL_RETURN',saleId,shopId);
        const note = count+' returned on '+sale.receipt_no+' • Cash '+cash+' • Digital '+digital+' • Credit reduced '+credit;
        refund = { amount,cash,digital,credit,note };
        await db.prepare('INSERT INTO sale_returns(shop_id,sale_id,created_at,amount,cash,digital,credit,cash_from_sale,note) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(shopId,saleId,formatLocalDateTime(),amount,cash,digital,credit,cashPart,note);
        await logAudit(shopId,full?'SALE_RETURN':'ITEM_RETURN','WARN',actorName,sale.receipt_no,note,refund);
        await db.exec('COMMIT');
      } catch (err) {
        await db.exec('ROLLBACK');
        return sendJson(res,400,{ok:false,error:err.message});
      }
      broadcastEvent(shopId,'sale_refunded');
      return sendJson(res,200,{ok:true,sale:await getSaleWithItems(shopId,saleId),refund});
    }

    if (pathname === '/api/expenses') {
      if (method === 'GET') {
        const rows = plainAll(await db.prepare('SELECT * FROM expenses WHERE shop_id = ? ORDER BY expense_date DESC, id DESC LIMIT 100').all(shopId));
        return sendJson(res, 200, { ok: true, expenses: rows });
      }
      if (method === 'POST') {
        const body = req.json;
        if (!validMoney(body.amount)) return sendJson(res,400,{ok:false,error:'Enter a valid amount.'});
        const amount = Number(body.amount);
        if (amount <= 0) return sendJson(res, 400, { ok: false, error: 'Expense amount must be > 0' });
        const expDate = body.expense_date || formatLocalDate();

        const r = await db.prepare(`
          INSERT INTO expenses (shop_id, category, title, amount, payment_source, expense_date, notes, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          shopId,
          body.category || 'Shop Misc',
          body.title || body.category || 'Shop Expense',
          amount,
          (body.payment_source || 'CASH').toUpperCase(),
          expDate,
          body.notes || '',
          formatLocalDateTime()
        );

        const exp = plain(await db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(r.lastInsertRowid)));
        await logAudit(shopId, 'EXPENSE_ADD', 'INFO', actorName, `EXP-${exp.id}`, `Expense recorded: ${exp.title} (${exp.amount} via ${exp.payment_source})`, exp);
        broadcastEvent(shopId, 'expenses_updated', { expense: exp });
        return sendJson(res, 201, { ok: true, expense: exp });
      }
    }

    const expDelMatch = pathname.match(/^\/api\/expenses\/(\d+)$/);
    if (method === 'DELETE' && expDelMatch) {
      if (!requireOwnerOrManager(auth, res)) return;
      const id = Number(expDelMatch[1]);
      const existing = plain(await db.prepare('SELECT * FROM expenses WHERE id = ? AND shop_id = ?').get(id, shopId));
      if (existing) {
        await db.prepare('DELETE FROM expenses WHERE id = ? AND shop_id = ?').run(id, shopId);
        broadcastEvent(shopId, 'expenses_updated');
        await logAudit(shopId, 'EXPENSE_DELETE', 'WARN', actorName, `EXP-${id}`, `Deleted expense: ${existing.title} (${existing.amount})`, existing);
      }
      return sendJson(res, 200, { ok: true });
    }

    // 10. Customers & Udhaar / Khata Ledger
    if (pathname === '/api/customers' && method === 'POST') {
      const body = req.json;
      if (!body.name || !String(body.name).trim()) {
        return sendJson(res, 400, { ok: false, error: 'Customer name is required' });
      }
      const nowTs = formatLocalDateTime();
      if (!validMoney(body.opening_credit||0)) return sendJson(res,400,{ok:false,error:'Check the starting balance.'});
      const openingCredit = Number(body.opening_credit||0);
      const r = await db.prepare(`
        INSERT INTO customers (shop_id, name, phone, notes, total_spent, credit_balance, visits_count, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?)
      `).run(shopId, String(body.name).trim(), body.phone || '', body.notes || '', openingCredit, nowTs, nowTs);
      const cid = Number(r.lastInsertRowid);
      if (openingCredit > 0) {
        await db.prepare(`
          INSERT INTO khata_transactions (shop_id, customer_id, sale_id, type, amount, payment_method, notes, created_at)
          VALUES (?, ?, NULL, 'CREDIT_SALE', ?, 'UDHAAR', 'Opening Udhaar balance', ?)
        `).run(shopId, cid, openingCredit, nowTs);
      }
      const customer = plain(await db.prepare('SELECT * FROM customers WHERE id = ?').get(cid));
      broadcastEvent(shopId, 'customers_updated');
      return sendJson(res, 201, { ok: true, customer });
    }

    const custPayMatch = pathname.match(/^\/api\/customers\/(\d+)\/payment$/);
    if (method === 'POST' && custPayMatch) {
      const cid = Number(custPayMatch[1]);
      const body = req.json;
      const cust = plain(await db.prepare('SELECT * FROM customers WHERE id = ? AND shop_id = ?').get(cid, shopId));
      if (!cust) return sendJson(res, 404, { ok: false, error: 'Customer not found' });

      const amount = Number(body.amount);
      if (!validMoney(amount) || amount > round2(cust.credit_balance)) return sendJson(res,400,{ok:false,error:'Payment must be within the outstanding balance.'});
      if (amount <= 0) return sendJson(res, 400, { ok: false, error: 'Amount must be > 0' });
      const payMethod = (body.payment_method || 'CASH').toUpperCase();
      const nowTs = formatLocalDateTime();

      await db.exec('BEGIN');
      try {
        await db.prepare(`
          UPDATE customers SET credit_balance = MAX(0, credit_balance - ?), updated_at = ? WHERE id = ? AND shop_id = ?
        `).run(amount, nowTs, cid, shopId);
        await db.prepare(`
          INSERT INTO khata_transactions (shop_id, customer_id, sale_id, type, amount, payment_method, notes, created_at)
          VALUES (?, ?, NULL, 'PAYMENT_RECEIVED', ?, ?, ?, ?)
        `).run(shopId, cid, amount, payMethod, body.notes || 'Khata recovery received', nowTs);
        await logAudit(shopId, 'KHATA_PAYMENT', 'INFO', actorName, cust.name, `Udhaar recovery from ${cust.name}: ${amount} (${payMethod})`, { cid, amount, payMethod });
        await db.exec('COMMIT');
      } catch (err) {
        await db.exec('ROLLBACK');
        return sendJson(res, 400, { ok: false, error: err.message });
      }

      const updated = plain(await db.prepare('SELECT * FROM customers WHERE id = ?').get(cid));
      broadcastEvent(shopId, 'customers_updated');
      return sendJson(res, 200, { ok: true, customer: updated });
    }

    const custLedgerMatch = pathname.match(/^\/api\/customers\/(\d+)\/ledger$/);
    if (method === 'GET' && custLedgerMatch) {
      const cid = Number(custLedgerMatch[1]);
      const customer = plain(await db.prepare('SELECT * FROM customers WHERE id = ? AND shop_id = ?').get(cid, shopId));
      if (!customer) return sendJson(res, 404, { ok: false, error: 'Customer not found' });
      const ledger = plainAll(await db.prepare('SELECT * FROM khata_transactions WHERE shop_id = ? AND customer_id = ? ORDER BY id DESC LIMIT 100').all(shopId, cid));
      return sendJson(res, 200, { ok: true, customer, ledger });
    }

    // 11. Automated Multi-Horizon Audit Engine
    if (method === 'GET' && pathname === '/api/audit') {
      if (!requireOwnerOrManager(auth, res)) return;
      const period = parsedUrl.searchParams.get('period') || 'daily';
      const customStart = parsedUrl.searchParams.get('start') || '';
      const customEnd = parsedUrl.searchParams.get('end') || '';
      if (period==='custom' && (!Number.isFinite(Date.parse(customStart)) || !Number.isFinite(Date.parse(customEnd)) || customStart>customEnd))
        return sendJson(res,400,{ok:false,error:'Choose a valid date range.'});
      const { startDate, endDate, prevStartDate, prevEndDate } = resolvePeriodDates(period, customStart, customEnd);

      const currentReport = await computeAuditReport(shopId, startDate, endDate);
      const previousReport = await computeAuditReport(shopId, prevStartDate, prevEndDate);
      const auditLogs = plainAll(await db.prepare('SELECT * FROM audit_logs WHERE shop_id = ? ORDER BY id DESC LIMIT 80').all(shopId));
      const closures = plainAll(await db.prepare('SELECT * FROM day_closures WHERE shop_id = ? ORDER BY id DESC LIMIT 20').all(shopId));

      return sendJson(res, 200, {
        ok: true,
        period,
        report: currentReport,
        previous_pnl: previousReport.pnl,
        audit_logs: auditLogs,
        day_closures: closures
      });
    }

    // 12. Nightly Z-Report Cash Drawer Close
    if (method === 'POST' && pathname === '/api/day-close') {
      if (!requireOwnerOrManager(auth, res)) return;
      const body = req.json;
      const today = body.closure_date || formatLocalDate();
      const report = await computeAuditReport(shopId, today, today);
      const d = report.payments_and_drawer;
      const expectedCash = Number(d.expected_cash_in_drawer || 0);
      const countedCash = Number(body.counted_cash ?? expectedCash);
      if (!validMoney(countedCash)) return sendJson(res,400,{ok:false,error:'Enter the counted drawer cash.'});
      const variance = Math.round((countedCash - expectedCash) * 100) / 100;

      const r = await db.prepare(`
        INSERT INTO day_closures (
          shop_id, closure_date, opening_cash, cash_sales, khata_cash_in, cash_expenses, cash_refunds,
          expected_cash, counted_cash, variance, digital_total, net_revenue, net_profit, closed_by, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        shopId,
        today,
        d.opening_cash_float,
        d.cash_sales_collected,
        d.khata_cash_recovered,
        d.cash_expenses_paid,
        d.cash_refunds,
        expectedCash,
        countedCash,
        variance,
        d.digital_sales_collected + d.khata_digital_recovered,
        report.pnl.net_sales_revenue,
        report.pnl.pure_net_profit,
        actorName,
        body.notes || '',
        formatLocalDateTime()
      );

      const closure = plain(await db.prepare('SELECT * FROM day_closures WHERE id = ?').get(Number(r.lastInsertRowid)));
      await logAudit(
        shopId,
        'Z_CLOSE',
        variance < 0 ? 'ALERT' : 'INFO',
        actorName,
        `Z-${today}`,
        `Day Close Z-Report (${today}): Expected Cash ${expectedCash}, Counted ${countedCash}, Variance ${variance}`,
        closure
      );
      broadcastEvent(shopId, 'day_closed');
      return sendJson(res, 201, { ok: true, closure, report, settings: await getSettings(shopId) });
    }

    // 13. Settings Update
    if (method === 'PUT' && pathname === '/api/settings') {
      if (!requireOwnerOrManager(auth, res)) return;
      const body = req.json;
      if (body.shop_name!=null) {
        body.shop_name=String(body.shop_name).trim();
        if (!body.shop_name) return sendJson(res,400,{ok:false,error:'Enter a shop or company name.'});
      }
      if (body.tax_rate_pct != null && (!validMoney(body.tax_rate_pct) || Number(body.tax_rate_pct)>100)) return sendJson(res,400,{ok:false,error:'Check the tax rate.'});
      if(body.low_stock_threshold!=null && (!Number.isInteger(Number(body.low_stock_threshold))||Number(body.low_stock_threshold)<1||Number(body.low_stock_threshold)>999))return sendJson(res,400,{ok:false,error:'Choose a stock threshold from 1 to 999.'});
      delete body.archive_verified_at; delete body.receipt_floor;
      const updated = await updateSettings(shopId, body, actorName);
      broadcastEvent(shopId, 'settings_updated', { settings: updated });
      return sendJson(res, 200, { ok: true, settings: updated });
    }

    // 14. Full Scoped Shop JSON Backup Download
    if (method === 'GET' && pathname === '/api/backup') {
      if (!requireOwnerOrManager(auth, res)) return;
      let backup;
      if (parsedUrl.searchParams.get('copy') === 'daily') {
        if (auth.user.role !== 'OWNER') return sendJson(res,403,{ok:false,error:'Owner only'});
        const saved = await db.prepare('SELECT payload FROM shop_snapshots WHERE shop_id=?').get(shopId);
        if (!saved) return sendJson(res,404,{ok:false,error:'No daily copy available yet.'});
        backup = JSON.parse(await promisify(gunzip)(saved.payload));
      } else {
        const size=await db.prepare('SELECT SUM(length(data_b64)) AS bytes FROM media_files WHERE shop_id=?').get(shopId);
        if(size.bytes>60*1024*1024)return sendJson(res,413,{ok:false,error:'JSON limit reached. Ask the owner to download a full .pos backup.'});
        backup=await buildShopBackupObject(shopId);
        if(Buffer.byteLength(JSON.stringify(backup))>60*1024*1024)return sendJson(res,413,{ok:false,error:'JSON limit reached. Use Download full backup.'});
      }
      const safeSlug = String(auth.shop.shop_name).replace(/[^a-zA-Z0-9_-]+/g,'_').slice(0,72).replace(/^_+|_+$/g,'').toLowerCase() || 'shop-'+shopId;
      const displaySlug = Array.from(auth.shop.shop_name.normalize('NFC').replace(/[^\p{L}\p{N}\p{M}_-]+/gu,'-').replace(/^-+|-+$/g,'')).slice(0,60).join('') || safeSlug;
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control':'no-store',
        'Content-Disposition': `attachment; filename="${safeSlug}_backup_${formatLocalDate()}.json"; filename*=UTF-8''${encodeURIComponent(displaySlug)}_backup_${formatLocalDate()}.json`
      });
      res.end(JSON.stringify(backup));
      return;
    }

    // 14B. Full JSON Cloud/VPS Restore for Current Shop
    if (method === 'POST' && pathname === '/api/restore') {
      if (auth.user.role !== 'OWNER') return sendJson(res, 403, { ok: false, error: 'Only Shop Owner can restore database backups' });
      const snap = req.json;
      if (!snap?.settings || typeof snap.settings !== 'object' || !/(?:^|\s)POS(?:\s|$)/i.test(String(snap.app||'')) ||
          !['categories','items','lots','sales','sale_items','expenses','customers','khata_transactions','day_closures','media_files','audit_logs'].every(k=>Array.isArray(snap[k]))) {
        return sendJson(res, 400, { ok: false, error: 'Invalid shop backup file' });
      }

      // An existing shop keeps its registration identity, including after a rename.
      // A replacement server can recover an old export under the same business name.
      const currentKey = auth.shop.workspace_key;
      if (snap.workspace_key!==currentKey) {
        const other = snap.workspace_key && await db.prepare('SELECT 1 FROM shop_identity WHERE workspace_key=?').get(String(snap.workspace_key));
        const comparable = name => String(name||'').normalize('NFC').trim().toLowerCase();
        if(other || comparable(snap.settings.shop_name)!==comparable(auth.shop.shop_name)) {
          return sendJson(res,400,{ok:false,error:'This backup belongs to a different shop. Open the matching shop before restoring.'});
        }
      }
      if (!await archive.empty(shopId)) return sendJson(res,409,{ok:false,error:'Restore needs an empty shop. Download and verify a full .pos backup before clearing existing records.'});
      await db.exec('BEGIN');
      try {
        const importedMedia = new Map();
        for (const mf of snap.media_files) {
          const ext = path.extname(mf.filename).toLowerCase();
          if (!['.jpg','.png','.webp','.gif','.svg'].includes(ext)) throw new Error('Unsupported media');
          const fn = 'import_s' + shopId + '_' + crypto.randomUUID() + ext;
          importedMedia.set('/uploads/' + mf.filename, '/uploads/' + fn);
          mf.filename = fn;
        }
        for (const row of [...snap.items,...snap.sale_items]) row.image_url = importedMedia.get(row.image_url) || row.image_url;
        await db.prepare('DELETE FROM media_files WHERE shop_id=?').run(shopId);
        await db.prepare('DELETE FROM checkout_requests WHERE shop_id=?').run(shopId);
        await db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE shop_id=?)').run(shopId);
        await db.prepare('DELETE FROM khata_transactions WHERE shop_id = ?').run(shopId);
        await db.prepare('DELETE FROM sales WHERE shop_id = ?').run(shopId);
        await db.prepare('DELETE FROM items WHERE shop_id = ?').run(shopId);
        await db.prepare('DELETE FROM lots WHERE shop_id = ?').run(shopId);
        await db.prepare('DELETE FROM expenses WHERE shop_id = ?').run(shopId);
        await db.prepare('DELETE FROM customers WHERE shop_id = ?').run(shopId);
        await db.prepare('DELETE FROM day_closures WHERE shop_id = ?').run(shopId);

        if (snap.settings && typeof snap.settings === 'object') {
          const keep = new Set(['receipt_floor','archive_verified_at','owner_pin','shop_name','shop_tagline','shop_address','shop_phone','cashier_name','currency','receipt_header_note','receipt_footer_note']);
          const mergedSettings = Object.fromEntries(Object.entries(snap.settings).filter(([k])=>!keep.has(k)));
          const sStmt = db.prepare('INSERT INTO shop_settings (shop_id, key, value) VALUES (?, ?, ?) ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value');
          for (const [k, v] of Object.entries(mergedSettings)) await sStmt.run(shopId, k, String(v));
        }

        if (Array.isArray(snap.categories)) {
          const cStmt = db.prepare(`INSERT INTO categories (shop_id, name, group_name, icon_key, accent_color, is_custom, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(shop_id,name) DO NOTHING`);
          for (const c of snap.categories) {
            await cStmt.run(shopId, c.name, c.group_name || 'General', c.icon_key || 'tag', c.accent_color || '#38bdf8', c.is_custom || 0, c.sort_order || 100, c.created_at || formatLocalDateTime());
          }
        }

        const lotIdMap = {};
        if (Array.isArray(snap.lots)) {
          const lStmt = db.prepare(`INSERT INTO lots (shop_id, code, name, supplier_name, category, purchase_cost, transport_cost, total_cost, amount_paid, balance_due, expected_pieces, avg_unit_cost, purchased_at, notes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const l of snap.lots) {
            const totalC = Number(l.total_cost || 0);
            const paidC = l.amount_paid !== undefined ? Number(l.amount_paid) : totalC;
            const dueC = l.balance_due !== undefined ? Number(l.balance_due) : Math.max(0, totalC - paidC);
            const r = await lStmt.run(shopId, l.code, l.name, l.supplier_name || '', l.category || 'Mixed', l.purchase_cost || 0, l.transport_cost || 0, totalC, paidC, dueC, l.expected_pieces || 1, l.avg_unit_cost || 0, l.purchased_at || formatLocalDate(), l.notes || '', l.status || 'active', l.created_at || formatLocalDateTime());
            lotIdMap[l.id] = Number(r.lastInsertRowid);
          }
        }

        const itemIdMap = {};
        if (Array.isArray(snap.items)) {
          const iStmt = db.prepare(`INSERT INTO items (shop_id, sku, title, category, grade, size_label, color_hex, color_name, image_url, asking_price, original_asking_price, cost_price, cost_source, lot_id, qty_total, qty_available, qty_sold, status, rack_location, notes, created_at, sold_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const i of snap.items) {
            const mappedLot = i.lot_id ? (lotIdMap[i.lot_id] || null) : null;
            const r = await iStmt.run(shopId, i.sku, i.title, i.category, i.grade || 'Grade A', i.size_label || 'Free', i.color_hex || '#475569', i.color_name || 'Mix', i.image_url || '', i.asking_price || 0, i.original_asking_price || i.asking_price || 0, i.cost_price || 0, i.cost_source || 'manual', mappedLot, i.qty_total || 1, i.qty_available ?? 1, i.qty_sold || 0, i.status || 'available', i.rack_location || '', i.notes || '', i.created_at || formatLocalDateTime(), i.sold_at || null);
            itemIdMap[i.id] = Number(r.lastInsertRowid);
          }
        }

        const custIdMap = {};
        if (Array.isArray(snap.customers)) {
          const cuStmt = db.prepare(`INSERT INTO customers (shop_id, name, phone, notes, total_spent, credit_balance, visits_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const c of snap.customers) {
            const r = await cuStmt.run(shopId, c.name, c.phone || '', c.notes || '', c.total_spent || 0, c.credit_balance || 0, c.visits_count || 0, c.created_at || formatLocalDateTime(), c.updated_at || formatLocalDateTime());
            custIdMap[c.id] = Number(r.lastInsertRowid);
          }
        }

        const saleIdMap = {};
        if (Array.isArray(snap.sales)) {
          const saStmt = db.prepare(`INSERT INTO sales (shop_id, receipt_no, customer_id, customer_name, customer_phone, cashier_name, items_count, asking_subtotal, item_discount_total, bill_discount, total_discount, tax_amount, grand_total, total_cost, gross_profit, payment_method, cash_paid, digital_paid, digital_channel, digital_ref, udhaar_amount, cash_tendered, change_returned, status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const s of snap.sales) {
            const mappedCust = s.customer_id ? (custIdMap[s.customer_id] || null) : null;
            const r = await saStmt.run(shopId, s.receipt_no, mappedCust, s.customer_name || 'Walk-in', s.customer_phone || '', s.cashier_name || actorName, s.items_count ?? 1, s.asking_subtotal || 0, s.item_discount_total || 0, s.bill_discount || 0, s.total_discount || 0, s.tax_amount || 0, s.grand_total || 0, s.total_cost || 0, s.gross_profit || 0, s.payment_method || 'CASH', s.cash_paid || 0, s.digital_paid || 0, s.digital_channel || '', s.digital_ref || '', s.udhaar_amount || 0, s.cash_tendered || 0, s.change_returned || 0, s.status || 'COMPLETED', s.notes || '', s.created_at || formatLocalDateTime());
            saleIdMap[s.id] = Number(r.lastInsertRowid);
          }
        }

        if (Array.isArray(snap.sale_items)) {
          const siStmt = db.prepare(`INSERT INTO sale_items (sale_id, item_id, sku, title, category, image_url, qty, qty_returned, asking_price, sold_price, discount_amount, cost_price, line_total, line_cost, line_profit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const si of snap.sale_items) {
            const mappedSale = saleIdMap[si.sale_id];
            if (!mappedSale) throw new Error('Receipt missing from backup');
            const mappedItem = si.item_id ? (itemIdMap[si.item_id] || null) : null;
            await siStmt.run(mappedSale, mappedItem, si.sku, si.title, si.category || 'Mixed', si.image_url || '', si.qty || 1, si.qty_returned || 0, si.asking_price || 0, si.sold_price || 0, si.discount_amount || 0, si.cost_price || 0, si.line_total || 0, si.line_cost || 0, si.line_profit || 0);
          }
        }

        if (Array.isArray(snap.expenses)) {
          const exStmt = db.prepare(`INSERT INTO expenses (shop_id, category, title, amount, payment_source, expense_date, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const ex of snap.expenses) {
            await exStmt.run(shopId, ex.category, ex.title, ex.amount || 0, ex.payment_source || 'CASH', ex.expense_date || formatLocalDate(), ex.notes || '', ex.created_at || formatLocalDateTime());
          }
        }

        if (Array.isArray(snap.khata_transactions)) {
          const ktStmt = db.prepare(`INSERT INTO khata_transactions (shop_id, customer_id, sale_id, type, amount, payment_method, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const kt of snap.khata_transactions) {
            const mappedCust = custIdMap[kt.customer_id];
            if (!mappedCust) throw new Error('Customer missing from backup');
            const mappedSale = kt.sale_id ? (saleIdMap[kt.sale_id] || null) : null;
            await ktStmt.run(shopId, mappedCust, mappedSale, kt.type, kt.amount || 0, kt.payment_method || 'CASH', kt.notes || '', kt.created_at || formatLocalDateTime());
          }
        }

        if (Array.isArray(snap.media_files)) {
          const mStmt = db.prepare(`INSERT INTO media_files (filename, shop_id, mime_type, data_b64, created_at) VALUES (?, ?, ?, ?, ?)`);
          for (const mf of snap.media_files) {
            await mStmt.run(mf.filename, shopId, mf.mime_type || 'image/jpeg', mf.data_b64, mf.created_at || formatLocalDateTime());
          }
        }
        const fields = ['closure_date','opening_cash','cash_sales','khata_cash_in','cash_expenses','cash_refunds','expected_cash','counted_cash','variance','digital_total','net_revenue','net_profit','closed_by','notes','created_at'];
        const close = db.prepare(`INSERT INTO day_closures(shop_id,${fields.join(',')}) VALUES(?,${fields.map(()=>'?').join(',')})`);
        for (const row of snap.day_closures) await close.run(shopId,...fields.map(k=>row[k] ?? null));
        for (const row of snap.sale_returns || []) {
          await db.prepare('INSERT INTO sale_returns(shop_id,sale_id,created_at,amount,cash,digital,credit,cash_from_sale,note) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(shopId,saleIdMap[row.sale_id],row.created_at,row.amount,row.cash,row.digital,row.credit,row.cash_from_sale,row.note);
        }
        const log = db.prepare(`INSERT INTO audit_logs (shop_id,event_type,severity,actor,entity_ref,summary,details_json,created_at)
          SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM audit_logs WHERE shop_id=? AND event_type=? AND created_at=? AND summary=?)`);
        for (const row of [...snap.audit_logs].reverse()) await log.run(shopId,row.event_type,row.severity,row.actor,row.entity_ref,row.summary,
          row.event_type==='SETTINGS_UPDATE' ? '{}' : row.details_json,row.created_at,shopId,row.event_type,row.created_at,row.summary);
        await logAudit(shopId, 'CLOUD_RESTORE', 'WARN', actorName, 'BACKUP-IMPORT', `Restored shop backup (${(snap.items || []).length} items, ${(snap.sales || []).length} sales)`, {});
        await db.exec('COMMIT');
      } catch (err) {
        await db.exec('ROLLBACK');
        return sendJson(res, 400, { ok: false, error: `Restore failed: ${err.message}` });
      }

      broadcastEvent(shopId, 'inventory_updated', { action: 'restore' });
      return sendJson(res, 200, { ok: true, restoredItems: (snap.items || []).length, restoredSales: (snap.sales || []).length });
    }

    if (method==='POST' && pathname==='/api/reset-fresh') {
      return sendJson(res,409,{ok:false,error:'Download and verify your full backup in Settings before clearing.'});
    }

    return sendJson(res, 404, { ok: false, error: 'Endpoint not found' });
}

async function start() {
  await db.transaction(initSchema, {write:true, initialize:true});
  server.listen(PORT, '0.0.0.0', () => {
  const lan = getLanUrls(PORT);
  console.log(`\n========================================================`);
  console.log(`  Retail POS 4.4`);
  console.log(`  Counter PC URL : http://localhost:${PORT}`);
  if (lan.length > 0) {
    console.log(`  Mobile Camera  : ${lan[0]} (Same Wi-Fi)`);
  }
  console.log(`========================================================\n`);
});
}
start().catch(err => {
  console.error("Cannot initialize shop database.",err.code || "Check the configured connection.");
  process.exit(1);
});
