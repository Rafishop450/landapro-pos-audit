// Integration checks run against a new local shop in a disposable data directory.
const { test }=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
test('Retail POS workflow checks',async t=>{
  const pg=process.env.POS_TEST_DATABASE_URL || '';
  // Never test against a configured service. Use a new, empty local database for each run.
  if(pg){
    const url=new URL(pg);
    assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&!url.search&&/^\/retailtest_[a-z0-9_]+$/.test(url.pathname),'Require a fresh loopback retailtest_* database');
  }
  let dir=fs.mkdtempSync(path.join(os.tmpdir(),'retail-test-'));
  const port=32000+Math.floor(Math.random()*10000);
  const base='http://127.0.0.1:'+port;
  const launch=()=>spawn(process.execPath,['--no-warnings','server.js'],{cwd:__dirname,env:{...process.env,POS_DATABASE_URL:pg,DATA_DIR:dir,PORT:String(port),RENDER:''},stdio:['ignore','pipe','inherit']});
  let proc=launch();
  const ready=async()=>Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw new Error('Server stopped before startup')})]);
  t.after(async()=>{if(proc.exitCode===null){const end=once(proc,'exit');proc.kill();await end;}fs.rmSync(dir,{recursive:true,force:true});});
  await ready();
  function client(){
    let cookie='',scope='';
    return async function api(url,body,method=body?'POST':'GET',expected=0){
      const binary=Buffer.isBuffer(body?.chunk);
      const r=await fetch(base+'/api/'+url,{method,headers:{cookie,'X-POS-Workspace':scope,
        ...(binary?{'X-Archive-Ticket':body.ticket,'X-Archive-Offset':String(body.offset)}:{'Content-Type':'application/json'})},
        body:binary?body.chunk:body?JSON.stringify(body):undefined});
      if(url.startsWith('archive/download') && r.ok)return Buffer.from(await r.arrayBuffer());
      if(url.startsWith('../uploads/')) {
        assert.equal(r.status,expected||200);
        return Buffer.from(await r.arrayBuffer());
      }
      const obj=await r.json();
      if(expected)assert.equal(r.status,expected,url+' '+obj.error);else assert.ok(r.ok,url+' '+obj.error);
      if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
      if(obj.user&&obj.shop) scope=obj.shop.workspace_key+'-'+obj.user.id;
      if(url==='auth/logout')scope='';
      return obj;
    };
  }
  const download=async call=>call('archive/download?account='+(await call('bootstrap')).user.id);
  async function verify(call,file,expected=200){
    const {ticket,part}=await call('archive/begin',{bytes:file.length});
    const step=Math.min(part,Math.ceil(file.length/3));
    for(let offset=0;offset<file.length;offset+=step) {
      await call('archive/part',{ticket,offset,chunk:file.subarray(offset,offset+step)});
    }
    return {ticket,...await call('archive/verify',{ticket},'POST',expected)};
  }
  const action=(ticket,password,confirm='CLEAR')=>({ticket,password,confirm,accept:true,selection:confirm==='CLEAR'?'all-shop-records':undefined});
  async function clear(call,password){
    const copy=await download(call), verified=await verify(call,copy);
    assert.equal(verified.matches,true);
    await call('archive/clear',action(verified.ticket,password));
    return copy;
  }
  const api=client(), staff=client();
  const login_id='test-owner', password=randomUUID(), recovery_pin=randomUUID();
  const quick={items:[{title:'Test blanket',qty:3,sold_price:100,asking_price:100}]};
  const get=()=>api('bootstrap');
  const postSale=async options=>(await api('sales',{...quick,...options})).sale;
  const refund=(sale,all=false)=>api('sales/'+sale.id+(all?'/refund':'/return-item'),{return_qty:1,sale_item_id:sale.items[0].id});
  await t.test('Setup, sign-out and sign-in',async()=>{
    assert.equal((await api('auth/status')).authenticated,false);
    await api('auth/register',{shop_name:'Demo shop',login_id,full_name:'Shop owner',password,recovery_pin,load_sample_data:true});
    assert.equal((await get()).items.length,10);
    await api('auth/logout',{});await api('auth/login',{login_id,password});assert.equal((await get()).user.role,'OWNER');
  });
  await t.test('Staff roles and private reporting',async()=>{
    const login={login_id:'counter',password:randomUUID()};
    await api('staff',{full_name:'Test cashier',...login,role:'CASHIER'});
    await staff('auth/login',login);
    await staff('audit',null,'GET',403);
    const info=await staff('bootstrap');assert.equal(info.items[0].cost_price,undefined);assert.equal(info.settings.owner_pin,undefined);
  });
  await t.test('Category, bale, supplier payment, stock and markdown',async()=>{
    await api('categories',{name:'Tea towels'});
    const {lot}=await api('lots',{name:'Test lot',category:'Tea towels',purchase_cost:900,transport_cost:100,amount_paid:200,expected_pieces:10});
    assert.equal(lot.avg_unit_cost,100);await api('lots/'+lot.id+'/pay',{amount:200});
    assert.equal((await get()).lots[0].balance_due,600);
    const it=(await api('items',{title:'House textile',category:'Tea towels',lot_id:lot.id,asking_price:200,qty:5})).items[0];
    assert.equal(it.cost_price,100);
    await api('items/markdown',{item_ids:[it.id],discount_pct:20});
    assert.equal((await get()).items[0].asking_price,160);
  });
  await t.test('Short tender, overpayment, incomplete splits and invalid units roll back',async()=>{
    const n=(await get()).items.length;
    for(const invalid of [{cash_tendered:20},{payment_method:'SPLIT',cash_paid:150},{payment_method:'SPLIT',cash_paid:320},{payment_method:'UDHAAR'},{items:[{qty:-1,sold_price:40}]}])await api('sales',{...quick,...invalid},'POST',400);
    assert.equal((await get()).items.length,n);
  });
  await t.test('A retried checkout issues one receipt and deducts stock once',async()=>{
    const item=(await get()).items[0],data={items:[{item_id:item.id,qty:1}],request_id:randomUUID(),cash_tendered:200};
    const [a,b]=await Promise.all([postSale(data),postSale(data)]);
    assert.equal(a.id,b.id);assert.equal(a.change_returned,40);
    assert.equal((await get()).items.find(it=>it.id===item.id).qty_available,item.qty_available-1);
    await refund(a,true);
    assert.equal((await get()).items.find(it=>it.id===item.id).qty_available,item.qty_available);
  });
  await t.test('Three separate bank-payment returns clear both balance and revenue',async()=>{
    const a=await postSale({payment_method:'BANK'});
    for(const expected of [200,100,0]) {
      const {sale,refund:amount}=await refund(a);
      assert.equal(amount.digital,100);assert.equal(sale.digital_paid,expected);assert.equal(sale.grand_total,expected);
    }
    await api('sales/'+a.id+'/refund',{},'POST',409);
  });
  await t.test('Tax, discounts, digital channels and split returns',async()=>{
    await api('settings',{tax_rate_pct:10},'PUT');
    const a=await postSale({payment_method:'SPLIT',cash_paid:120,digital_paid:177,digital_channel:'JAZZCASH',bill_discount:30});
    assert.equal(a.tax_amount,27);assert.equal(a.grand_total,297);assert.equal(a.gross_profit,144);
    const r=await refund(a);assert.equal(r.refund.cash,99);assert.equal(r.sale.tax_amount,18);
    assert.equal(r.sale.grand_total,198);assert.equal(r.sale.gross_profit,96);
    await refund(a,true);
    await api('settings',{tax_rate_pct:0},'PUT');
    for (const payment_method of ['EASYPAISA','JAZZCASH','BANK']) assert.equal((await postSale({payment_method})).digital_paid,300);
  });
  await t.test('Khata, overpayment prevention, credit reversal and customer spend',async()=>{
    const {customer}=await api('customers',{name:'Test customer'});
    const a=await postSale({payment_method:'UDHAAR',customer_id:customer.id});
    const url='customers/'+customer.id;
    await api(url+'/payment',{amount:310},'POST',400);
    await api(url+'/payment',{amount:40});
    assert.equal((await refund(a)).refund.credit,100);
    const r=await refund(a,true);assert.equal(r.refund.cash,40);assert.equal(r.refund.credit,160);
    const c=(await api(url+'/ledger')).customer;assert.equal(c.credit_balance,0);assert.equal(c.total_spent,0);
  });
  await t.test('Expenses, audit periods and drawer close',async()=>{
    await postSale({});
    await api('expenses',{category:'Packaging',title:'Tape',amount:50,payment_source:'CASH'});
    for(const period of ['daily','weekly','monthly','last30','all']) {
      const audit=(await api('audit?period='+period)).report;
      assert.equal(audit.pnl.net_sales_revenue,1200);assert.equal(audit.pnl.total_expenses,50);
      assert.equal(audit.payments_and_drawer.expected_cash_in_drawer,5250);
    }
    const c=(await api('day-close',{counted_cash:5250})).closure;
    assert.equal(c.variance,0);assert.equal((await get()).closedToday,true);
  });
  await t.test('Complete restore of supported data, totals and image references',async()=>{
    const original=await api('backup');
    await api('restore',{settings:{}},'POST',400);
    await api('restore',original,'POST',409);await clear(api,password);
    await api('restore',original);const restored=await api('backup');
    for(const k of ['items','lots','sales','sale_items','sale_returns','media_files','customers','expenses','khata_transactions','day_closures'])assert.equal(restored[k].length,original[k].length,k);
    assert.equal(restored.media_files.length,10);
    for(const image of restored.media_files)assert.ok(restored.items.some(i=>i.image_url==='/uploads/'+image.filename));
    assert.equal((await get()).todayAudit.pnl.net_sales_revenue,1200);
    await delay(2900);
    const folder=path.join(dir,'backups');
    const copy=pg ? await api('backup?copy=daily') : JSON.parse(fs.readFileSync(path.join(folder,fs.readdirSync(folder)[0])));
    if(pg) await staff('backup?copy=daily',null,'GET',403);
    assert.equal(copy.day_closures.length,1);assert.equal(copy.sales.length,restored.sales.length);
  });
  await t.test('Two shop profiles, ledgers and backups remain independent',async()=>{
    const second=client();
    const login={login_id:'second-owner',password:randomUUID()};
    const profile={shop_name:'Tea & Textiles',full_name:'Second Owner',currency:'AED',shop_address:'Market Square',shop_phone:'00122',...login};
    const original=await get(), a=await api('backup');
    await second('auth/register',profile);
    const b=await second('bootstrap');
    assert.notEqual(b.shop.workspace_key, original.shop.workspace_key);
    assert.equal(b.settings.shop_name,profile.shop_name);
    assert.equal(b.settings.shop_address,profile.shop_address);
    assert.equal(b.settings.shop_phone,profile.shop_phone);
    assert.equal(b.settings.shop_tagline,'');
    assert.equal(b.settings.currency,'AED');
    for (const k of ['items','lots','customers','expenses','recentSales']) assert.equal(b[k].length,0,k);
    assert.equal(b.todayAudit.payments_and_drawer.expected_cash_in_drawer,0);
    assert.equal(b.staff.length,1);
    assert.equal(b.closedToday,false);
    const sku=original.items[0].sku;
    const item=(await second('items',{title:'Fresh tea box',sku,asking_price:14,qty:6})).items[0];
    const ticket=(await second('sales',{items:[{item_id:item.id,qty:2}]})).sale;
    assert.equal(ticket.grand_total,28);
    assert.equal(ticket.receipt_no,a.sales[0].receipt_no);
    assert.equal((await second('sales/'+ticket.receipt_no)).sale.items[0].title,'Fresh tea box');
    assert.notEqual((await api('sales/'+ticket.receipt_no)).sale.items[0].title,'Fresh tea box');
    assert.equal((await get()).todayAudit.pnl.net_sales_revenue,original.todayAudit.pnl.net_sales_revenue);
    const snapshot=await second('backup');
    await second('settings',{shop_name:'Tea Shop',shop_address:'',shop_phone:''},'PUT');
    await clear(second,login.password);await second('restore',snapshot);
    await second('auth/logout',{});
    await second('auth/login',login);
    const active=await second('bootstrap');
    assert.equal(active.shop.shop_name,'Tea Shop');
    assert.equal(active.settings.shop_name,'Tea Shop');
    assert.equal(active.settings.shop_address,'');
    assert.equal(active.shop.shop_phone,'');
    assert.equal(active.todayAudit.pnl.net_sales_revenue,28);
    await second('restore',a,'POST',400);
    assert.equal((await second('bootstrap')).todayAudit.pnl.net_sales_revenue,28);
    assert.equal((await get()).settings.shop_name,original.settings.shop_name);
  });
  await t.test('A previous format 4 export still works with the same shop name',async()=>{
    const snap=await api('backup');
    delete snap.workspace_key;
    snap.app='Shop POS 4';
    await clear(api,password);await api('restore',snap);
    assert.equal((await get()).settings.shop_name,snap.settings.shop_name);
  });
  await t.test('Two counters sell the last unit concurrently and retry a receipt',async()=>{
    const last=(await api('items',{title:'Final unit',qty:1,asking_price:45})).items[0];
    const data={items:[{item_id:last.id,qty:1}]};
    const attempts=await Promise.allSettled([api('sales',data),staff('sales',data)]);
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    assert.match(attempts.find(r=>r.status==='rejected').reason.message,/Stock or price changed/);
    assert.equal((await get()).items.find(i=>i.id===last.id).qty_available,0);
    const reference={...quick,request_id:randomUUID()};
    const [one,two]=await Promise.all([api('sales',reference),api('sales',reference)]);
    assert.equal(one.sale.id,two.sale.id);
  });
  await t.test('Reject an incomplete batch without saving partial inventory or media',async()=>{
    const before=await api('backup');
    await api('items',{items:[{title:'Invalid batch',image_data:'data:image/png;base64,AAAA',qty:1},{qty:-3}]},'POST',400);
    const after=await api('backup');
    assert.deepEqual(after.items,before.items);
    assert.deepEqual(after.media_files,before.media_files);
  });
  await t.test('Records, sessions, photos, and shop scope survive an application restart',async()=>{
    const img='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const item=(await api('items',{title:'Test photo',qty:3,asking_price:5,image_data:'data:image/png;base64,'+img})).items[0];
    const sale={request_id:randomUUID(),items:[{item_id:item.id,qty:2}]};
    const ticket=await api('sales',sale);
    const different=client();
    const otherLogin={login_id:'other-test',password:randomUUID()};
    await different('auth/register',{shop_name:'Separate shop',full_name:'Other owner',...otherLogin});
    const before=await api('backup');
    if(pg)await delay(2900);
    const daily=pg ? await api('backup?copy=daily') : null;
    const end=once(proc,'exit');
    proc.kill('SIGKILL');await end;
    if(pg){
      assert.deepEqual(fs.readdirSync(dir),[]);
      fs.rmSync(dir,{recursive:true,force:true});
      dir=fs.mkdtempSync(path.join(os.tmpdir(),'retail-restart-'));
    }
    proc=launch();
    await ready();
    const status=await api('auth/status');
    assert.ok(status.authenticated);
    assert.equal(status.storage,pg?'postgresql':'sqlite');
    assert.equal((await staff('bootstrap')).user.role,'CASHIER');
    assert.equal((await different('bootstrap')).shop.shop_name,'Separate shop');
    assert.equal((await different('bootstrap')).items.length,0);
    const media='..'+item.image_url;
    assert.equal((await api(media)).toString('base64'),img);
    await different(media,null,'GET',404);
    await different('sales/'+ticket.sale.id,null,'GET',404);
    assert.equal((await api('sales',sale)).sale.id,ticket.sale.id);
    const after=await api('backup');
    for(const key of Object.keys(before))if(key!=='exported_at')assert.deepEqual(after[key],before[key],key);
    if(pg)assert.deepEqual(await api('backup?copy=daily'),daily);
    await api('auth/logout',{});
    await api('auth/login',{login_id,password});
    assert.equal((await get()).items.find(i=>i.id===item.id).qty_available,1);
  });
  await t.test('Owner checks, protected photos, equipment sharing and obsolete cleanup previews',async()=>{
    const current=await get();
    await staff('archive/storage',null,'GET',403);
    await staff('archive/begin',{bytes:100},'POST',403);
    const before=await api('archive/storage');
    assert.ok(before.used>0 && before.records>0 && before.media.count>0);
    const item=current.items.find(x=>x.title==='Test photo');
    assert.ok(item);
    const change=()=>api('items/'+item.id,{image_data:'data:image/png;base64,AAAA'},'PUT');
    await change();
    const referenced=await api('archive/storage');
    assert.equal(referenced.media.unused,before.media.unused,'preserve the image on the receipt');
    await change();
    const old=await api('archive/storage');
    assert.equal(old.media.unused,1);
    await change();
    await api('archive/cleanup',{preview:old.media.preview},'POST',400);
    const later=await api('archive/storage');
    assert.equal(later.media.unused,2);
    assert.equal((await api('archive/cleanup',{preview:later.media.preview})).removed,2);
    assert.equal((await api('archive/storage')).media.unused,0);
    assert.ok((await api('..'+item.image_url)).length>10);
  });
  await t.test('A truncated, corrupt, foreign or outdated file cannot clear a shop',async()=>{
    const other=client(),name=randomUUID();
    await other('auth/register',{shop_name:'Other Shop',login_id:name,full_name:'Owner',password:randomUUID()});
    const file=await download(api);
    await verify(other,file,400);
    await verify(api,file.subarray(0,file.length-2),400);
    const bad=Buffer.from(file);bad[Math.floor(bad.length/2)]^=1;
    await verify(api,bad,400);
    const {ticket,matches}=await verify(api,file);
    assert.ok(matches);
    await api('archive/clear',action(ticket,'wrong'),'POST',400);
    await api('archive/clear',action(ticket,password,'reset'),'POST',400);
    await other('archive/clear',action(ticket,password),'POST',400);
    await api('archive/restore',action(ticket,password,'RESTORE'),'POST',400);
    await api('items',{title:'New after download',qty:1,asking_price:7});
    await api('archive/clear',action(ticket,password),'POST',400);
    assert.equal((await verify(api,file)).matches,false);
    assert.ok((await get()).items.some(i=>i.title==='New after download'));
    assert.equal((await other('bootstrap')).items.length,0);
  });
  await t.test('Clearing needs an explicit select-all choice and preserves the other shop',async()=>{
    const testShop=client(), password=randomUUID();
    const original=await api('backup');
    await testShop('auth/register',{shop_name:'Fresh start',login_id:randomUUID(),password,full_name:'Second owner'});
    const receipt=(await testShop('sales',quick)).sale;
    const saved=await download(testShop);
    const {ticket}=await verify(testShop,saved);
    for (const selection of [undefined,'','all-shops','sales']) {
      await testShop('archive/clear',{...action(ticket,password),selection},'POST',400);
    }
    assert.equal((await testShop('bootstrap')).recentSales[0].id,receipt.id);
    await testShop('archive/clear',action(ticket,password));
    const empty=await testShop('bootstrap');
    assert.equal(empty.recentSales.length,0);
    const after=(await testShop('sales',quick)).sale;
    assert.notEqual(after.receipt_no,receipt.receipt_no);
    assert.equal((await testShop('bootstrap')).recentSales[0].id,after.id);
    const current=await api('backup');
    for(const k of ['items','sales','customers','khata_transactions','media_files'])assert.deepEqual(current[k],original[k]);
  });
  await t.test('Full file round trip, link mapping, balances, photo bytes, reuse and owner retention',async()=>{
    const current=await get(),original=await api('backup');
    const file=await clear(api,password);
    const clean=await get();
    assert.equal(clean.items.length,0);assert.equal(clean.customers.length,0);
    assert.equal(clean.shop.workspace_key,current.shop.workspace_key);
    assert.equal(clean.staff.length,current.staff.length);
    assert.equal((await api('backup')).media_files.length,0);
    if(pg) await api('backup?copy=daily',null,'GET',404);
    const {ticket,canRestore}=await verify(api,file);assert.equal(canRestore,true);
    const restore=action(ticket,password,'RESTORE');
    await api('archive/restore',restore);
    await api('archive/restore',restore,'POST',400);
    const restored=await api('backup');
    for(const k of ['categories','items','lots','sales','sale_items','sale_returns','media_files','customers','expenses','khata_transactions','day_closures']){
      const normalize=rows=>rows.map(({id,lot_id,customer_id,item_id,sale_id,...r})=>JSON.stringify(r)).sort();
      assert.deepEqual(normalize(restored[k]),normalize(original[k]),k);
    }
    for(const line of restored.sale_items){
      assert.ok(restored.sales.some(s=>s.id===line.sale_id));
      if(line.item_id)assert.ok(restored.items.some(i=>i.id===line.item_id && i.sku===line.sku));
    }
    assert.deepEqual((await get()).todayAudit.pnl,current.todayAudit.pnl);
    assert.ok((await api('archive/storage')).last);
  });
  await t.test('Recovery and fresh start on isolated test records',async()=>{
    const new_password=randomUUID();await api('auth/logout',{});
    await api('auth/recover',{login_id,recovery_pin,new_password});
    await api('auth/login',{login_id,password:new_password});
    await api('reset-fresh',{},'POST',409);await clear(api,new_password);assert.equal((await get()).items.length,0);
  });
  await t.test('PWA assets, offline idempotent sync and item exchange accounting',async()=>{
    for (const [asset, type] of [['manifest.webmanifest','application/manifest+json'],['icon.svg','image/svg+xml'],['sw.js','application/javascript'],['features.js','application/javascript']]) {
      const r = await fetch(base + '/' + asset);
      assert.equal(r.status, 200, asset);
      assert.ok((r.headers.get('content-type') || '').includes(type), asset + ' mime');
      const txt = await r.text();
      assert.ok(txt.length > 40, asset + ' non-empty');
    }
    const created = (await api('items',{items:[
      {title:'Jacket A',category:'Winter Jackets',asking_price:1800,cost_price:800,qty:1},
      {title:'Blanket B',category:'Mink Blankets',asking_price:3000,cost_price:1300,qty:1}
    ]})).items;
    const origSale = (await api('sales',{items:[{item_id:created[0].id,qty:1,asking_price:1800,sold_price:1800}],payment_method:'CASH',cash_tendered:1800})).sale;
    await api('sales/'+origSale.id+'/return-item',{sale_item_id:origSale.items[0].id,return_qty:1,expected_count:1});
    assert.equal((await get()).items.find(i=>i.id===created[0].id).qty_available,1);

    const offlineReqId = randomUUID();
    const exPayload = {
      request_id: offlineReqId,
      items:[{item_id:created[1].id,qty:1,asking_price:3000,sold_price:3000}],
      payment_method:'CASH',
      cash_tendered:3000,
      notes:`EXCHANGE|${origSale.receipt_no}|${created[0].sku}|1800`
    };
    const synced1 = (await api('sales',exPayload)).sale;
    const synced2 = await api('sales',exPayload);
    assert.equal(synced2.replayed,true);
    assert.equal(synced1.id,synced2.sale.id);
    assert.ok(synced1.notes.startsWith('EXCHANGE|'));
    const audit = (await api('audit?period=daily')).report;
    assert.equal(audit.pnl.net_sales_revenue,3000);
    assert.equal(audit.pnl.pure_net_profit,1700);
  });
});

test('Render refuses to start without a configured database',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retail-config-'));
  try {
    const service=spawn(process.execPath,['server.js'],{cwd:__dirname,env:{...process.env,DATA_DIR:dir,POS_DATABASE_URL:'',RENDER:'true',PORT:'0'},stdio:'ignore'});
    const [code]=await once(service,'exit');
    assert.equal(code,1);
    assert.deepEqual(fs.readdirSync(dir),[]);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('Capacity alerts begin at each threshold',()=>{
  const {warning}=require('./storage');
  assert.deepEqual([69,70,84,85,94,95,101].map(x=>warning(x,100)),[0,70,70,85,85,95,95]);
});
