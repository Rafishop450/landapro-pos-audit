'use strict';
const $ = id => document.getElementById(id);
const cents = v => Math.round((Number(v)+Number.EPSILON)*100)/100;
const lowItem = it => it.status==='available' && it.qty_available>0 && it.qty_available<=Number(State.settings.low_stock_threshold||2);
const agedItem = it => it.status==='available' && it.qty_available>0 && (Date.parse(State.today)-Date.parse(it.created_at.slice(0,10)))/86400000 >= 15;
const saleFields=['cart-bill-discount','cart-customer-select','cart-cust-name','cart-cust-phone','cash-tendered-input','digital-ref-input','split-cash-input','split-digital-input','split-channel'];
let draftKey, folder, timer, saving=false, queued=false;
function syncState(msg){
  $('net-live-dot').style.background=msg==='Live'?'#10b981':'#da8231';
  $('net-status-text').textContent=msg;
}
function startRetailSession(){
  syncState('Connecting');
  const user=State.user;
  draftKey='retail:draft:'+workspaceScope();
  let saved;
  try { saved=JSON.parse(sessionStorage.getItem(draftKey)); } catch {}
  State.heldCarts=saved?.held||[];
  State.settingsEdited=false;
  restoreDraft(saved?.current);
  $('storage-warning').hidden=!State.temporaryStorage;
  for(const id of ['btn-restore-backup','btn-open-add-staff']) $(id).hidden=user.role!=='OWNER';
  if(saved?.current?.cart?.length)showToast('Restored your unfinished sale. Check the quantities before payment.');
  window.OfflineQueue?.renderOfflineQueueBadge();
  setTimeout(()=>window.OfflineQueue?.flushOfflineQueue(), 900);
}
function endRetailSession(){
  State.activeExchange=null;
  window.ExchangeFlow?.updateExchangeBanner();
  Recovery.reset();
  if(draftKey)sessionStorage.removeItem(draftKey);
  draftKey=null; folder=null; queued=false; clearTimeout(timer);
  $('daily-hub').replaceChildren();
  State.staffLocked=false;
  State.currentAuditPeriod='daily'; State.currentAuditData=null;
  $('sales-search-input').value='';
  $('khata-modal-body').replaceChildren();
  State.request=null;
  State.posCategory=State.posColor='ALL'; State.posLotId=State.posPriceRange='all'; State.posSearch='';
  $('pos-search').value=$('customer-filter').value=''; $('only-due').checked=false;
  $('pos-price-filter').value='all';
  if(State.cameraStream)stopCamera();
  $('auto-copy').textContent='Choose backup folder';
  if(window.showDirectoryPicker)$('copy-status').textContent='Choose a private folder to start a new backup session.';
  window.OfflineQueue?.renderOfflineQueueBadge();
}
function draft(){
  return {cart:State.cart,fields:Object.fromEntries(saleFields.map(id=>[id,$(id).value])),method:State.payMethod,request:State.request,total:computeCartMath().grandTotal};
}
function saveDraft(){
  if(!State.authenticated || !draftKey || State.loadingDraft)return;
  try {sessionStorage.setItem(draftKey,JSON.stringify({current:draft(),held:State.heldCarts}));}
  catch { sessionStorage.removeItem(draftKey); if(!State.quotaWarned) showToast('This draft is too large to recover on reload. Keep this tab open.','#d97706'); State.quotaWarned=true; }
}
function restoreDraft(d){
  State.loadingDraft=true;
  State.cart=d?.cart||[];State.request=d?.request||null;
  for (const k of saleFields) $(k).value=d?.fields?.[k]??(['cart-bill-discount','split-cash-input','split-digital-input'].includes(k)?'0':'');
  $('walkin-inputs-row').style.display=$('cart-customer-select').value?'none':'grid';
  $('held-count').textContent=State.heldCarts.length;
  $('btn-resume-cart').style.display=State.heldCarts.length?'inline-flex':'none';
  const pay=Array.from(document.querySelectorAll('[data-pay]')).find(el=>el.dataset.pay===(d?.method||'CASH'));
  pay.click();
  State.loadingDraft=false;
  renderPosGrid();renderCart(); saveDraft();
}
function holdDraft(){
  if(!State.cart.length)return showToast('Choose items to hold.','#d97706');
  State.heldCarts.push(draft());restoreDraft();closeMobileCartSheet();showToast('Sale held in this tab.');
}
function chooseDraft(){
  if(!State.heldCarts.length)return;
  $('khata-modal-title').textContent='Held sales';
  const area=$('khata-modal-body');
  area.innerHTML='<p class="fine">Selecting a sale puts your current basket on hold. Signing out clears the drafts on this tab.</p>';
  State.heldCarts.forEach((d,i)=>{
    const b=document.createElement('button');
    b.className='work-row';
    const customer=State.customers.find(c=>String(c.id)===d.fields['cart-customer-select']);
    b.textContent=(customer?.name||d.fields['cart-cust-name']||d.cart[0]?.title||'Sale')+' · '+money(d.total);
    b.onclick=()=>{
      State.heldCarts.splice(i,1);
      if(State.cart.length)State.heldCarts.push(draft());
      restoreDraft(d);closeModal('modal-khata');
      if(innerWidth<=860)openMobileCartSheet();
    };
    area.append(b);
  });
  openModal('modal-khata');
}
async function checkoutReference(payload){
  const bytes=new TextEncoder().encode(JSON.stringify(payload));
  if (!crypto.subtle) {
    const body=JSON.stringify(payload);
    if(State.request?.body!==body)State.request={body,id:Array.from(crypto.getRandomValues(new Uint8Array(16))).join('')};
  } else {
    const body=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('-');
    if(State.request?.body!==body) State.request={body,id:crypto.randomUUID()};
  }
  saveDraft();
  return State.request.id;
}
function paymentStatus(m){
  const value=id=>Number($(id).value||0);
  const cash=value('split-cash-input'), digital=value('split-digital-input');
  const left=cents(m.grandTotal-cash-digital);
  const split=['UDHAAR','SPLIT'].includes(State.payMethod);
  let err='',info='';
  if (!State.cart.length)err='';
  else if (State.cart.some(c=>c.item_id&&!State.items.some(i=>i.id===c.item_id&&i.qty_available>=c.qty&&i.asking_price===c.asking_price&&i.status==='available')))err='Stock or price changed. Remove the affected item and scan it again.';
  else if(value('cart-bill-discount')>m.soldSub||value('cart-bill-discount')<0)err='Check the bill discount.';
  else if(State.payMethod==='CASH' && $('cash-tendered-input').value!=='' && value('cash-tendered-input')<m.grandTotal)err='Still due '+money(m.grandTotal-value('cash-tendered-input'));
  else if(split){
    if (cash<0||digital<0||left<0)err='Check payment amounts. They exceed the bill or are negative.';
    else if (State.payMethod==='SPLIT'&&left>0)err='Still due '+money(left)+'. Use Udhaar for credit.';
    else if (digital>0&&!$('split-channel').value)err='Select the digital channel.';
    else if (left>0&&!$('cart-customer-select').value&&!$('cart-cust-name').value.trim())err='Choose a customer or enter a name for credit.';
    else info=left?'Udhaar balance '+money(left):'Paid in full';
  }
  if (!err && !navigator.onLine && m.totalQty > 0) {
    info = 'Offline mode — Slip will print now & auto-sync when internet reconnects.';
  }
  window.ExchangeFlow?.updateExchangeBanner();
  $('payment-note').hidden=!(err||info);
  $('payment-note').textContent=err||info;
  $('payment-note').classList.toggle('bad',!!err);
  $('btn-complete-sale').disabled=!!(err||State.busy||!m.totalQty);
  return err;
}
async function processReturn(id,count,line){
  if(State.returning||!confirm((line?'Return one item':'Refund all remaining items')+' and restock? Credit is reduced first, followed by cash and digital payments. This records the refund only.'))return;
  State.returning=true;
  try {
    const r=await api('/api/sales/'+id+(line?'/return-item':'/refund'),'POST',line?{sale_item_id:line,return_qty:1,expected_count:count}:{restock:true,expected_count:count});
    const f=r.refund;
    $('khata-modal-title').textContent='Return recorded';
    $('khata-modal-body').innerHTML=`<p class="fine">Return money to the customer separately. No funds have been sent.</p>
      <div class="work-row">Cash <strong>${money(f.cash)}</strong></div><div class="work-row">Digital <strong>${money(f.digital)}</strong></div>
      <div class="work-row">Credit reduced <strong>${money(f.credit)}</strong></div>`;
    await loadBootstrap();
  } catch(err){showToast(err.message,'#ef4444');} finally {State.returning=false;}
}
function renderToday(){
  if(isRestrictedView()||!State.todayAudit){$('daily-hub').replaceChildren();return;}
  const a=State.todayAudit,p=a.pnl,d=a.payments_and_drawer,t=Number(State.settings.daily_sales_target||0);
  const pct=t>0?Math.round(100*p.net_sales_revenue/t):0;
  const low=State.items.filter(lowItem),old=State.items.filter(agedItem);
  const users=State.customers.filter(c=>c.credit_balance>0);
  const today=new Date(State.today+'T12:00:00');
  const days=Array.from({length:7},(_,i)=>{
    const dt=new Date(today);dt.setDate(today.getDate()-6+i);
    const key=[dt.getFullYear(),String(dt.getMonth()+1).padStart(2,'0'),String(dt.getDate()).padStart(2,'0')].join('-');
    return {key,label:dt.toLocaleDateString('en',{weekday:'short'}),n:State.week.find(w=>w.day===key)?.revenue||0};
  });
  const peak=Math.max(1,...days.map(d=>d.n));
  const due=d.total_udhaar_receivable_all_time, payable=d.total_supplier_payable_all_time;
  const link=(ico,label,detail,key)=>`<button class="work-row" data-open="${key}"><span class="glyph">${icon(ico,18)}</span><span>${label}<small>${detail}</small></span><b>›</b></button>`;
  const widget=(ico,label,amount,hint,key)=>`<button class="widget panel" data-open="${key}"><span>${icon(ico,16)} ${label}</span><strong>${amount}</strong><small>${hint}</small></button>`;
  $('daily-hub').innerHTML=`<div class="hub-title"><div><small>${today.toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</small><h1>Shop overview</h1></div>
    <div><button data-open="snap" class="btn btn-ghost">${icon('camera')} Add stock</button><button data-open="pos" class="btn btn-success">${icon('plus')} New sale</button></div></div>
    <div class="widgets">${widget('receipt','Sales today',money(p.net_sales_revenue),p.transactions_count+' receipts · '+p.items_sold_count+' units','operations')}
    ${widget('trendUp','Net profit',money(p.pure_net_profit),money(p.total_expenses)+' in expenses','audit')}
    ${widget('cash','Expected cash',money(d.expected_cash_in_drawer),'Includes opening float','close')}
    ${widget('book','Udhaar due',money(due),users.length+' customers with balances','due')}</div>
    <div class="hub-grid"><div class="week-card"><div class="week-heading"><div><span>Sales · last 7 days</span><strong>${money(days.reduce((acc,day)=>acc+day.n,0))}</strong></div><button class="btn" data-open="weekly">View report</button></div>
    <div class="week-bars">${days.some(d=>d.n)?'':'<span class="chart-help">Open a day below to review its report</span>'}${days.map((day,i)=>`<button class="day-bar" data-day="${day.key}" title="${day.key} · ${money(day.n)}"><span>${day.n?Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(day.n):'–'}</span><i style="height:${Math.max(2,Math.round(98*day.n/peak))}px"></i><b>${i===6?'Today':day.label}</b></button>`).join('')}</div>
    <div class="goal-line">${t>0?'Daily goal · '+money(t):'Set your daily goal in Settings'} <b>${t>0?pct+'%':''}</b></div><div class="meter"><i style="width:${Math.min(100,Math.max(0,pct))}%"></i></div></div>
    <div class="panel tasks"><h2>Daily checks</h2>
    ${link('bale','Low stock',low.length+' items at '+(Number(State.settings.low_stock_threshold)||2)+' units or fewer','low')}
    ${link('tags','Aging stock',old.length+' items on the rack for 15+ days','aging')}
    ${link('wallet','Supplier balances',money(payable)+' outstanding','lots')}
    ${link('lock','Cash drawer',State.closedToday?'Close recorded · Review report':'Count and close the day',State.closedToday?'audit':'close')}</div></div>
    <div class="hub-grid"><div class="panel recent"><div class="panel-header"><h2>Recent receipts</h2><button data-open="operations" class="btn btn-ghost">View all</button></div>
    ${State.recentSales.slice(0,4).map(s=>`<button class="work-row" data-slip="${s.id}"><span>${esc(s.receipt_no)}<small>${esc(s.customer_name)} · ${esc(s.created_at.slice(0,16))}</small></span><small>${esc(s.status==='COMPLETED'?s.payment_method:s.status)}</small><strong>${money(s.grand_total)}</strong></button>`).join('')||'<p class="fine">Your first completed sale will appear here.</p>'}</div>
    <div class="panel tasks"><h2>Shop records</h2>${link('shield',State.temporaryStorage?'Temporary storage':'Backups',folder?'Folder backup active':State.temporaryStorage?'Records can disappear on restart. Save a copy.':State.user.role==='OWNER'?'Check storage or download a full backup.':'Choose a folder or export a copy.','copy')}
    ${link('whatsapp','Owner audit digest','Send closing profit & discount report via WhatsApp or email','digest')}
    ${link('download','Stock report','Export stock and price details to CSV','csv')}</div></div>`;
}
function openTask(key,day){
  if(key==='digest') return window.OwnerDigest?.openOwnerAuditDigest();
  if(key==='low'||key==='aging'||key==='csv'){
    switchTab('inventory');$('inv-status-filter').value=key==='csv'?'all':key;
    $('inv-search').value=''; renderInventoryTable(); if(key==='csv')exportStock();
  } else if(key==='due'||key==='operations'){
    switchTab('operations');$('only-due').checked=key==='due';$('customer-filter').value='';renderOperationsTab();
    if(key==='due')$('customer-filter').scrollIntoView({block:'center'});
  } else if(key==='copy'){
    switchTab('settings');$(State.user.role==='OWNER'?'archive-panel':'backup-panel').scrollIntoView({block:'start'});
  } else if(key==='close') $('btn-open-day-close').click();
  else if(day||key==='weekly'){
    State.currentAuditPeriod=day?'custom':'weekly';
    if(day){$('audit-custom-start').value=day;$('audit-custom-end').value=day;}
    switchTab('audit');
  } else switchTab(key);
}
function shopFileName(label) {
  const slug=String(label||'').normalize('NFC').replace(/[^\p{L}\p{N}\p{M}_-]+/gu,'-').replace(/^-+|-+$/g,'');
  return Array.from(slug).slice(0,60).join('') || 'shop-'+(State.shop?.id||'export');
}
function csvCell(value){
  const txt=String(value??'');
  const prefix=typeof value==='string' && /^\s*[=+@-]/.test(txt) ? "'" : '';
  return '"'+prefix+txt.replaceAll('"','""')+'"';
}
function exportStock(){
  const keys=['shop_name','sku','title','category','rack_location','qty_available','asking_price',...isRestrictedView()?[]:['cost_price'],'status'];
  const csv=[keys,...State.exportRows.map(row=>keys.map(k=>k==='shop_name'?shopLabel():row[k]))].map(row=>row.map(csvCell).join(',')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
  a.download=shopFileName(shopLabel())+'-stock-'+State.today+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
function copySoon(){
  if(!folder||!State.authenticated||!['OWNER','MANAGER'].includes(State.user?.role))return;
  clearTimeout(timer);
  timer=setTimeout(writeCopy,1300);
}
async function writeCopy(){
  if(!folder||!State.authenticated||!['OWNER','MANAGER'].includes(State.user?.role))return;
  if(saving){queued=true;return;}
  saving=true;
  const destination=folder;
  try{
    if(State.user?.role==='OWNER'){
      const scope=workspaceScope();
      const r=await fetch('/api/archive/download?account='+State.user.id,{cache:'no-store',headers:{'X-POS-Workspace':scope}});
      if(!r.ok || !r.body || !r.headers.get('content-disposition')?.includes('.pos'))throw new Error('Export failed');
      if(destination!==folder || scope!==workspaceScope()){await r.body.cancel();return;}
      const name=shopFileName(shopLabel())+'-backup-'+State.today+'-'+State.copySession+'.pos';
      const file=await destination.getFileHandle(name,{create:true});
      const out=await file.createWritable();
      if(destination!==folder || scope!==workspaceScope()){await out.abort();return;}
      await r.body.pipeTo(out);
      if(destination===folder && scope===workspaceScope())$('copy-status').textContent='Full copy saved at '+new Date().toLocaleTimeString()+'. Verify the .pos file before clearing. Keep this tab open.';
      return;
    }
    const snap=await api('/api/backup');
    if(!snap.exported_at||snap.workspace_key!==State.shop?.workspace_key||destination!==folder)return;
    const name=shopFileName(snap.settings.shop_name)+'-backup-'+snap.exported_at.slice(0,10)+'-'+State.copySession+'.json';
    const file=await destination.getFileHandle(name,{create:true});
    const out=await file.createWritable();await out.write(JSON.stringify(snap));await out.close();
    $('copy-status').textContent='Saved '+snap.exported_at+' · '+snap.sales.length+' receipts · '+snap.items.length+' items. Keep this tab open.';
  }catch(e){
    folder=null;$('copy-status').textContent='Backup stopped. Export a copy manually or choose a folder again.';
    $('auto-copy').textContent='Choose backup folder';renderToday();
    showToast('Automatic backup stopped. Check Settings.','#c44');
  }finally{saving=false;if(queued){queued=false;copySoon();}}
}
function showDailyCopy(savedAt){
  $('download-daily').hidden=!savedAt;
  $('daily-copy-status').textContent=savedAt ? 'Recovery copy saved '+savedAt : 'No recovery copy yet. Export a backup for the latest records.';
}
function bindRetailControls(){
  $('daily-hub').onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.slip)return viewAndReprintSale(Number(b.dataset.slip));
    openTask(b.dataset.open,b.dataset.day);
  };
  for(const id of saleFields)for(const ev of ['input','change'])$(id).addEventListener(ev,updateCartTotals);
  $('split-fill').onclick=()=>{
    $('split-digital-input').value=Math.max(0,cents(computeCartMath().grandTotal-Number($('split-cash-input').value)));
    updateCartTotals();
  };
  $('form-settings').addEventListener('input',()=>State.settingsEdited=true);
  $('customer-filter').oninput=renderOperationsTab;$('only-due').onchange=renderOperationsTab;
  $('download-stock').onclick=exportStock;
  $('download-daily').onclick=()=>exportCopy(true);
  document.querySelector('a[href="/api/backup"]').addEventListener('click',e=>{
    e.preventDefault();
    exportCopy(false);
  });
  async function exportCopy(daily){
    try {
      const snap=await api(daily?'/api/backup?copy=daily':'/api/backup');
      if(snap.workspace_key!==State.shop?.workspace_key) return;
      const a=document.createElement('a');
      a.download=shopFileName(snap.settings.shop_name)+(daily?'-recovery-':'-backup-')+snap.exported_at.slice(0,10)+'.json';
      a.href=URL.createObjectURL(new Blob([JSON.stringify(snap)],{type:'application/json'}));
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    } catch(err) { showToast(err.message,'#bc3d34'); }
  }
  if(!window.showDirectoryPicker){
    $('auto-copy').hidden=true;
    $('copy-status').textContent='This browser supports manual exports. For folder backups, use desktop Chromium over HTTPS.';
  }
  $('auto-copy').onclick=async()=>{
    if(folder){folder=null;$('auto-copy').textContent='Choose backup folder';$('copy-status').textContent='Automatic backup stopped.';renderToday();return;}
    try{
      const selected=await window.showDirectoryPicker({mode:'readwrite'});
      if(!State.authenticated||isRestrictedView())return;
      folder=selected;
      State.copySession=crypto.randomUUID().slice(0,12);
      $('auto-copy').textContent='Stop folder backups';
      await writeCopy();renderToday();
    }catch(e){if(e.name!=='AbortError')showToast('Choose a writable private folder.','#c44');}
  };
  for(const event of ['online','offline'])window.addEventListener(event,()=>paymentStatus(computeCartMath()));
  window.addEventListener('unhandledrejection',event=>{if(event.reason?.message)showToast(event.reason.message,'#bf493b');});
  window.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    const m=Array.from(document.querySelectorAll('.modal-backdrop.open')).pop();
    if(m)closeModal(m.id);else closeMobileCartSheet();
    if(State.cameraStream)stopCamera();
  });
  setInterval(()=>{
    if(!State.authenticated||document.hidden)return;
    const dt=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Karachi'});
    if(State.today!==dt)loadBootstrap();
  },60000);
  for(const el of document.querySelectorAll('input[placeholder],select[title],button[title]')){
    if(!el.labels?.length&&!el.hasAttribute('aria-label'))el.setAttribute('aria-label',el.placeholder||el.title);
  }
  document.querySelectorAll('.modal-backdrop button[onclick^="closeModal"]').forEach(b=>b.setAttribute('aria-label','Close'));
}
