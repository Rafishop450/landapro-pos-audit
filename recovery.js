'use strict';
const Recovery=(()=>{
  let storage,proof,op,poll,defer,watch=0,session=0,busy=false;
  const owner=()=>State.authenticated && State.user?.role==='OWNER' && !isRestrictedView();
  const show=(id,yes)=>$(id).hidden=!yes;
  const text=(id,value)=>$(id).textContent=value;
  const bytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';
  const clearMessage=()=>{text('archive-message','');$('archive-message').className='';};
  function message(value,failed=false) {
    text('archive-message',value);
    $('archive-message').className=failed?'failed':'';
  }
  function storageView(x) {
    const {used,limit,level,media,recovery,records,last,due}=x;
    const pct=limit?Math.floor(used*1000/limit)/10:0;
    const danger=level===95;
    $('archive-panel').dataset.alert=level;
    text('storage-percent',limit?pct+'% used':'Local usage');
    text('capacity-info',limit?bytes(Math.max(0,limit-used))+' free':bytes(used)+' used');
    $('capacity-fill').style.width=Math.min(100,pct)+'%';
    text('capacity-note',limit?'About '+bytes(used)+' of '+bytes(limit)+' allocated across all shops. Freed space may be reused before the meter falls.':'Includes database overhead. No shared limit reported.');
    const alert=danger?'Back up now. If saves fail, pause sales. Clearing this shop may not free enough shared storage.':level===85?'Back up now and review unused photos before the database fills.':level?'Plan a backup and review storage soon.':'';
    const large=media.bytes>55*1048576 || records+media.bytes>60*1048576 || danger;
    text('capacity-alert',[alert,large?'Automatic database copies may be paused. Use the full .pos backup.':''].filter(Boolean).join(' '));show('capacity-alert',level||large);
    text('storage-shop',shopLabel());
    text('storage-estimate','≈ '+bytes(records+media.bytes+recovery));
    text('record-size',bytes(records)); text('photo-count','Photos ('+media.count+')');
    text('photo-size',bytes(media.bytes));text('snapshot-size',bytes(recovery));
    text('unused-note',media.unused?media.unused+' unused · '+bytes(media.reclaim):'No unused photos');
    $('cleanup-photos').disabled=!media.unused || busy;
    text('last-verified',(due?'Monthly backup due · ':'')+(last?'Last verified '+last:'No verified backup yet'));
    $('last-verified').classList.toggle('due',due);
    show('capacity-banner',level || due || large);
    text('capacity-banner',level?'Shared storage · '+pct+'% used. '+alert+' Open backups →':due?'Monthly shop backup due. Download and verify a copy →':large?'Large shop · Use a full .pos backup for all records →':'');
  }
  async function refresh(){
    if(!owner())return;
    const seq=++watch;
    show('archive-panel',true);
    $('download-archive').href='/api/archive/download?account='+State.user.id;
    try{
      const x=await api('/api/archive/storage');
      if(seq!==watch || !owner())return;
      storage=x;storageView(x);
    }catch(e){
      if(seq===watch && owner()){
        storage=null;
        $('cleanup-photos').disabled=true;
        text('capacity-info','Usage unavailable');
        text('storage-percent','—');
        text('capacity-note','Refresh to try again. You can still download a backup.');
      }
    }
  }
  function onChange(first) {
    if(!owner())return;
    if(!poll)poll=setInterval(()=>{if(!document.hidden && owner())refresh();},60000);
    clearTimeout(defer);
    if(first)refresh();
    else defer=setTimeout(refresh,900);
  }
  function canSelect() {
    return !!(proof?.matches && !proof.canRestore && owner());
  }
  function selectionState(){
    const checkbox=$('select-all-records');
    checkbox.disabled=busy || !canSelect();
    const hint=!proof?'Download and verify a current .pos backup to unlock selection. Your saved files stay on your device.':
      proof.canRestore?'This shop has no stock or transactions to delete.':
      !proof.matches?'This file differs from the current shop. Download and verify a fresh backup.':
      checkbox.checked?'All record groups for '+shopLabel()+' are selected. No records have been deleted yet.':
      'Backup verified. Select all to review deletion for '+shopLabel()+' only. Your .pos files stay on your device.';
    text('selection-help',hint);
  }
  function listSelected(){
    const c=proof.totals;
    const groups=[
      [c.items,'products'],[c.media_files,'photos'],[c.lots,'stock lots'],
      [c.sales,'receipts'],[c.sale_items,'receipt lines'],[c.sale_returns,'returns'],
      [c.customers,'customers'],[c.khata_transactions,'ledger entries'],
      [c.expenses,'expenses'],[c.day_closures,'day closes'],[c.audit_logs,'activity entries'],
      [c.checkout_requests,'checkout references']
    ];
    const labels=groups.filter(([n])=>n>0).map(([n,label])=>n.toLocaleString()+' '+label);
    if(storage?.recovery)labels.push('Recovery copy');
    $('selected-groups').replaceChildren(...labels.map(label=>{
      const li=document.createElement('li');li.textContent=label;return li;
    }));
    show('selected-groups',true);
  }
  function closeForm(){
    $('select-all-records').checked=false;
    $('selected-groups').replaceChildren();show('selected-groups',false);
    selectionState();
    $('confirm-archive').reset();show('confirm-archive',false);
    text('archive-error','');op=null;
    show('archive-actions',true);
    $('archive-submit').disabled=true;
  }
  function closeReview(){
    proof=null;closeForm();show('archive-review',false);
    for(const id of ['review-title','review-detail','review-totals'])text(id,'');
  }
  function lock(value){
    busy=value;selectionState();
    for(const id of ['check-archive','cancel-archive','abort-action'])$(id).disabled=value;
    $('cleanup-photos').disabled=busy||!storage?.media.unused;
    show('file-progress',false);
  }
  function reset(){
    session++;watch++;clearTimeout(defer);clearInterval(poll);poll=null;storage=null;
    closeReview();lock(false);clearMessage();
    show('archive-panel',false);show('capacity-banner',false);
    $('download-archive').removeAttribute('href');
    for(const id of ['storage-shop','storage-estimate','photo-size','record-size','photo-count','snapshot-size','capacity-note','last-verified','capacity-alert','unused-note','capacity-banner','storage-percent','capacity-info','confirm-explain'])text(id,'');
    $('capacity-fill').style.width='0';
  }
  function review(info){
    proof=info;
    const c=info.totals;
    text('review-title',info.shop+' · '+info.at);
    text('review-totals',c.items+' products · '+c.sales+' receipts · '+c.sale_returns+' returns · '+c.customers+' customers · '+c.khata_transactions+' ledger entries · '+c.lots+' lots · '+c.expenses+' expenses · '+c.day_closures+' day closes · '+c.media_files+' photos');
    text('review-detail',info.matches?'Verified against current records. Keep a second copy in a private location. You can close this panel and keep trading.':info.canRestore?'File integrity checked. You can restore into this empty shop.':'This file differs from the shop’s current records. To start fresh, download and verify a new backup. Restoring requires an empty shop.');
    selectionState();
    show('recover-file',info.canRestore&&!info.matches);
    show('archive-review',true);
    $(canSelect()?'delete-panel':'archive-review').scrollIntoView({block:'start'});
  }
  async function verify(file){
    if(!file || !owner() || busy)return;
    closeReview();lock(true);
    const current=session, scope=workspaceScope();
    try {
      if(!/\.pos$/i.test(file.name))throw new Error('Select the full .pos file. Older .json files use Restore Backup below.');
      message('Preparing verification…');
      const {ticket,part}=await api('/api/archive/begin','POST',{bytes:file.size});
      if(current!==session)return;
      const bar=$('file-progress');bar.value=0;show('file-progress',true);
      for(let offset=0;offset<file.size;offset+=part){
        const r=await fetch('/api/archive/part',{method:'POST',body:file.slice(offset,offset+part),
          headers:{'X-POS-Workspace':scope,'X-Archive-Ticket':ticket,'X-Archive-Offset':String(offset)}});
        if(current!==session)return;
        const result=await r.json();
        if(!r.ok)throw new Error(result.error||'Upload interrupted. Choose the file again.');
        bar.value=Math.round(100*result.offset/file.size);
        message('Uploading for verification · '+bar.value+'%');
      }
      message('Comparing with the latest records…');
      const info=await api('/api/archive/verify','POST',{ticket});
      if(current!==session)return;
      message('File checked. Review below within 10 minutes.');
      review({ticket,...info});refresh();
    } catch(e){if(current===session)message(e.message,true);}
    finally{if(current===session)lock(false);}
  }
  function openForm(next){
    if(!proof||!owner()||busy)return;
    closeForm();op=next;
    const clear=op==='clear';
    if(clear){
      if(!canSelect()){closeForm();return;}
      $('select-all-records').checked=true;
      listSelected();selectionState();
    }
    text('confirm-heading',clear?'Delete all selected shop records?':'Restore into this shop');
    text('confirm-explain',clear?'This permanently clears '+shopLabel()+'’s stock, photos, sales, returns, customer and supplier balances, lots, expenses, day closes, activity history and recovery copy. Opening cash resets to zero. Staff, other settings and categories stay. Save outstanding balances separately before starting fresh.':'This loads records, profile, categories and settings from the selected backup into '+shopLabel()+'. It keeps your logins and PIN. Separate periods cannot be merged.');
    text('consent-label',clear?'I have saved a second copy and understand that all balances, stock and opening cash will start at zero.':'I want to restore this file and its settings into this shop.');
    text('confirm-instruction','Type '+op.toUpperCase());
    text('archive-submit',clear?'Delete selected records':'Restore this backup');
    $('archive-submit').className=clear?'btn btn-danger':'btn btn-primary';
    show('archive-actions',false);show('confirm-archive',true);
    $('confirm-archive').scrollIntoView({block:'nearest'});
  }
  function validate(){
    const missingSelection=op==='clear'&&(!canSelect()||!$('select-all-records').checked);
    $('archive-submit').disabled=busy||missingSelection||!op||!$('archive-consent').checked||!$('archive-pass').value||$('archive-word').value!==op.toUpperCase();
  }
  async function submit(e){
    e.preventDefault();validate();
    if($('archive-submit').disabled||!owner()||!proof)return;
    if(State.cart.length||State.heldCarts.length||State.snapQueue?.length || State.settingsEdited){
      text('archive-error','Finish open sales, pending stock and unsaved settings first. Then download a fresh backup if records changed.');return;
    }
    const cmd=op,scope=workspaceScope();
    lock(true);validate();text('archive-error','Checking the shop and confirming the save…');
    try{
      await api('/api/archive/'+cmd,'POST',{ticket:proof.ticket,selection:cmd==='clear'?'all-shop-records':undefined,password:$('archive-pass').value,confirm:$('archive-word').value,accept:$('archive-consent').checked});
      if(scope!==workspaceScope())return;
      closeReview();folder=null;clearTimeout(timer);State.heldCarts=[];restoreDraft();saveDraft();
      State.settingsEdited=false;
      message(cmd==='clear'?'This shop’s records were deleted. Keep the backup. Refresh usage before resuming sales.':'Shop restored from your file.');
      showToast(cmd==='clear'?'Shop cleared after verification.':'Shop restored.');
      await loadBootstrap();refresh();
    }catch(err){if(scope===workspaceScope()){text('archive-error',err.message);message(err.message,true);}}
    finally{if(scope===workspaceScope()){ $('archive-pass').value='';lock(false);validate(); }}
  }
  function bind(){
    $('storage-refresh').onclick=refresh;
    $('capacity-banner').onclick=()=>openTask('copy');
    $('download-archive').onclick=e=>{
      if(!owner()||busy){e.preventDefault();return;}
      closeReview();message('Wait for the download to finish, then choose that file to verify it. Nothing has been cleared.');
    };
    $('check-archive').onclick=()=>$('archive-file').click();
    $('archive-file').onchange=e=>{const f=e.target.files[0];e.target.value='';verify(f);};
    $('cancel-archive').onclick=()=>{
      if(proof)api('/api/archive/cancel','POST',{ticket:proof.ticket}).catch(()=>{});
      closeReview();clearMessage();
    };
    $('select-all-records').onchange=e=>{
      if(busy)return;
      if(e.target.checked && canSelect())openForm('clear');
      else closeForm();
    };
    $('recover-file').onclick=()=>openForm('restore');
    $('abort-action').onclick=closeForm;
    $('confirm-archive').oninput=validate;
    $('confirm-archive').onsubmit=submit;
    $('cleanup-photos').onclick=async()=>{
      const p=storage?.media;
      if(!owner()||busy||!p?.unused||!confirm('Remove '+p.unused+' unused photos ('+bytes(p.reclaim)+') from '+shopLabel()+'? Photos on products, archived stock and receipts are kept. This cannot be undone without a backup.'))return;
      closeReview();lock(true);
      try{
        const out=await api('/api/archive/cleanup','POST',{preview:p.preview});
        message('Removed '+out.removed+' unused photos. Space can be reused as the database catches up.');
      }catch(e){message(e.message,true);}
      finally{lock(false);refresh();}
    };
  }
  return {bind,onChange,refresh,reset};
})();
