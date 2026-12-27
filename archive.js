'use strict';
// Owner-only streaming archives. The database holds no second copy of a manual export.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGzip, createGunzip } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { db, getSettings, formatLocalDateTime, formatLocalDate, verifySecret, logAudit } = require('./db');
const MiB = 1048576;
const MAX_FILE = 1280 * MiB, MAX_RAW = 3072 * MiB, PART = 4 * MiB;
const sha = () => crypto.createHash('sha256');
const tables = {
  categories: 'id name group_name icon_key accent_color is_custom sort_order created_at',
  lots: 'id code name supplier_name category purchase_cost transport_cost total_cost amount_paid balance_due expected_pieces avg_unit_cost purchased_at notes status created_at',
  customers: 'id name phone notes total_spent credit_balance visits_count created_at updated_at',
  items: 'id sku title category grade size_label color_hex color_name image_url asking_price original_asking_price cost_price cost_source lot_id qty_total qty_available qty_sold status rack_location notes created_at sold_at',
  sales: 'id receipt_no customer_id customer_name customer_phone cashier_name user_id items_count asking_subtotal item_discount_total bill_discount total_discount tax_amount grand_total total_cost gross_profit payment_method cash_paid digital_paid digital_channel digital_ref udhaar_amount cash_tendered change_returned status notes created_at',
  sale_items: 'id sale_id item_id sku title category image_url qty qty_returned asking_price sold_price discount_amount cost_price line_total line_cost line_profit',
  sale_returns: 'id sale_id created_at amount cash digital credit cash_from_sale note',
  expenses: 'id category title amount payment_source expense_date notes created_at',
  khata_transactions: 'id customer_id sale_id type amount payment_method notes created_at',
  day_closures: 'id closure_date opening_cash cash_sales khata_cash_in cash_expenses cash_refunds expected_cash counted_cash variance digital_total net_revenue net_profit closed_by notes created_at',
  audit_logs: 'id event_type severity actor entity_ref summary details_json created_at',
  checkout_requests: 'request_id sale_id user_id fingerprint',
  media_files: 'filename mime_type data_b64 created_at',
};
const names = Object.keys(tables);
for(const t of names) tables[t] = tables[t].split(' ');
const sortKey = t => t==='media_files' ? 'filename' : t==='checkout_requests' ? 'request_id' : 'id';
const source = t => t==='sale_items' ? 'sale_items r JOIN sales s ON s.id=r.sale_id WHERE s.shop_id=?' : t+' r WHERE r.shop_id=?';
const profileKeys = ['shop_name','shop_tagline','shop_address','shop_phone','currency'];
const marker = 'archive_verified_at';
const reserved = k => [marker,'receipt_floor','owner_pin','__proto__','constructor','prototype'].includes(k);
const errors = class extends Error {};
function check(ok,msg='The file is incomplete or damaged. Choose the original .pos file.') {
  if (!ok) throw new errors(msg);
}
function counts() { return Object.fromEntries(names.map(t=>[t,0])); }
const {warning}=require('./storage');
const unused = `NOT EXISTS(SELECT 1 FROM items i WHERE i.shop_id=m.shop_id AND i.image_url='/uploads/'||m.filename)
  AND NOT EXISTS(SELECT 1 FROM sale_items l JOIN sales s ON s.id=l.sale_id
    WHERE s.shop_id=m.shop_id AND l.image_url='/uploads/'||m.filename)`;
async function photos(sid) {
  const length=db.postgres?'octet_length(data_b64)':'length(data_b64)';
  const out = await db.prepare(`SELECT count(*) AS n, COALESCE(sum(${length}),0) AS bytes FROM media_files WHERE shop_id=?`).get(sid);
  const stale = await db.prepare(`SELECT filename,${length} AS bytes FROM media_files m WHERE shop_id=? AND ${unused} ORDER BY filename`).all(sid);
  return {count:out.n, bytes:out.bytes, unused:stale.length, reclaim:stale.reduce((sum,x)=>sum+x.bytes,0),
    preview:sha().update(JSON.stringify([sid,stale])).digest('hex')};
}
async function stats(auth) {
  const sid=auth.shopId;
  // pg_database_size includes all relations, indexes and space available for reuse.
  // This is an estimate of branch storage. No other shop's records leave the server.
  let used, limit=0;
  if(db.postgres) {
    ({used,limit}=await capacity());
  } else {
    used=(await db.prepare('PRAGMA page_count').get()).page_count*(await db.prepare('PRAGMA page_size').get()).page_size;
    limit=Number(process.env.POS_STORAGE_LIMIT_BYTES)||0;
  }
  const media=await photos(sid);
  const recovery=(await db.prepare('SELECT length(payload) AS bytes FROM shop_snapshots WHERE shop_id=?').get(sid))?.bytes||0;
  const parts=names.filter(t=>t!=='media_files').map(t=>{
    const size=db.postgres?'pg_column_size(r)':tables[t].map(k=>'coalesce(length(cast(r.'+k+' AS blob)),0)').join('+');
    return 'SELECT coalesce(sum('+size+'),0) AS bytes FROM '+source(t);
  });
  const rows=await db.prepare(parts.join(' UNION ALL ')).all(...parts.map(()=>sid));
  const records=rows.reduce((v,r)=>v+Number(r.bytes),0);
  const last=(await db.prepare('SELECT value FROM shop_settings WHERE shop_id=? AND key=?').get(sid,marker))?.value || null;
  return {ok:true,used,limit,level:warning(used,limit),records,media,recovery,last,
    due:!!last ? last.slice(0,7)!==formatLocalDate().slice(0,7) : auth.shop.created_at.slice(0,7)!==formatLocalDate().slice(0,7)};
}

// Stable keyset pages keep memory bounded even when the shop has hundreds of MB of photos.
async function* encode(auth,at,result={}) {
  const sid=auth.shopId, hash=sha(), totals=counts();
  const settings=Object.fromEntries(Object.entries(await getSettings(sid)).filter(([k])=>!reserved(k)).sort(([a],[b])=>a<b?-1:a>b?1:0));
  const line = x => {const str=JSON.stringify(x)+'\n';hash.update(str);return str;};
  yield line({format:'retail-pos-5',workspace:auth.shop.workspace_key,at,settings});
  for (const t of names) {
    const key=sortKey(t), page=t==='media_files'?8:400;
    let prev=null;
    for(;;){
      const sql='SELECT '+tables[t].map(k=>'r.'+k).join(',')+' FROM '+source(t)
        +(prev===null?'':' AND r.'+key+'>?')+' ORDER BY r.'+key+' LIMIT '+page;
      const rows=await db.prepare(sql).all(...(prev===null?[sid]:[sid,prev]));
      for(const row of rows) {
        if(t==='audit_logs' && row.event_type==='SETTINGS_UPDATE') row.details_json='{}';
        yield line([t,...tables[t].map(k=>row[k])]);
        totals[t]++;
        prev=row[key];
      }
      if(rows.length<page) break;
    }
  }
  result.sum=hash.digest('hex');
  yield JSON.stringify({totals,sum:result.sum})+'\n';
}
async function same(auth,header,sum) {
  const actual={};
  for await (const row of encode(auth,header.at,actual)) { /* recompute from the locked shop */ }
  return sum===actual.sum;
}
async function* lines(file) {
  const src=fs.createReadStream(file);
  const unzip=createGunzip();
  src.on('error',err=>unzip.destroy(err));
  let pending=[], bytes=0,lineBytes=0;
  try {
    for await (const chunk of src.pipe(unzip).setEncoding('utf8')) {
      bytes+=Buffer.byteLength(chunk);
      check(bytes<=MAX_RAW);
      const split=chunk.split('\n');
      for(let i=0;i<split.length;i++){
        lineBytes+=split[i].length;
        check(lineBytes<=48*MiB);
        if(split[i])pending.push(split[i]);
        if(i<split.length-1){
          yield pending.join('');
          pending=[];lineBytes=0;
        }
      }
    }
    check(pending.length===0);
  } finally { src.destroy();unzip.destroy(); }
}
async function inspect(file,auth,importer) {
  let header, footer, last=-1;
  const hash=sha(), totals=counts();
  for await (const line of lines(file)) {
    const obj=JSON.parse(line);
    check(!footer);
    if(!header) {
      check(obj?.format==='retail-pos-5' && typeof obj.at==='string' && typeof obj.settings?.shop_name==='string');
      check(obj.workspace===auth.shop.workspace_key,'This file belongs to a different shop.');
      header=obj;
      if(importer)await importer.start(header);
    } else if(Array.isArray(obj)) {
      const [t,...values]=obj, index=names.indexOf(t);
      check(index>=0 && index>=last && values.length===tables[t].length && values.every(v=>v===null||['string','number'].includes(typeof v)));
      last=index;totals[t]++;
      if(importer)await importer.row(t,values);
    } else {
      footer=obj;
      check(footer?.sum===hash.digest('hex') && JSON.stringify(footer.totals)===JSON.stringify(totals));
      continue;
    }
    hash.update(line+'\n');
  }
  check(footer);
  if(importer)await importer.finish();
  return {header,totals,sum:footer.sum};
}

// New database IDs are always allocated locally. Even an edited archive cannot
// point a sale at another shop's customer or inventory.
async function importerFor(auth) {
  const sid=auth.shopId;
  const staff=new Set((await db.prepare('SELECT id FROM users WHERE shop_id=?').all(sid)).map(r=>r.id));
  const maps={lots:new Map(),items:new Map(),customers:new Map(),sales:new Map()};
  const foreign={lot_id:'lots',item_id:'items',customer_id:'customers',sale_id:'sales'};
  let table='',batch=[],size=0;
  async function flush() {
    if (!batch.length) return;
    const needsId=!!maps[table];
    const cols=tables[table].filter(k=>k!=='id' || (db.postgres && needsId));
    if (table!=='sale_items') cols.push('shop_id');
    if (db.postgres && needsId) {
      const ids=await db.prepare("SELECT nextval(pg_get_serial_sequence('"+table+"','id')) AS id FROM generate_series(1,?)").all(batch.length);
      batch.forEach((r,i)=>{maps[table].set(r.id,ids[i].id);r.id=ids[i].id;});
    }
    const tuple='('+cols.map(()=>'?').join(',')+')';
    const stmt=db.prepare('INSERT INTO '+table+' ('+cols.join(',')+') VALUES '+batch.map(()=>tuple).join(','));
    const inserted=await stmt.run(...batch.flatMap(row=>cols.map(k=>row[k])));
    if(!db.postgres && needsId)maps[table].set(batch[0].id,Number(inserted.lastInsertRowid));
    batch=[];size=0;
  }
  return {
    async start({settings}) {
      await db.prepare('DELETE FROM categories WHERE shop_id=?').run(sid);
      await db.prepare("DELETE FROM shop_settings WHERE shop_id=? AND key NOT IN ('owner_pin','archive_verified_at','receipt_floor')").run(sid);
      const add=db.prepare('INSERT INTO shop_settings(shop_id,key,value) VALUES(?,?,?)');
      for (const [k,v] of Object.entries(settings)) {
        if (!reserved(k)) await add.run(sid,k,String(v??''));
      }
      await db.prepare('UPDATE shops SET '+profileKeys.map(k=>k+'=?').join(',')+' WHERE id=?')
        .run(...profileKeys.map(k=>String(settings[k]??'')),sid);
    },
    async row(t,values) {
      if(t!==table) {await flush();table=t;}
      const row={shop_id:sid};
      tables[t].forEach((k,i)=>{row[k]=values[i];});
      for(const [key,parent] of Object.entries(foreign))if(row[key]!=null){
        check(maps[parent].has(row[key]),'Missing linked record. No changes saved.');
        row[key]=maps[parent].get(row[key]);
      }
      if(row.user_id!=null && !staff.has(row.user_id)){
        if(t==='checkout_requests')return;
        row.user_id=null;
      }
      if(t==='media_files') {
        check(/^[a-z0-9_.-]+\.(jpg|png|webp|gif|svg)$/i.test(row.filename));
        size+=row.data_b64.length;
      }
      if(t==='audit_logs' && row.event_type==='SETTINGS_UPDATE') row.details_json='{}';
      batch.push(row);
      if (!db.postgres || batch.length>=200 || size>=2*MiB)await flush();
    },
    finish:flush
  };
}
async function empty(sid) {
  const parts=['items','lots','customers','sales','day_closures','media_files','expenses','khata_transactions']
    .map(t=>'EXISTS(SELECT 1 FROM '+t+' WHERE shop_id=?)');
  return !(await db.prepare('SELECT 1 AS busy WHERE '+parts.join(' OR ')).get(...parts.map(()=>sid)));
}
async function password(auth,value) {
  const user=await db.prepare('SELECT password_salt,password_hash FROM users WHERE shop_id=? AND id=? AND role=\'OWNER\' AND is_active=1').get(auth.shopId,auth.user.id);
  check(user && typeof value==='string' && value && verifySecret(value,user.password_salt,user.password_hash),'Check your owner password.');
}

// Private temporary storage for uploads only. Entries expire, are single-session
// and never use filenames supplied by the browser.
const sessions=new Map();
function drop(x) {
  if(!x)return;
  sessions.delete(x.sid);
  try{fs.rmSync(x.dir,{recursive:true,force:true});}catch{console.error('Could not remove temporary archive.');}
}
setInterval(()=>{for(const x of sessions.values())if(!x.busy && x.expires<Date.now()) drop(x);},30000).unref();
async function readPart(req) {
  const bufs=[];let bytes=0;
  for await(const b of req) {bytes+=b.length;check(bytes<=PART);bufs.push(b);}
  check(bytes>0);
  return Buffer.concat(bufs);
}
async function route(req,res,url,auth,sendJson,broadcast) {
  const sid=auth.shopId, op=url.pathname.slice('/api/archive/'.length);
  const reply=(status,data)=>sendJson(res,status,data);
  const ok=data=>reply(200,{ok:true,...data});
  const body=req.json||{};
  if(auth.user.role!=='OWNER')return reply(403,{ok:false,error:'Owner access required.'});
  const scope=auth.shop.workspace_key+'-'+auth.user.id;
  if(req.method==='GET' && op==='storage')return ok(await stats(auth));
  if(req.method==='GET' && op==='download') {
    if(url.searchParams.get('account')!==String(auth.user.id))return reply(409,{ok:false,error:'Reload this shop first.'});
    const at=formatLocalDateTime();
    const slug=auth.shop.shop_name.replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,45)||'shop';
    res.writeHead(200,{'Cache-Control':'private, no-store','Content-Type':'application/octet-stream',
      'Content-Disposition':'attachment; filename="'+slug+'-'+at.replace(/[^0-9]/g,'')+'.pos"'});
    await pipeline(encode(auth,at),createGzip({level:4}),res);
    return;
  }
  if(req.method!=='POST'||req.headers['x-pos-workspace']!==scope)return reply(403,{ok:false,error:'Reopen the shop and try again.'});
  const x=sessions.get(sid);
  try {
    if(op==='cleanup') {
      const p=await photos(sid);
      check(p.unused && p.preview===body.preview,'Unused photos changed. Refresh and review again.');
      const removed=await db.prepare('DELETE FROM media_files AS m WHERE m.shop_id=? AND '+unused).run(sid);
      check(removed.changes===p.unused,'The photo list changed. Refresh and try again.');
      await logAudit(sid,'PHOTO_CLEANUP','INFO',auth.user.full_name,'MEDIA','Removed '+removed.changes+' unused photos',{});
      broadcast(sid,'inventory_updated',{action:'cleanup'});
      return ok({removed:removed.changes});
    }
    if(op==='begin') {
      check(Number.isSafeInteger(body.bytes) && body.bytes>0 && body.bytes<=MAX_FILE,'Choose a .pos file up to 1.25 GiB.');
      check(!x?.busy,'Another verification is running. Wait for it to finish.');
      drop(x);
      const space=fs.statfsSync(os.tmpdir());
      const reservedBytes=[...sessions.values()].reduce((total,entry)=>total+entry.bytes-entry.offset,0);
      check(space.bavail*space.bsize>reservedBytes+body.bytes+32*MiB,'Temporary upload storage is busy. Try again later. Keep your backup.');
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pos-check-'));
      const ticket=crypto.randomUUID();
      sessions.set(sid,{sid,ticket,dir,file:path.join(dir,'archive'),token:auth.token,bytes:body.bytes,offset:0,expires:Date.now()+900000});
      return ok({ticket,part:PART});
    }
    const part=op==='part';
    check(x && x.token===auth.token && !x.busy && x.expires>Date.now() && x.ticket===(part?req.headers['x-archive-ticket']:body.ticket),
      'Verification expired or another file was selected. Choose the saved file again.');
    x.busy=true;
    try {
      if(op==='cancel'){drop(x);return ok();}
      if(part) {
        check(req.part && Number(req.headers['x-archive-offset'])===x.offset && x.offset+req.part.length<=x.bytes && !x.checked,'Upload interrupted. Select the file again.');
        fs.appendFileSync(x.file,req.part,{mode:0o600});
        x.offset+=req.part.length;
        x.expires=Date.now()+900000;
        return ok({offset:x.offset});
      }
      if(op==='verify') {
        check(x.offset===x.bytes && !x.checked);
        try { x.checked=await inspect(x.file,auth); }
        catch(e){drop(x);throw e instanceof errors?e:new errors('Could not read this backup. Choose an intact .pos file.');}
        const {header,totals,sum}=x.checked;
        const matches=await same(auth,header,sum);
        const canRestore=await empty(sid);
        x.expires=Date.now()+600000;
        x.current=matches;
        // A full database must not prevent the owner from verifying a file.
        if(matches && !(await nearLimit()))await db.prepare('INSERT INTO shop_settings(shop_id,key,value) VALUES(?,?,?) ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value').run(sid,marker,formatLocalDateTime());
        return ok({totals,at:header.at,shop:header.settings.shop_name,matches,canRestore});
      }
      check(x.checked && ['clear','restore'].includes(op),'Verify the downloaded file first.');
      check(body.confirm===op.toUpperCase() && body.accept===true,'Read the warning and confirm the action.');
      await password(auth,body.password);
      if(op==='clear'){
        check(body.selection==='all-shop-records','Select all shop records after verifying your backup. Refresh the page if this option is missing.');
        check(!await empty(sid),'This shop has no stock or transactions to clear.');
        check(x.current && await same(auth,x.checked.header,x.checked.sum),'Shop records changed. Download and verify a fresh backup before clearing.');
        // Keep today's high-water mark so fresh sales do not reuse printed receipt numbers.
        const today=formatLocalDate();
        const prior=(await db.prepare("SELECT value FROM shop_settings WHERE shop_id=? AND key='receipt_floor'").get(sid))?.value;
        const n=(await db.prepare("SELECT count(*) AS n FROM sales WHERE shop_id=? AND substr(created_at,1,10)=?").get(sid,today)).n;
        const floor=(prior?.startsWith(today+'/')?Number(prior.split('/')[1]):0)+Number(n);
        if(floor)await db.prepare("INSERT INTO shop_settings(shop_id,key,value) VALUES(?,'receipt_floor',?) ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value").run(sid,today+'/'+floor);
        await db.prepare("UPDATE shop_settings SET value='0' WHERE shop_id=? AND key='opening_cash_float' AND value<>'0'").run(sid);
        for (const t of ['checkout_requests','sale_returns','khata_transactions','sales','items','lots','expenses','customers','day_closures','media_files','audit_logs','shop_snapshots']) {
          await db.prepare('DELETE FROM '+t+' WHERE shop_id=?').run(sid);
        }
        check(await empty(sid),'Unable to confirm deletion. Changes rolled back.');
      } else {
        check(await empty(sid),'This shop has records. Preserve and clear them first. Restore does not merge periods.');
        const imported=await inspect(x.file,auth,await importerFor(auth));
        check(imported.sum===x.checked.sum);
      }
      await logAudit(sid,op==='clear'?'ARCHIVE_CLEAR':'ARCHIVE_RESTORE','WARN',auth.user.full_name,'ARCHIVE',
        (op==='clear'?'Cleared after verifying backup from ':'Restored backup from ')+x.checked.header.at,{counts:x.checked.totals});
      db.afterCommit(()=>drop(x));
      broadcast(sid,'inventory_updated',{action:op==='clear'?'reset':'restore'});
      return ok();
    } finally{x.busy=false;}
  } catch(e) {
    if(e instanceof errors)return reply(400,{ok:false,error:e.message});
    throw e;
  }
}
async function capacity() {
  let used,limit;
    const row=await db.prepare(`SELECT sum(pg_database_size(oid)) AS bytes,
      pg_size_bytes(nullif(current_setting('neon.max_cluster_size',true),'')) AS quota
      FROM pg_database WHERE has_database_privilege(oid,'CONNECT')`).get();
    used=Number(row.bytes);
    limit=Number(row.quota)||Number(process.env.POS_STORAGE_LIMIT_BYTES)||0;
  return {used,limit};
}
async function nearLimit() {
  if(!db.postgres)return false;
  const {used,limit}=await capacity();
  return warning(used,limit)===95;
}
module.exports={route,readPart,empty,warning,nearLimit};
