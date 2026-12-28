// ============================================================================
// Retail POS 4.3.1
// ============================================================================

const State = {
  authenticated: false,
  user: null,
  shop: null,
  settings: {},
  categories: [],
  staff: [],
  lanUrls: [],
  items: [],
  lots: [],
  customers: [],
  recentSales: [],
  expenses: [],
  todayAudit: null,
  currentAuditData: null,
  currentAuditPeriod: 'daily',

  theme: 'light',
  soundEnabled: true,
  staffLocked: false,

  customCatTargetSelectId: null,
  customCatSelectedIcon: 'blanket',
  qlMode: 'piece',

  posCategory: 'ALL',
  posColor: 'ALL',
  posPriceRange: 'all',
  posLotId: 'all',
  posSearch: '',
  cart: [],
  heldCarts: [],
  payMethod: 'CASH',

  snapQueue: [],
  cameraStream: null,

  activeSlipMode: 'sale',
  activeSlipSale: null,
  activeSlipItems: null,
  activeSlipReport: null,
  activeSlipClosure: null,
  activeSlipWidth: '58mm',

  selectedTagIds: new Set(),
  sseSource: null
};

function icon(name, size = 16) {
  return window.Icons.svg(name, size);
}

// ============================================================================
// REAL-TIME AMBIENT AURORA CANVAS, 3D PARALLAX, CLOCK & SPOTLIGHT EFFECTS
// ============================================================================
function initRealtimeVisualEngine() {
  // 1. Live Terminal Clock
  const clockEl = document.getElementById('hdr-live-clock');
  const tickClock = () => {
    if (clockEl) {
      const now = new Date();
      clockEl.textContent = now.toLocaleTimeString('en-GB',{timeZone:'Asia/Karachi'});
    }
  };
  tickClock();
  setInterval(tickClock, 1000);

}

function hydrateStaticIcons() {
  const b1 = document.getElementById('brand-logo-icon');
  if (b1) b1.innerHTML = icon('layers', 23);
  const b2 = document.getElementById('auth-brand-icon');
  if (b2) b2.innerHTML = icon('layers', 22);
  const dzHero = document.getElementById('dropzone-hero-icon');
  if (dzHero) dzHero.innerHTML = icon('upload', 28);

  document.querySelectorAll('[data-icon]').forEach((el) => {
    const key = el.getAttribute('data-icon');
    const sz = el.classList.contains('title-icon-box') ? 17 : 15;
    el.innerHTML = icon(key, sz);
  });
}

function shopLabel() {
  return State.shop?.shop_name || State.settings.shop_name || 'Your shop';
}

// A separate scope per account, including on shared checkout computers.
function workspaceScope() {
  return State.shop && State.user
    ? State.shop.workspace_key+'-'+State.user.id : '';
}
function preferencesKey() {
  return 'retail:preferences:' + workspaceScope();
}
function savePreferences() {
  if (!State.authenticated || !State.user) return;
  try {
    localStorage.setItem(preferencesKey(), JSON.stringify({theme:State.theme, sound:State.soundEnabled}));
  } catch {}
}
function publishAccountChange() {
  try { localStorage.setItem('retail:active', workspaceScope() || 'signed-out'); } catch {}
}
function leaveWorkspace() {
  if (!State.authenticated) return;
  State.authenticated=false;
  State.sseSource?.close();
  endRetailSession();
  $('app-shell').style.display='none';
  document.querySelectorAll('.modal-backdrop.open').forEach(m=>m.classList.remove('open'));
  $('thermal-print-mount').replaceChildren();
  $('toast-container').replaceChildren();
  document.title='Retail POS • Shop access';
  // Recreate the document to discard all prior customer records and forms.
  try { sessionStorage.setItem('retail:show-login','1'); } catch {}
  location.reload();
}
window.addEventListener('storage',event=>{
  if(event.key==='retail:active' && State.authenticated && event.newValue!==workspaceScope()) leaveWorkspace();
});
window.addEventListener('pageshow',event=>{
  if(event.persisted && State.authenticated) location.reload();
});

function curSym() {
  return State.settings.currency || State.shop?.currency || 'Rs.';
}

function money(val) {
  const n = cents(val || 0);
  if (n < 0) return `-${curSym()} ${Math.abs(n).toLocaleString()}`;
  return `${curSym()} ${n.toLocaleString()}`;
}

function signedMoney(val) {
  const n = cents(val || 0);
  if (n > 0) return `+${curSym()} ${n.toLocaleString()}`;
  if (n < 0) return `-${curSym()} ${Math.abs(n).toLocaleString()}`;
  return `${curSym()} 0`;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isRestrictedView() {
  return State.staffLocked || State.user?.role === 'CASHIER';
}

function getCategoryMeta(catName) {
  const found = State.categories.find((c) => c.name === catName);
  return found || { name: catName || 'Mixed', icon_key: 'tag', accent_color: '#38bdf8', group_name: 'General' };
}

function showToast(msg, borderColor = '#10b981') {
  if (!State.authenticated && borderColor !== '#10b981') {
    $('login-error').textContent=msg; $('login-error').hidden=false; return;
  }
  const wrap = document.getElementById('toast-container');
  wrap.replaceChildren();
  const el = document.createElement('div');
  el.className = 'toast';
  el.style.borderLeftColor = borderColor;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

window.closeModal = function closeModal(id) {
  document.getElementById(id)?.classList.remove('open');
};

function openModal(id) {
  document.getElementById(id)?.classList.add('open');
}

async function api(url, method = 'GET', body = null) {
  const scope=workspaceScope();
  const opts = { method, headers: scope ? {'X-POS-Workspace':scope} : {}, cache:'no-store' };
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json();
  if (data.code==='ACCOUNT_CHANGED' || (scope && scope!==workspaceScope())) {
    leaveWorkspace();
    throw new Error('Shop changed. Sign in again.');
  }
  if (res.ok && method!=='GET' && !url.startsWith('/api/auth/') && !url.startsWith('/api/archive/')) copySoon();
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    showAuthPortal('login', true);
    throw new Error(data.error || 'Session expired — please sign in again');
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// ============================================================================
// AUTHENTICATION PORTAL (REGISTER WITH SHOP NAME -> LOGIN -> RECOVER)
// ============================================================================
function switchAuthTab(mode) {
  document.querySelectorAll('.auth-tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.authtab === mode);
  });
  document.getElementById('auth-tabs').style.display = mode === 'recover' ? 'none' : 'flex';
  document.getElementById('form-auth-login').style.display = mode === 'login' ? 'flex' : 'none';
  document.getElementById('form-auth-register').style.display = mode === 'register' ? 'flex' : 'none';
  document.getElementById('form-auth-recover').style.display = mode === 'recover' ? 'flex' : 'none';

  $('login-error').hidden=true;
  document.querySelector('.sample-paper').hidden=mode!=='register';
  const h = document.getElementById('auth-heading');
  const sh = document.getElementById('auth-subheading');
  if (mode === 'register') {
    h.textContent = 'Set up your shop';
    sh.textContent = 'Your business name will appear in your workspace and on receipts.';
    setTimeout(() => document.getElementById('reg-shop-name')?.focus(), 50);
  } else if (mode === 'recover') {
    h.textContent = 'Reset Forgotten Password';
    sh.textContent = 'Use the recovery PIN you chose when creating your shop.';
    $('rec-login-id').focus();
  } else {
    h.textContent = 'Welcome back';
    sh.textContent = 'Sign in to open your shop and start selling.';
    setTimeout(() => document.getElementById('login-id')?.focus(), 50);
  }
}

function showAuthPortal(defaultMode = 'login', hasShops = true) {
  if (State.authenticated) return leaveWorkspace();
  State.shop=null;
  State.user=null;
  State.settings={};
  State.authenticated = false;
  closeMobileCartSheet();
  syncMobileCartFab();
  if (State.sseSource) {
    State.sseSource.close();
    State.sseSource = null;
  }
  document.getElementById('app-shell').style.display = 'none';
  document.getElementById('auth-portal').style.display = 'flex';
  document.title = 'Retail POS • Shop access';
  switchAuthTab(hasShops ? defaultMode : 'register');
}

function enterAuthenticatedApp(notify=false) {
  if(notify) publishAccountChange();
  try {
    const preferences=JSON.parse(localStorage.getItem(preferencesKey())||'{}');
    State.theme=preferences.theme==='dark'?'dark':'light';
    State.soundEnabled=preferences.sound!==false;
  } catch {}
  State.authenticated = true;
  State.freshEntry = true;
  document.getElementById('auth-portal').style.display = 'none';
  $('top-shop-name').textContent=shopLabel();
  syncMobileCartFab();
}

function bindAuthPortalControls() {
  document.querySelectorAll('.auth-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchAuthTab(btn.dataset.authtab));
  });

  document.getElementById('link-forgot-pw').addEventListener('click', (e) => {
    e.preventDefault();
    switchAuthTab('recover');
  });

  document.getElementById('btn-back-to-login').addEventListener('click', () => switchAuthTab('login'));

  document.querySelectorAll('.pw-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById(btn.dataset.target);
      if (!inp) return;
      const isPw = inp.type === 'password';
      inp.type = isPw ? 'text' : 'password';
      btn.innerHTML = icon(isPw ? 'eyeOff' : 'eye', 15);
    });
  });

  const updateLiveAuthSlipPreview = () => {
    const sName = document.getElementById('reg-shop-name').value.trim() || 'Your shop';
    const sAddr = document.getElementById('reg-shop-address').value.trim();
    const sPhone = document.getElementById('reg-shop-phone').value.trim();
    const sCur = document.getElementById('reg-currency').value || 'Rs.';
    document.getElementById('preview-slip-shopname').textContent = sName;
    document.getElementById('preview-slip-address').textContent =
      (sAddr || sPhone) ? [sAddr, sPhone].filter(Boolean).join(' • ') : '58MM • 80MM THERMAL';
    document.getElementById('preview-slip-currency').textContent = `${sCur} 3,850`;
  };
  ['reg-shop-name', 'reg-shop-address', 'reg-shop-phone', 'reg-currency'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', updateLiveAuthSlipPreview);
    document.getElementById(id)?.addEventListener('change', updateLiveAuthSlipPreview);
  });

  document.getElementById('reg-password').addEventListener('input', (e) => {
    const val = e.target.value;
    let score = 0;
    if (val.length >= 6) score += 35;
    if (val.length >= 9) score += 25;
    if (/[A-Z]/.test(val) || /[0-9]/.test(val)) score += 20;
    if (/[^A-Za-z0-9]/.test(val)) score += 20;
    const fill = document.getElementById('reg-pw-strength');
    fill.style.width = `${Math.min(100, score)}%`;
    fill.style.backgroundColor = score < 40 ? '#ef4444' : (score < 75 ? '#f59e0b' : '#10b981');
  });

  document.getElementById('form-auth-register').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden=true;
    const shopName = document.getElementById('reg-shop-name').value.trim();
    const pw = document.getElementById('reg-password').value;
    const pw2 = document.getElementById('reg-password-confirm').value;

    if (!shopName) return showToast('Please enter your Shop Name', '#ef4444');
    if (pw !== pw2) return showToast('Passwords do not match', '#ef4444');

    try {
      const res = await api('/api/auth/register', 'POST', {
        shop_name: shopName,
        full_name: document.getElementById('reg-full-name').value.trim(),
        login_id: document.getElementById('reg-login-id').value.trim(),
        password: pw,
        shop_phone: document.getElementById('reg-shop-phone').value.trim(),
        shop_address: document.getElementById('reg-shop-address').value.trim(),
        currency: document.getElementById('reg-currency').value,
        printer_width: document.getElementById('reg-printer-width').value,
        recovery_pin: document.getElementById('reg-recovery-pin').value.trim(),
        load_sample_data: document.getElementById('reg-load-sample').checked
      });
      State.user = res.user;
      State.shop = res.shop;
      e.target.reset();
      updateLiveAuthSlipPreview();
      enterAuthenticatedApp(true);
      await loadBootstrap();
      connectLiveEvents();
      window.PosAudio.play('sale', State.soundEnabled);
      showToast(`Welcome to ${res.shop.shop_name}!`);
    } catch (err) {
      showToast(err.message, '#ef4444');
    }
  });

  document.getElementById('form-auth-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden=true;
    try {
      const res = await api('/api/auth/login', 'POST', {
        login_id: document.getElementById('login-id').value.trim(),
        password: document.getElementById('login-password').value
      });
      document.getElementById('login-password').value = '';
      State.user = res.user;
      State.shop = res.shop;
      State.staffLocked = false;
      enterAuthenticatedApp(true);
      await loadBootstrap();
      connectLiveEvents();
      window.PosAudio.play('scan', State.soundEnabled);
      showToast(`Signed in to ${res.shop.shop_name} as ${res.user.full_name}`);
    } catch (err) {
      showToast(err.message, '#ef4444');
    }
  });

  document.getElementById('form-auth-recover').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/recover', 'POST', {
        login_id: document.getElementById('rec-login-id').value.trim(),
        recovery_pin: document.getElementById('rec-pin').value.trim(),
        new_password: document.getElementById('rec-new-password').value
      });
      document.getElementById('login-id').value = document.getElementById('rec-login-id').value.trim();
      e.target.reset();
      switchAuthTab('login');
      showToast(res.message || 'Password reset! Please sign in.');
    } catch (err) {
      showToast(err.message, '#ef4444');
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    if(State.busy) return;
    if((State.heldCarts.length || State.cart.length) && !confirm('Signing out clears all held and unfinished sales in this tab. Continue?'))return;
    try { await api('/api/auth/logout', 'POST'); }
    catch { showToast('Sign-out failed. Connect and try again.','#ca4036'); return; }
    State.user = null;
    State.shop = null;
    publishAccountChange();
    leaveWorkspace();
  });
}

// ============================================================================
// THEME, AUDIO, ONLINE STATUS & ROLE VISIBILITY
// ============================================================================
function applyThemeAndHeaderIcons() {
  document.documentElement.setAttribute('data-theme', State.theme);
  savePreferences();

  document.getElementById('btn-toggle-theme').innerHTML = State.theme === 'dark' ? icon('sun', 17) : icon('moon', 17);
  document.getElementById('btn-toggle-sound').innerHTML = State.soundEnabled ? icon('volume', 17) : icon('volumeOff', 17);

  const lockBtn = document.getElementById('btn-toggle-lock');
  lockBtn.style.display = State.user?.role === 'CASHIER' ? 'none' : 'inline-flex';
  lockBtn.innerHTML = State.staffLocked ? icon('lock', 17) : icon('unlock', 17);
  lockBtn.classList.toggle('locked', State.staffLocked);

  const restricted = isRestrictedView();
  if(restricted) $('daily-hub').replaceChildren();
  document.querySelectorAll('.owner-only-tab').forEach((t) => {
    t.style.display = restricted ? 'none' : 'inline-flex';
  });
  document.querySelectorAll('.owner-only-kpi').forEach((k) => {
    k.style.display = restricted ? 'none' : '';
  });
}

function bindTopUtilityControls() {
  window.addEventListener('online', () => {
    document.getElementById('net-live-dot').style.background = '#10b981';
    syncState('Reconnecting');
  });
  window.addEventListener('offline', () => {
    document.getElementById('net-live-dot').style.background = '#ef4444';
    document.getElementById('net-status-text').textContent = 'Offline';
  });

  document.getElementById('btn-toggle-theme').addEventListener('click', () => {
    State.theme = State.theme === 'dark' ? 'light' : 'dark';
    applyThemeAndHeaderIcons();
    showToast(State.theme === 'light' ? 'Light mode' : 'Dark mode');
  });

  document.getElementById('btn-toggle-sound').addEventListener('click', () => {
    State.soundEnabled = !State.soundEnabled;
    applyThemeAndHeaderIcons();
    if (State.soundEnabled) window.PosAudio.play('scan', true);
    showToast(State.soundEnabled ? 'POS Audio Enabled' : 'POS Audio Muted');
  });

  document.getElementById('btn-toggle-lock').addEventListener('click', () => {
    if (State.user?.role === 'CASHIER') return;
    const pin = (State.settings.owner_pin || '').trim();
    if (!State.staffLocked) {
      State.staffLocked = true;
      Recovery.reset();
      switchTab('pos');
      applyThemeAndHeaderIcons();
      renderInventoryTable();
      showToast('Counter Quick-Lock Active (Profit Hidden)');
    } else {
      if (!pin) {
        State.staffLocked = false;
        applyThemeAndHeaderIcons();
        renderInventoryTable();
        Recovery.refresh();
        showToast('Owner View Unlocked');
        return;
      }
      document.getElementById('khata-modal-title').textContent = 'Unlock Owner Audit View';
      document.getElementById('khata-modal-body').innerHTML = `
        <form id="form-unlock-pin" style="display:flex;flex-direction:column;gap:12px;">
          <div style="font-size:13px;color:var(--text-soft);">Enter your Quick Counter PIN:</div>
          <input type="password" id="unlock-pin-input" class="price-hero-input" placeholder="••••" required autofocus />
          <button type="submit" class="btn btn-success btn-lg">${icon('unlock', 16)} Unlock Owner View</button>
        </form>
      `;
      openModal('modal-khata');
      setTimeout(() => document.getElementById('unlock-pin-input')?.focus(), 60);
      document.getElementById('form-unlock-pin').addEventListener('submit', (e) => {
        e.preventDefault();
        if (document.getElementById('unlock-pin-input').value.trim() === pin) {
          State.staffLocked = false;
          closeModal('modal-khata');
          applyThemeAndHeaderIcons();
          renderInventoryTable();
          Recovery.refresh(); showToast('Owner View Unlocked!');
        } else {
          window.PosAudio.play('warn', State.soundEnabled);
          showToast('Incorrect PIN', '#ef4444');
        }
      });
    }
  });
}

// ============================================================================
// CUSTOM CATEGORY STUDIO
// ============================================================================
function buildGroupedCategoryOptionsHtml(selectedValue = '') {
  const groups = {};
  for (const c of State.categories) {
    const g = c.is_custom ? '★ Your Custom Categories' : (c.group_name || 'General');
    if (!groups[g]) groups[g] = [];
    groups[g].push(c);
  }

  let html = '';
  for (const [gName, list] of Object.entries(groups)) {
    html += `<optgroup label="${esc(gName)}">`;
    for (const c of list) {
      const sel = c.name === selectedValue ? 'selected' : '';
      html += `<option value="${esc(c.name)}" ${sel}>${esc(c.name)}</option>`;
    }
    html += `</optgroup>`;
  }
  html += `<optgroup label="➕ Custom"><option value="__ADD_CUSTOM__">+ Add New Custom Category...</option></optgroup>`;
  return html;
}

function populateAllCategoryDropdowns(newlyCreatedCategoryName = null) {
  document.querySelectorAll('.category-select-dropdown').forEach((sel) => {
    const current = newlyCreatedCategoryName && (sel.id === State.customCatTargetSelectId || !sel.value)
      ? newlyCreatedCategoryName
      : (sel.value && sel.value !== '__ADD_CUSTOM__' ? sel.value : (State.categories[0]?.name || 'General'));
    sel.innerHTML = buildGroupedCategoryOptionsHtml(current);
    sel.value = current;
  });
}

function openCustomCategoryStudio(targetSelectId = null, onSavedCallback = null) {
  State.customCatTargetSelectId = targetSelectId;
  State.customCatCallback = onSavedCallback;
  State.customCatSelectedIcon = 'blanket';

  renderCustomCategoryIconPicker();
  renderSavedCustomCategoriesList();
  openModal('modal-custom-category');
  setTimeout(() => document.getElementById('cc-name')?.focus(), 60);
}

function renderCustomCategoryIconPicker() {
  const grid = document.getElementById('cc-icon-picker');
  const keys = window.Icons.getAvailableIconKeys();
  grid.innerHTML = keys.map((k) => `
    <button type="button" class="icon-pick-option ${State.customCatSelectedIcon === k ? 'selected' : ''}" data-ikey="${k}" title="${k}">
      ${icon(k, 19)}
    </button>
  `).join('');

  grid.querySelectorAll('.icon-pick-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      State.customCatSelectedIcon = btn.dataset.ikey;
      renderCustomCategoryIconPicker();
    });
  });
}

function renderSavedCustomCategoriesList() {
  const wrap = document.getElementById('custom-categories-saved-list');
  const customs = State.categories.filter((c) => Number(c.is_custom) === 1);
  if (customs.length === 0) {
    wrap.innerHTML = `<span style="font-size:12px;color:var(--text-muted);">No custom categories added yet.</span>`;
    return;
  }
  wrap.innerHTML = customs.map((c) => `
    <span class="chip" style="border-color:${esc(c.accent_color)};">
      <span style="color:${esc(c.accent_color)};display:inline-flex;">${icon(c.icon_key, 14)}</span>
      <span>${esc(c.name)}</span>
      <button type="button" style="background:none;border:none;color:var(--danger-text);cursor:pointer;margin-left:3px;display:inline-flex;" onclick="removeCustomCategory(${c.id})" title="Remove">${icon('x', 13)}</button>
    </span>
  `).join('');
}

window.removeCustomCategory = async function (catId) {
  try {
    const res = await api(`/api/categories/${catId}`, 'DELETE');
    State.categories = res.categories || [];
    populateAllCategoryDropdowns();
    renderPosFilters();
    renderSavedCustomCategoriesList();
    showToast('Custom category removed');
  } catch (err) {
    showToast(err.message, '#ef4444');
  }
};

function bindCustomCategoryControls() {
  document.getElementById('btn-open-custom-cat-pos').addEventListener('click', () => openCustomCategoryStudio('snap-default-cat'));
  document.getElementById('btn-open-custom-cat-snap').addEventListener('click', () => openCustomCategoryStudio('snap-default-cat'));
  document.getElementById('btn-manage-categories-inv').addEventListener('click', () => openCustomCategoryStudio('snap-default-cat'));

  document.getElementById('link-inline-custom-cat').addEventListener('click', (e) => { e.preventDefault(); openCustomCategoryStudio('snap-default-cat'); });
  document.getElementById('link-lot-custom-cat').addEventListener('click', (e) => { e.preventDefault(); openCustomCategoryStudio('lot-category'); });
  document.getElementById('link-ql-custom-cat').addEventListener('click', (e) => { e.preventDefault(); openCustomCategoryStudio('ql-category'); });

  document.querySelectorAll('.category-select-dropdown').forEach((sel) => {
    sel.addEventListener('change', () => {
      if (sel.value === '__ADD_CUSTOM__') {
        sel.value = State.categories[0]?.name || 'General';
        openCustomCategoryStudio(sel.id);
      }
    });
  });

  document.getElementById('form-custom-category').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('cc-name').value.trim();
    if (!name) return;
    try {
      const res = await api('/api/categories', 'POST', {
        name,
        group_name: document.getElementById('cc-group').value,
        icon_key: State.customCatSelectedIcon,
        accent_color: document.getElementById('cc-color').value
      });
      State.categories = res.categories || [];
      document.getElementById('cc-name').value = '';
      populateAllCategoryDropdowns(res.category.name);

      if (State.customCatTargetSelectId) {
        const target = document.getElementById(State.customCatTargetSelectId);
        if (target) target.value = res.category.name;
      }
      if (typeof State.customCatCallback === 'function') {
        State.customCatCallback(res.category.name);
        State.customCatCallback = null;
      }

      renderPosFilters();
      renderSnapQueue(false);
      renderSavedCustomCategoriesList();
      closeModal('modal-custom-category');
      window.PosAudio.play('scan', State.soundEnabled);
      showToast(`Saved & selected "${res.category.name}"!`);
    } catch (err) {
      showToast(err.message, '#ef4444');
    }
  });
}

// ============================================================================
// IMAGE COMPRESSION & DOMINANT COLOR DETECTION
// ============================================================================
const NAMED_COLORS = [
  { name: 'Black', hex: '#1e293b', r: 28, g: 32, b: 38 },
  { name: 'White/Cream', hex: '#f1f5f9', r: 235, g: 238, b: 242 },
  { name: 'Slate Grey', hex: '#64748b', r: 115, g: 125, b: 138 },
  { name: 'Sapphire Blue', hex: '#2563eb', r: 35, g: 85, b: 205 },
  { name: 'Crimson Red', hex: '#dc2626', r: 200, g: 40, b: 45 },
  { name: 'Maroon', hex: '#881337', r: 120, g: 25, b: 50 },
  { name: 'Emerald/Olive', hex: '#15803d', r: 40, g: 125, b: 60 },
  { name: 'Chestnut Brown', hex: '#92400e', r: 145, g: 82, b: 32 },
  { name: 'Warm Gold', hex: '#eab308', r: 220, g: 175, b: 25 },
  { name: 'Plum Purple', hex: '#7c3aed', r: 125, g: 58, b: 215 },
  { name: 'Rose Pink', hex: '#db2777', r: 215, g: 50, b: 125 }
];

function detectColorName(r, g, b) {
  let best = NAMED_COLORS[0];
  let bestDist = Infinity;
  for (const c of NAMED_COLORS) {
    const d = (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2;
    if (d < bestDist) { bestDist = d; best = c; }
  }
  const exactHex = '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');
  return { color_name: best.name, color_hex: exactHex };
}

function processImageFileToCompressedDataUrl(fileOrBlob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const maxDim = 760;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w >= h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w = Math.max(1,w);
        canvas.height = h = Math.max(1,h);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        const sx = Math.floor(w * 0.25), sy = Math.floor(h * 0.25);
        const sw = Math.max(1, Math.floor(w * 0.5)), sh = Math.max(1, Math.floor(h * 0.5));
        const pixels = ctx.getImageData(sx, sy, sw, sh).data;
        let rSum = 0, gSum = 0, bSum = 0, count = 0;
        for (let i = 0; i < pixels.length; i += 16) {
          if (pixels[i + 3] < 128) continue;
          rSum += pixels[i]; gSum += pixels[i + 1]; bSum += pixels[i + 2]; count++;
        }
        const detected = detectColorName(count ? rSum / count : 71, count ? gSum / count : 85, count ? bSum / count : 105);
        // Keep the smaller supported encoding and preserve transparent backgrounds.
        let photo = canvas.toDataURL('image/webp', 0.82);
        ctx.globalCompositeOperation='destination-over';
        ctx.fillStyle='#fff';
        ctx.fillRect(0,0,w,h);
        const jpeg=canvas.toDataURL('image/jpeg',0.84);
        if(photo.length>jpeg.length || !photo.startsWith('data:image/webp')) photo=jpeg;
        if(w===img.width && h===img.height && /^data:image\/(jpeg|png|webp);base64,/.test(reader.result) && reader.result.length<photo.length) photo=reader.result;
        resolve({dataUrl:photo,...detected});
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(fileOrBlob);
  });
}

// ============================================================================
// BOOTSTRAP & LIVE REAL-TIME SYNC (SSE)
// ============================================================================
async function loadBootstrap() {
  const seq = State.refreshSequence = (State.refreshSequence || 0)+1;
  const data = await api('/api/bootstrap');
  if (!State.authenticated || seq !== State.refreshSequence) return;
  const first = State.freshEntry;
  State.freshEntry = false;
  const selected = ['cart-customer-select','pos-lot-filter','snap-default-lot','snap-default-cat','lot-category','ql-category'].map(id=>[$(id),$(id)?.value]);
  State.today=data.today;
  State.temporaryStorage=data.temporaryStorage;
  State.closedToday=data.closedToday;
  State.week=data.week||[];
  if (State.shop?.workspace_key!==data.shop.workspace_key || State.user?.id!==data.user.id) {
    showAuthPortal('login',true);
    showToast('The active shop changed in another tab. Please sign in again.','#bf493b');
    return;
  }
  State.user = data.user;
  State.shop = data.shop || State.shop;
  $('cloud-recovery').hidden = data.storage !== 'postgresql' || State.user.role !== 'OWNER';
  showDailyCopy(data.snapshotAt);
  State.settings = { ...data.settings, shop_name:State.shop.shop_name };
  State.categories = data.categories || [];
  State.staff = data.staff || [];
  State.lanUrls = data.lanUrls || [];
  State.items = data.items || [];
  State.lots = data.lots || [];
  State.customers = data.customers || [];
  State.recentSales = data.recentSales || [];
  State.expenses = data.expenses || [];
  State.todayAudit = data.todayAudit;
  if (!$('modal-slip').classList.contains('open')) State.activeSlipWidth = State.settings.printer_width || '58mm';

  applyThemeAndHeaderIcons();
  renderHeader();
  populateAllCategoryDropdowns();
  populateLotDropdowns();
  populateCustomerDropdown();
  if (!first) for (const [el,v] of selected) {
    if (el && Array.from(el.options).some(opt=>opt.value===v)) el.value=v;
  }
  if (first) { startRetailSession(); $('app-shell').style.display='block'; }
  renderPosFilters();
  renderPosGrid();
  renderCart();
  renderInventoryTable();
  renderOperationsTab();
  renderLotsTab();
  renderStaffAccountsTable();
  if (first || !State.settingsEdited) populateSettingsForm();
  Recovery.onChange(first);
  renderToday();
  if (first && !isRestrictedView()) switchTab('today');
  if (isRestrictedView() && $('tab-today').classList.contains('active')) switchTab('pos');
  window.BaleTierPricer?.renderBaleTierBar();
  window.OfflineQueue?.renderOfflineQueueBadge();
}

function connectLiveEvents() {
  try {
    if (State.sseSource) State.sseSource.close();
    const es = new EventSource('/api/events');
    State.sseSource = es;
    let timer, disconnected=false;
    const refresh = () => {
      clearTimeout(timer);
      timer=setTimeout(async()=>{
        if (!State.authenticated || es!==State.sseSource) return;
        try {
          await loadBootstrap();
          if ($('tab-audit').classList.contains('active') && !isRestrictedView()) await loadAuditReport(State.currentAuditPeriod,$('audit-custom-start').value,$('audit-custom-end').value);
          copySoon();
        } catch(e) { syncState('Reconnect needed'); }
      },280);
    };
    es.addEventListener('connected',()=>{ syncState('Live'); if(disconnected) refresh(); disconnected=false; });
    es.addEventListener('period_changed',()=>{
      if (!State.authenticated || es!==State.sseSource) return;
      State.heldCarts=[]; restoreDraft(); saveDraft(); State.settingsEdited=false;
      folder=null;clearTimeout(timer);
      $('auto-copy').textContent='Choose backup folder';
      $('copy-status').textContent='Previous copies kept. Choose a folder for this period.';
      Recovery.reset(); refresh();
    });
    es.addEventListener('snapshot',event=>{
      if (!State.authenticated || es!==State.sseSource || State.user?.role!=='OWNER') return;
      const info=JSON.parse(event.data);
      if(info.limited) {
        $('daily-copy-status').textContent='Recovery update paused due to size. Download a full .pos backup.';
      } else if(info.failed) {
        $('daily-copy-status').textContent='Recovery copy failed. Export a backup now.';
        showToast('Recovery copy failed. Export your backup from Settings.','#bc3d34');
      } else showDailyCopy(info.savedAt);
      Recovery.onChange(false);
    });
    es.onerror=()=>{ disconnected=true; syncState(navigator.onLine?'Reconnecting':'Offline'); };
    ['inventory_updated','categories_updated','sale_completed','sale_refunded','expenses_updated','customers_updated','lots_updated','settings_updated','day_closed'].forEach(event=>es.addEventListener(event,refresh));
  } catch {}
}

function renderHeader() {
  const activeShopName = shopLabel();
  for(const id of ['top-shop-name','nav-shop-name']) {
    $(id).textContent=activeShopName;
    $(id).title=activeShopName;
  }
  $('shop-brand').title=activeShopName;
  const words=activeShopName.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)||[];
  $('shop-initials').textContent=words.length ? words.slice(0,2).map(w=>Array.from(w)[0]).join('').toUpperCase() : '•';
  $('main-nav').setAttribute('aria-label',activeShopName);
  if ($('modal-slip').classList.contains('open')) refreshSlipModalPreview();
  document.getElementById('pos-counter-shop-heading').textContent = 'Products';
  document.title = `${activeShopName} • Point of sale`;

  if (State.user) {
    const initials = State.user.full_name.split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2).toUpperCase() || '•';
    document.getElementById('hdr-user-avatar').textContent = initials;
    document.getElementById('hdr-user-name').textContent = State.user.full_name;
    document.getElementById('hdr-user-role').textContent = State.user.role;
  }

  const serialTxt = window.ThermalEngine.isBluetoothConnected?.()
    ? `BT (${window.ThermalEngine.getBluetoothPrinterName()})`
    : (window.ThermalEngine.isSerialConnected()
      ? `ESC/POS (${State.settings.printer_width || '58mm'})`
      : `${State.settings.printer_width || '58mm'} Thermal`);
  document.getElementById('serial-status-pill').textContent = serialTxt;

  if (State.todayAudit) {
    const rev = Number(State.todayAudit.pnl.net_sales_revenue || 0);
    const target = Number(State.settings.daily_sales_target || 0);
    const goalPct = target>0 ? Math.min(999, Math.round((rev / target) * 100)) : null;
    document.getElementById('hdr-today-sales').textContent = money(rev);
    document.getElementById('hdr-today-profit').textContent = money(State.todayAudit.pnl.pure_net_profit);
    document.getElementById('hdr-goal-pct').textContent = goalPct===null ? '—' : `${goalPct}%`;
    document.getElementById('hdr-live-stock').textContent = `${State.todayAudit.live_inventory_audit.available_units} pcs`;
  }
}

// ============================================================================
// NAVIGATION & KEYBOARD SHORTCUTS
// ============================================================================
function switchTab(tabName) {
  if (isRestrictedView() && ['today', 'audit', 'lots', 'settings'].includes(tabName)) {
    showToast('Restricted to Shop Owner / Manager account', '#f59e0b');
    return;
  }

  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `tab-${tabName}`);
  });

  if (tabName !== 'pos') closeMobileCartSheet();
  if (tabName==='today') renderToday();
  if (tabName==='settings') Recovery.refresh();
  if (tabName!=='snap' && State.cameraStream) stopCamera();
  document.querySelectorAll('.nav-btn').forEach(b=>b.setAttribute('aria-current',b.dataset.tab===tabName?'page':'false'));
  window.scrollTo(0,0);
  syncMobileCartFab();

  if (tabName === 'audit') loadAuditReport(State.currentAuditPeriod, $('audit-custom-start').value, $('audit-custom-end').value);
  else if (tabName === 'lots') refreshLotsAudit();
  else if (tabName === 'pos' && window.innerWidth > 860) document.getElementById('pos-search')?.focus();
}

function openMobileCartSheet() {
  document.getElementById('pos-cart-panel')?.classList.add('mobile-open');
  document.getElementById('mobile-cart-backdrop')?.classList.add('open');
}

function closeMobileCartSheet() {
  document.getElementById('pos-cart-panel')?.classList.remove('mobile-open');
  document.getElementById('mobile-cart-backdrop')?.classList.remove('open');
}

function syncMobileCartFab() {
  const fab = document.getElementById('mobile-cart-fab-bar');
  if (!fab) return;
  const posActive = document.getElementById('tab-pos')?.classList.contains('active');
  fab.classList.toggle('visible', Boolean(State.authenticated && posActive));
  const m = computeCartMath();
  const heldCount = State.heldCarts.length;
  const qtyEl = document.getElementById('mfab-qty');
  const totEl = document.getElementById('mfab-total');
  const lblEl = document.getElementById('mfab-btn-label');
  if (qtyEl) qtyEl.textContent = m.totalQty > 0 ? `${m.totalQty} pcs` : (heldCount > 0 ? `${heldCount} held` : '0 pcs');
  if (totEl) totEl.textContent = money(m.grandTotal);
  if (lblEl) lblEl.textContent = m.totalQty > 0 ? 'View Slip & Pay' : (heldCount > 0 ? 'Resume Held Slip' : 'Open Slip');
}

function bindNavigation() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.getElementById('btn-go-snap-fast').addEventListener('click', () => switchTab('snap'));

  window.addEventListener('keydown', (e) => {
    if (!State.authenticated) return;
    if (e.repeat || State.busy) return;
    if (document.querySelector('.modal-backdrop.open')) {
      if (e.key==='Enter' && $('modal-slip').classList.contains('open') && !e.target.closest('button,input,select,a')) {e.preventDefault();$('btn-print-slip-now').click();}
      return;
    }
    if (e.key === 'F1') { e.preventDefault(); switchTab('pos'); }
    if (e.key === 'F2') { e.preventDefault(); switchTab('snap'); }
    if (e.key === 'F3') { e.preventDefault(); switchTab('audit'); }
    if (e.key === 'F4') {
      e.preventDefault();
      if ($('tab-pos').classList.contains('active') && State.cart.length > 0) completeSaleCheckout();
    }
    if (e.key === 'F8') {
      e.preventDefault();
      openQuickLooseModal();
    }
    if (e.key === 'Enter' && document.getElementById('modal-slip').classList.contains('open')) {
      e.preventDefault();
      document.getElementById('btn-print-slip-now').click();
    }
  });
}

// ============================================================================
// TAB 1: STUDIO VISUAL POS COUNTER & SMART BARGAIN CART
// ============================================================================
function populateLotDropdowns() {
  const posSel = document.getElementById('pos-lot-filter');
  const snapSel = document.getElementById('snap-default-lot');

  posSel.innerHTML = `<option value="all">All Bales</option>` +
    State.lots.map((l) => `<option value="${l.id}">${esc(l.code)} — ${esc(l.name.slice(0, 26))}</option>`).join('');

  snapSel.innerHTML = `<option value="">No Bale (Auto ${Math.round(Number(State.settings.default_cost_ratio || 0.42) * 100)}% Cost)</option>` +
    State.lots.map((l) => `<option value="${l.id}">${esc(l.code)}: ${esc(l.name.slice(0, 24))} (${isRestrictedView() ? 'Auto' : money(l.avg_unit_cost) + '/pc'})</option>`).join('');
}

function populateCustomerDropdown() {
  const sel = document.getElementById('cart-customer-select');
  sel.innerHTML = `<option value="">Walk-in Customer</option>` +
    State.customers.map((c) => `<option value="${c.id}">${esc(c.name)}${Number(c.credit_balance) > 0 ? ` (Udhaar: ${money(c.credit_balance)})` : ''}</option>`).join('');
}

function renderPosFilters() {
  const avail = State.items.filter((i) => i.status === 'available' && Number(i.qty_available) > 0);
  const catCounts = Object.create(null);
  const colorMap = Object.create(null);
  for (const it of avail) {
    catCounts[it.category] = (catCounts[it.category] || 0) + Number(it.qty_available);
    if (it.color_name) {
      if (!colorMap[it.color_name]) colorMap[it.color_name] = { count: 0, hex: it.color_hex || '#64748b' };
      colorMap[it.color_name].count += Number(it.qty_available);
    }
  }

  const visibleCatNames = new Set(Object.keys(catCounts));
  State.categories.filter((c) => Number(c.is_custom) === 1).forEach((c) => visibleCatNames.add(c.name));

  const catBar = document.getElementById('pos-category-chips');
  const sortedCats = Array.from(visibleCatNames).sort();
  const totalPcs = avail.reduce((a, b) => a + Number(b.qty_available), 0);

  catBar.innerHTML =
    `<button class="chip ${State.posCategory === 'ALL' ? 'active' : ''}" data-cat="ALL">${icon('layers', 14)} All (${totalPcs})</button>` +
    sortedCats.map((cName) => {
      const meta = getCategoryMeta(cName);
      const cnt = catCounts[cName] || 0;
      return `<button class="chip ${State.posCategory === cName ? 'active' : ''}" data-cat="${esc(cName)}">${icon(meta.icon_key, 14)} ${esc(cName)} (${cnt})</button>`;
    }).join('') +
    `<button class="chip chip-custom-add" id="chip-pos-add-custom">${icon('plus', 13)} Custom</button>`;

  $('all-categories').replaceChildren(...Array.from(catBar.querySelectorAll('[data-cat]'),btn=>btn.cloneNode(true)));
  $('all-categories').querySelectorAll('[data-cat]').forEach(btn=>btn.onclick=()=>{
    State.posCategory=btn.dataset.cat; $('extra-filters').open=false;renderPosFilters();renderPosGrid();
  });
  const active = catBar.querySelector('.active');
  if(active) catBar.scrollLeft=Math.max(0,active.offsetLeft-catBar.offsetLeft-12);
  catBar.querySelectorAll('.chip[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      State.posCategory = btn.dataset.cat;
      renderPosFilters();
      renderPosGrid();
    });
  });

  document.getElementById('chip-pos-add-custom')?.addEventListener('click', () => {
    openCustomCategoryStudio('snap-default-cat', (newCatName) => {
      State.posCategory = newCatName;
      renderPosFilters();
      renderPosGrid();
    });
  });

  const colBar = document.getElementById('pos-color-chips');
  const colors = Object.keys(colorMap);
  colBar.innerHTML =
    `<button class="chip ${State.posColor === 'ALL' ? 'active' : ''}" data-col="ALL">${icon('palette', 13)} Colors</button>` +
    colors.map((cn) => `<button class="chip ${State.posColor === cn ? 'active' : ''}" data-col="${esc(cn)}"><i class="color-dot" style="background:${esc(colorMap[cn].hex)}"></i>${esc(cn)} (${colorMap[cn].count})</button>`).join('');

  colBar.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      State.posColor = btn.dataset.col;
      renderPosFilters();
      renderPosGrid();
    });
  });
}

function getFilteredPosItems() {
  const q = State.posSearch.trim().toLowerCase();
  return State.items.filter((it) => {
    if (it.status !== 'available' || Number(it.qty_available) <= 0) return false;
    if (State.posCategory !== 'ALL' && it.category !== State.posCategory) return false;
    if (State.posColor !== 'ALL' && it.color_name !== State.posColor) return false;
    if (State.posLotId !== 'all' && String(it.lot_id || '') !== String(State.posLotId)) return false;

    const p = Number(it.asking_price || 0);
    if (State.posPriceRange === 'u1000' && p >= 1000) return false;
    if (State.posPriceRange === '1000_2500' && (p < 1000 || p > 2500)) return false;
    if (State.posPriceRange === '2500_plus' && p <= 2500) return false;

    if (q) {
      const hay = `${it.sku} ${it.title} ${it.category} ${it.grade} ${it.size_label} ${it.color_name} ${it.rack_location}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderPosGrid() {
  const list = getFilteredPosItems();
  document.getElementById('pos-visible-count').textContent = `${list.length} items`;
  const grid = document.getElementById('pos-product-grid');

  if (list.length === 0) {
    grid.innerHTML = `
      <div style="grid-column:1/-1;text-align:center;padding:56px 20px;color:var(--text-muted);">
        <div style="width:54px;height:54px;border-radius:15px;background:rgba(56,189,248,0.12);color:#38bdf8;display:inline-flex;align-items:center;justify-content:center;margin-bottom:10px;">${icon('bale', 26)}</div>
        <div style="font-size:15px;font-weight:800;color:var(--text-main);">No matching products</div>
        <div style="font-size:12.5px;margin-top:5px;">Add an item with <strong>Snap &amp; Price</strong> or try a <strong>Quick sale</strong>.</div>
      </div>`;
    return;
  }

  const inCartIds = new Set(State.cart.filter((c) => c.item_id).map((c) => c.item_id));

  grid.innerHTML = list.map((it, idx) => {
    const isInCart = inCartIds.has(it.id);
    const meta = getCategoryMeta(it.category);
    const fallbackSvg = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="${it.color_hex || '#1e293b'}"/><text x="160" y="125" font-size="22" font-weight="700" fill="#fff" text-anchor="middle" font-family="sans-serif">${it.sku}</text></svg>`)}`;
    const imgSrc = it.image_url || fallbackSvg;
    const delayMs = Math.min(idx * 24, 320);

    return `
      <div class="product-card spotlight-card ${isInCart ? 'in-cart' : ''}" role="button" tabindex="0" data-itemid="${it.id}" style="animation-delay:${delayMs}ms;">
        <div class="product-img-wrap">
          <img src="${esc(imgSrc)}" alt="${esc(it.title)}" loading="lazy" />
          <span class="sku-badge">${esc(it.sku)}</span>
          <span class="grade-badge ${it.grade === 'Clearance' ? 'clearance' : ''}">${esc(it.grade)}</span>
          <span class="quick-add-fab">${icon(isInCart ? 'check' : 'plus', 15)}</span>
        </div>
        <div class="product-body">
          <div>
            <div class="product-title">${esc(it.title)}</div>
            <div class="product-cat-pill" style="margin-top:4px;">
              <span style="color:${esc(meta.accent_color)};display:inline-flex;">${icon(meta.icon_key, 12)}</span>
              <span>${esc(it.category)}</span>
            </div>
          </div>
          <div class="product-footer-row">
            <span class="product-price-text">${money(it.asking_price)}</span>
            <span class="product-stock-pill">${it.qty_available > 1 ? `${it.qty_available} pcs` : '1 pc'}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('.product-card').forEach((card) => {
    card.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();card.click();}};
    card.addEventListener('click', () => addItemToCart(Number(card.dataset.itemid)));
  });
}

function addItemToCart(itemId) {
  const item = State.items.find((i) => i.id === itemId);
  if (!item || Number(item.qty_available) <= 0) return;

  const existing = State.cart.find((c) => c.item_id === itemId);
  if (existing) {
    if (existing.qty >= Number(item.qty_available)) {
      window.PosAudio.play('warn', State.soundEnabled);
      showToast(`${item.sku} max stock reached (${item.qty_available} pc available)`, '#f59e0b');
      return;
    }
    existing.qty += 1;
  } else {
    State.cart.push({
      uid: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      item_id: item.id,
      sku: item.sku,
      title: item.title,
      category: item.category,
      image_url: item.image_url,
      max_qty: Number(item.qty_available),
      qty: 1,
      asking_price: Number(item.asking_price),
      sold_price: Number(item.asking_price),
      cost_price: Number(item.cost_price || 0)
    });
  }
  window.PosAudio.play('scan', State.soundEnabled);
  renderPosGrid();
  renderCart();
}

function renderCart() {
  const wrap = document.getElementById('cart-items-list');
  if (State.cart.length === 0) {
    wrap.innerHTML = `
      <div style="text-align:center;padding:30px 14px;color:var(--text-muted);font-size:12.5px;border:1px dashed var(--border);border-radius:12px;">
        <div style="color:#38bdf8;margin-bottom:6px;">${icon('pos', 24)}</div>
        Scan a barcode or select a product
      </div>`;
  } else {
    wrap.innerHTML = State.cart.map((c, idx) => {
      const belowCost = !isRestrictedView() && Number(c.sold_price) < Number(c.cost_price);
      const disc = Math.max(0, Number(c.asking_price) - Number(c.sold_price));
      const thumb = c.image_url || `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="%231e293b"/></svg>`;
      return `
        <div class="cart-item">
          <div class="cart-item-top">
            <img src="${esc(thumb)}" class="cart-thumb" alt="" />
            <div class="cart-item-info">
              <div class="cart-item-title">${esc(c.title)}</div>
              <div class="cart-item-sub mono">${esc(c.sku)} • ${money(c.asking_price)} ${disc > 0 ? `<span style="color:var(--warning-text);">(-${money(disc)})</span>` : ''}</div>
            </div>
            ${c.max_qty > 1 ? `
              <div style="display:flex;align-items:center;gap:4px;">
                <button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:12px;" onclick="changeCartQty(${idx}, -1)">-</button>
                <span class="mono" style="font-size:12px;font-weight:800;">${c.qty}</span>
                <button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:12px;" onclick="changeCartQty(${idx}, 1)">+</button>
              </div>
            ` : ''}
            <button type="button" class="btn btn-danger" style="padding:4px 7px;" onclick="removeCartIdx(${idx})">${icon('x', 13)}</button>
          </div>
          <div class="cart-bargain-row">
            <div style="display:flex;gap:4px;align-items:center;">
              <button type="button" class="mini-disc-btn" onclick="nudgeBargain(${idx}, -50)">-50</button>
              <button type="button" class="mini-disc-btn" onclick="nudgeBargain(${idx}, -100)">-100</button>
              <button type="button" class="mini-disc-btn" onclick="nudgeBargain(${idx}, -250)">-250</button>
            </div>
            <div style="display:flex;align-items:center;gap:5px;">
              <span style="font-size:11px;color:var(--text-soft);font-weight:600;">Final:</span>
              <input type="number" class="input bargain-input" value="${c.sold_price}" min="0" onchange="setBargainPrice(${idx}, this.value)" />
            </div>
          </div>
          ${belowCost ? `<div class="margin-warn">${icon('alert', 13)} Below cost (${money(c.cost_price)})</div>` : ''}
        </div>
      `;
    }).join('');
  }
  updateCartTotals();
}

window.changeCartQty = function (idx, delta) {
  const c = State.cart[idx];
  if (!c) return;
  const next = c.qty + delta;
  if (next <= 0) State.cart.splice(idx, 1);
  else if (next <= c.max_qty) c.qty = next;
  else showToast(`Max ${c.max_qty} available in stock`, '#f59e0b');
  renderPosGrid();
  renderCart();
};

window.removeCartIdx = function (idx) {
  State.cart.splice(idx, 1);
  renderPosGrid();
  renderCart();
};

window.nudgeBargain = function (idx, delta) {
  const c = State.cart[idx];
  if (!c) return;
  c.sold_price = Math.max(0, Number(c.sold_price) + delta);
  renderCart();
};

window.setBargainPrice = function (idx, val) {
  const c = State.cart[idx];
  if (!c) return;
  c.sold_price = Math.max(0, Number(val || 0));
  renderCart();
};

function computeCartMath() {
  let totalQty = 0, askingSub = 0, soldSub = 0, totalCost = 0;
  for (const c of State.cart) {
    totalQty += c.qty;
    askingSub += Number(c.asking_price) * c.qty;
    soldSub += Number(c.sold_price) * c.qty;
    totalCost += Number(c.cost_price || 0) * c.qty;
  }
  const billDisc = Math.max(0, Math.min(soldSub, Number(document.getElementById('cart-bill-discount').value || 0)));
  const totalDisc = Math.max(0, askingSub - soldSub) + billDisc;
  const base = Math.max(0,cents(soldSub-billDisc));
  const tax = cents(base*Number(State.settings.tax_rate_pct||0)/100);
  const grandTotal=cents(base+tax);
  const estProfit = base - totalCost;
  return { tax, totalQty, askingSub, soldSub, billDisc, totalDisc, grandTotal, totalCost, estProfit };
}

function updateCartTotals() {
  const m = computeCartMath();
  document.getElementById('sum-qty').textContent = m.totalQty;
  document.getElementById('sum-asking').textContent = money(m.askingSub);
  document.getElementById('sum-discount').textContent = `- ${money(m.totalDisc)}`;
  document.getElementById('sum-est-profit').textContent = money(m.estProfit);
  document.getElementById('sum-est-profit').style.color = m.estProfit >= 0 ? '#38bdf8' : '#f87171';
  document.getElementById('sum-grand').textContent = money(m.grandTotal);

  $('receipt-tax').hidden = !m.tax;
  $('tax-amount').textContent=money(m.tax);
  paymentStatus(m);
  saveDraft();
  const tenderedRaw = Number(document.getElementById('cash-tendered-input').value || 0);
  const change = tenderedRaw > m.grandTotal ? tenderedRaw - m.grandTotal : 0;
  document.getElementById('cash-change-display').textContent = money(change);
  syncMobileCartFab();
}

// ============================================================================
// LOOSE PIECE / PER-KG TOL MAAL / BUNDLE CALCULATOR
// ============================================================================
function setQuickLooseMode(mode) {
  State.qlMode = mode;
  document.querySelectorAll('#ql-mode-tabs .chip').forEach((c) => {
    c.classList.toggle('active', c.dataset.qlmode === mode);
  });
  document.getElementById('ql-kg-box').style.display = mode === 'kg' ? 'grid' : 'none';
  document.getElementById('ql-bundle-box').style.display = mode === 'bundle' ? 'block' : 'none';
  document.getElementById('ql-qty-wrap').style.display = mode === 'piece' ? 'block' : 'none';

  const priceLbl = document.getElementById('ql-price-label');
  if (mode === 'kg') {
    priceLbl.textContent = 'AUTO WEIGHT TOTAL';
    const catSel = document.getElementById('ql-category');
    if (State.categories.some((c) => c.name === 'Per-KG Tol Maal & Cut-Piece')) {
      catSel.value = 'Per-KG Tol Maal & Cut-Piece';
    }
  } else if (mode === 'bundle') {
    priceLbl.textContent = 'BUNDLE TOTAL PRICE *';
  } else {
    priceLbl.textContent = 'SELLING PRICE *';
  }
}

function bindPosControls() {
  const searchEl = document.getElementById('pos-search');
  searchEl.addEventListener('input', () => {
    State.posSearch = searchEl.value;
    renderPosGrid();
  });

  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = searchEl.value.trim().toUpperCase();
      if (!q) return;
      const exact = State.items.find((i) => i.status === 'available' && Number(i.qty_available) > 0 && (i.sku.toUpperCase() === q || i.sku.replace('LM-', '') === q));
      if (exact) {
        e.preventDefault();
        addItemToCart(exact.id);
        searchEl.value = '';
        State.posSearch = '';
        renderPosGrid();
        showToast(`Scanned ${exact.sku} (${exact.title})`);
      }
    }
  });

  document.getElementById('pos-price-filter').addEventListener('change', (e) => { State.posPriceRange = e.target.value; renderPosGrid(); });
  document.getElementById('pos-lot-filter').addEventListener('change', (e) => { State.posLotId = e.target.value; renderPosGrid(); });

  document.getElementById('cart-bill-discount').addEventListener('input', updateCartTotals);
  document.getElementById('cash-tendered-input').addEventListener('input', updateCartTotals);

  document.getElementById('cart-customer-select').addEventListener('change', (e) => {
    document.getElementById('walkin-inputs-row').style.display = e.target.value ? 'none' : 'grid';
  });

  document.querySelectorAll('#pay-methods-grid .pay-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      State.payMethod = btn.dataset.pay;
      document.querySelectorAll('#pay-methods-grid .pay-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById('pay-cash-box').style.display = State.payMethod === 'CASH' ? 'flex' : 'none';
      document.getElementById('pay-digital-box').style.display = ['EASYPAISA', 'JAZZCASH', 'BANK'].includes(State.payMethod) ? 'block' : 'none';
      const split=['SPLIT','UDHAAR'].includes(State.payMethod);
      $('pay-split-box').style.display=split?'grid':'none';
      $('split-detail').hidden=!split;
      updateCartTotals();
    });
  });

  document.querySelectorAll('.denom-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = computeCartMath();
      const val = btn.dataset.denom === 'exact' ? m.grandTotal : Number(btn.dataset.denom);
      document.getElementById('cash-tendered-input').value = val;
      updateCartTotals();
    });
  });

  $('btn-clear-cart').onclick=()=>{ if(!State.cart.length || confirm('Clear the current sale?')) restoreDraft(); };
  $('btn-park-cart').onclick=holdDraft;
  $('btn-resume-cart').onclick=chooseDraft;

  document.getElementById('btn-complete-sale').addEventListener('click', completeSaleCheckout);

  $('btn-open-mobile-cart').onclick=()=>!State.cart.length && State.heldCarts.length ? chooseDraft() : openMobileCartSheet();
  document.getElementById('mfab-open-area')?.addEventListener('click', openMobileCartSheet);
  document.getElementById('btn-close-mobile-cart')?.addEventListener('click', closeMobileCartSheet);
  document.getElementById('mobile-cart-backdrop')?.addEventListener('click', closeMobileCartSheet);

  document.getElementById('btn-open-quick-loose').addEventListener('click', openQuickLooseModal);
  document.querySelectorAll('#ql-mode-tabs .chip').forEach((c) => {
    c.addEventListener('click', () => setQuickLooseMode(c.dataset.qlmode));
  });

  const recalcKgTotal = () => {
    if (State.qlMode !== 'kg') return;
    const kg = Number(document.getElementById('ql-weight-kg').value || 0);
    const rate = Number(document.getElementById('ql-rate-kg').value || 0);
    if (kg > 0 && rate > 0) document.getElementById('ql-price').value = Math.round(kg * rate);
  };
  document.getElementById('ql-weight-kg').addEventListener('input', recalcKgTotal);
  document.getElementById('ql-rate-kg').addEventListener('input', recalcKgTotal);

  document.getElementById('form-quick-loose').addEventListener('submit', async (e) => {
    e.preventDefault();
    const price = Number(document.getElementById('ql-price').value || 0);
    if (price <= 0) return;
    const cat = document.getElementById('ql-category').value;
    const rawTitle = document.getElementById('ql-title').value.trim();
    const photoFile = document.getElementById('ql-photo').files[0];

    let qty = 1;
    let finalTitle = rawTitle || cat;
    if (State.qlMode === 'kg') {
      const kg = Number(document.getElementById('ql-weight-kg').value || 1);
      const rate = Number(document.getElementById('ql-rate-kg').value || price);
      finalTitle = `${rawTitle || cat} [${kg.toFixed(2)} kg @ ${curSym()}${rate}/kg]`;
    } else if (State.qlMode === 'bundle') {
      const bpcs = Math.max(2, parseInt(document.getElementById('ql-bundle-pcs').value || '3', 10));
      finalTitle = `${rawTitle || cat} [${bpcs}-Pc Bundle Deal]`;
    } else {
      qty = Math.max(1, parseInt(document.getElementById('ql-qty').value || '1', 10));
    }

    let imgData = '';
    if (photoFile) {
      const processed = await processImageFileToCompressedDataUrl(photoFile);
      imgData = processed.dataUrl;
    }

    const ratio = Number(State.settings.default_cost_ratio || 0.42);
    State.cart.push({
      uid: `ql_${Date.now()}`,
      item_id: null,
      sku: State.qlMode === 'kg' ? 'TOL-KG' : (State.qlMode === 'bundle' ? 'BUNDLE' : 'QUICK'),
      title: finalTitle,
      category: cat,
      image_url: imgData,
      image_data: imgData,
      max_qty: 999,
      qty,
      asking_price: price,
      sold_price: price,
      cost_price: Math.round(price * ratio)
    });

    e.target.reset();
    document.getElementById('ql-qty').value = 1;
    document.getElementById('ql-bundle-pcs').value = 3;
    closeModal('modal-quick-loose');
    window.PosAudio.play('scan', State.soundEnabled);
    renderCart();
    showToast(`Added "${finalTitle}" (${money(price)})`);
  });
}

function openQuickLooseModal() {
  setQuickLooseMode('piece');
  openModal('modal-quick-loose');
  setTimeout(() => document.getElementById('ql-price')?.focus(), 60);
}

async function completeSaleCheckout() {
  if (State.cart.length === 0) {
    showToast('Add at least 1 item to generate customer slip', '#f59e0b');
    return;
  }

  const m = computeCartMath();
  const custId = document.getElementById('cart-customer-select').value;
  const custName = document.getElementById('cart-cust-name').value.trim();
  const custPhone = document.getElementById('cart-cust-phone').value.trim();

  if (State.payMethod === 'UDHAAR' && !custId && !custName) {
    window.PosAudio.play('warn', State.soundEnabled);
    showToast('Select a Khata customer or enter Buyer Name for Udhaar credit', '#ef4444');
    document.getElementById('cart-cust-name').focus();
    return;
  }

  const btn = $('btn-complete-sale');
  if (State.busy) return;
  const error=paymentStatus(m);
  if(error) return showToast(error,'#ef4444');
  if (m.askingSub && (m.totalDisc / m.askingSub)*100 > Number(State.settings.max_discount_warn_pct||20)
      && !confirm('Discount exceeds the shop warning limit. Complete this sale for '+money(m.grandTotal)+'?')) return;
  State.busy=true;
  $('tab-pos').inert=true;
  btn.disabled=true;

  try {
    const payload = {
      items: State.cart.map((c) => ({
        item_id: c.item_id,
        title: c.title,
        category: c.category,
        image_data: c.image_data || '',
        qty: c.qty,
        asking_price: c.asking_price,
        sold_price: c.sold_price
      })),
      bill_discount: m.billDisc,
      expected_total: m.grandTotal,
      digital_channel: ['SPLIT','UDHAAR'].includes(State.payMethod) ? $('split-channel').value : '',
      payment_method: State.payMethod,
      cash_tendered: Number(document.getElementById('cash-tendered-input').value || m.grandTotal),
      cash_paid: Number(document.getElementById('split-cash-input').value || 0),
      digital_paid: Number(document.getElementById('split-digital-input').value || 0),
      digital_ref: document.getElementById('digital-ref-input').value.trim(),
      customer_id: custId ? Number(custId) : null,
      customer_name: custName || 'Walk-in Customer',
      customer_phone: custId ? '' : custPhone,
      notes: State.activeExchange
        ? `EXCHANGE|${State.activeExchange.from_receipt}|${State.activeExchange.returned_sku}|${State.activeExchange.credit}`
        : ''
    };

    const cartSnapshot = State.cart.map((c) => ({ ...c }));
    payload.request_id = await checkoutReference(payload);

    let res = null;
    let queuedOfflineSale = null;
    if (!navigator.onLine && window.OfflineQueue) {
      queuedOfflineSale = await window.OfflineQueue.queueSaleOffline(payload, cartSnapshot, m);
    } else {
      try {
        res = await api('/api/sales', 'POST', payload);
      } catch (netErr) {
        if (!navigator.onLine && window.OfflineQueue) {
          queuedOfflineSale = await window.OfflineQueue.queueSaleOffline(payload, cartSnapshot, m);
        } else {
          throw netErr;
        }
      }
    }

    State.request = null;
    State.cart=[];
    State.activeExchange = null;
    window.ExchangeFlow?.updateExchangeBanner();
    restoreDraft();
    window.PosAudio.play('sale', State.soundEnabled);

    const completedSale = queuedOfflineSale || res.sale;
    if (!queuedOfflineSale) {
      try { await loadBootstrap(); } catch { showToast('Sale saved. Refresh to update stock.','#f59e0b'); }
    }
    closeMobileCartSheet();
    showToast(queuedOfflineSale ? `Offline slip ${completedSale.receipt_no} queued — will sync automatically!` : `Receipt ${completedSale.receipt_no} saved`);
    openSaleSlipModal(completedSale);

    if(res?.replayed)return;
    if (State.settings.auto_print_on_sale === 'true' && window.ThermalEngine.isBluetoothConnected?.()) {
      try {
        await window.ThermalEngine.sendBluetoothEscPosSale(completedSale, State.settings);
        showToast('Printed directly on Bluetooth Mini Thermal Printer!');
      } catch (err) {
        showToast(`Bluetooth print warning: ${err.message}`, '#f59e0b');
      }
    } else if (State.settings.auto_print_on_sale === 'true' && window.ThermalEngine.isSerialConnected()) {
      try {
        await window.ThermalEngine.sendRawEscPosSale(completedSale, State.settings);
        showToast('Printed directly on ESC/POS Mini Thermal Printer!');
      } catch (err) {
        showToast(`ESC/POS warning: ${err.message}`, '#f59e0b');
      }
    } else if (State.settings.auto_print_on_sale === 'true') {
      const html = window.ThermalEngine.buildSaleSlipHtml(completedSale, State.settings, State.activeSlipWidth);
      window.ThermalEngine.printThermalHtml(html);
    }
  } catch (err) {
    showToast(err.message, '#ef4444');
  } finally {
    State.busy=false; $('tab-pos').inert=false; paymentStatus(computeCartMath());
  }
}

// ============================================================================
// MINI THERMAL SLIP MODAL CONTROLLER
// ============================================================================
function openSaleSlipModal(sale) {
  State.activeSlipMode = 'sale';
  State.activeSlipSale = sale;
  State.activeSlipWidth = State.settings.printer_width || '58mm';
  document.getElementById('slip-modal-title').textContent = `Customer Thermal Slip • ${sale.receipt_no}`;
  document.getElementById('slip-size-switcher').style.display = 'flex';
  document.getElementById('btn-whatsapp-slip').style.display = 'inline-flex';
  document.getElementById('btn-raw-escpos-now').style.display = 'inline-flex';
  if (document.getElementById('btn-bt-escpos-now')) document.getElementById('btn-bt-escpos-now').style.display = 'inline-flex';
  if (document.getElementById('btn-rawbt-android-now')) document.getElementById('btn-rawbt-android-now').style.display = 'inline-flex';
  document.getElementById('btn-download-slip-png').style.display = 'inline-flex';
  refreshSlipModalPreview();
  openModal('modal-slip');
}

function openTagSlipModal(itemsList) {
  State.activeSlipMode = 'tag';
  State.activeSlipItems = Array.isArray(itemsList) ? itemsList : [itemsList];
  document.getElementById('slip-modal-title').textContent = `Mini Thermal Price Tags (${State.activeSlipItems.length})`;
  document.getElementById('slip-size-switcher').style.display = 'none';
  document.getElementById('btn-whatsapp-slip').style.display = 'none';
  document.getElementById('btn-raw-escpos-now').style.display = 'none';
  if (document.getElementById('btn-bt-escpos-now')) document.getElementById('btn-bt-escpos-now').style.display = 'none';
  if (document.getElementById('btn-rawbt-android-now')) document.getElementById('btn-rawbt-android-now').style.display = 'none';
  document.getElementById('btn-download-slip-png').style.display = 'none';
  refreshSlipModalPreview();
  openModal('modal-slip');
}

function openZReportSlipModal(report, closure = null) {
  State.activeSlipMode = 'zreport';
  State.activeSlipReport = report;
  State.activeSlipClosure = closure;
  document.getElementById('slip-modal-title').textContent = `Automated Audit Thermal Z-Slip`;
  document.getElementById('slip-size-switcher').style.display = 'none';
  document.getElementById('btn-whatsapp-slip').style.display = 'none';
  document.getElementById('btn-raw-escpos-now').style.display = 'none';
  if (document.getElementById('btn-bt-escpos-now')) document.getElementById('btn-bt-escpos-now').style.display = 'none';
  if (document.getElementById('btn-rawbt-android-now')) document.getElementById('btn-rawbt-android-now').style.display = 'none';
  document.getElementById('btn-download-slip-png').style.display = 'none';
  refreshSlipModalPreview();
  openModal('modal-slip');
}

function refreshSlipModalPreview() {
  const container = document.getElementById('slip-preview-container');
  const effectiveSettings = {
    ...State.settings,
    shop_name: shopLabel()
  };
  let html = '';
  if (State.activeSlipMode === 'sale' && State.activeSlipSale) {
    html = window.ThermalEngine.buildSaleSlipHtml(State.activeSlipSale, effectiveSettings, State.activeSlipWidth);
    $('btn-whatsapp-slip').href=window.ThermalEngine.buildWhatsAppReceiptUrl(State.activeSlipSale,effectiveSettings);
  } else if (State.activeSlipMode === 'tag' && State.activeSlipItems) {
    html = window.ThermalEngine.buildItemTagSlipHtml(State.activeSlipItems, effectiveSettings);
  } else if (State.activeSlipMode === 'zreport' && State.activeSlipReport) {
    html = window.ThermalEngine.buildZReportSlipHtml(State.activeSlipReport, effectiveSettings, State.activeSlipClosure);
  }
  container.innerHTML = html;

  document.querySelectorAll('#slip-size-switcher .chip').forEach((c) => {
    c.classList.toggle('active', c.dataset.slipsize === State.activeSlipWidth);
  });
}

function bindSlipModalControls() {
  document.getElementById('btn-close-slip-modal').addEventListener('click', () => closeModal('modal-slip'));

  document.querySelectorAll('#slip-size-switcher .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      State.activeSlipWidth = chip.dataset.slipsize;
      refreshSlipModalPreview();
    });
  });

  document.getElementById('btn-print-slip-now').addEventListener('click', () => {
    const html = document.getElementById('slip-preview-container').innerHTML;
    window.ThermalEngine.printThermalHtml(html);
  });

  document.getElementById('btn-download-slip-png').addEventListener('click', () => {
    if (State.activeSlipSale) {
      window.ThermalEngine.downloadSaleSlipPng(State.activeSlipSale, State.settings);
      showToast(`Saved receipt ${State.activeSlipSale.receipt_no} for ${shopLabel()}.`);
    }
  });

  document.getElementById('btn-raw-escpos-now').addEventListener('click', async () => {
    try {
      if (!window.ThermalEngine.isSerialConnected()) {
        await window.ThermalEngine.connectEscPosSerial();
        renderHeader();
      }
      if (State.activeSlipSale) {
        await window.ThermalEngine.sendRawEscPosSale(State.activeSlipSale, State.settings);
        showToast('Sent directly to ESC/POS Mini Thermal Printer!');
      }
    } catch (err) {
      showToast(err.message, '#f59e0b');
    }
  });
}

// ============================================================================
// TAB 2: SNAP & PRICE UPLOAD STUDIO
// ============================================================================
async function enqueueImageFiles(fileList) {
  const defaultLotId = document.getElementById('snap-default-lot').value;
  const defaultCat = document.getElementById('snap-default-cat').value || (State.categories[0]?.name || 'General');
  const defaultGrade = document.getElementById('snap-default-grade').value;
  const defaultRack = document.getElementById('snap-default-rack').value.trim();

  for (const file of Array.from(fileList)) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const processed = await processImageFileToCompressedDataUrl(file);
      State.snapQueue.push({
        qid: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        image_data: processed.dataUrl,
        color_name: processed.color_name,
        color_hex: processed.color_hex,
        asking_price: '',
        cost_price: '',
        title: '',
        category: defaultCat,
        grade: defaultGrade,
        size_label: 'Free',
        lot_id: defaultLotId,
        qty: 1,
        rack_location: defaultRack
      });
    } catch (err) {
      showToast(`Skipped invalid image: ${err.message}`, '#ef4444');
    }
  }
  window.PosAudio.play('scan', State.soundEnabled);
  renderSnapQueue(true);
}

function getEstimatedUnitCost(qItem) {
  if (qItem.cost_price !== '' && Number(qItem.cost_price) >= 0) return Number(qItem.cost_price);
  if (qItem.lot_id) {
    const lot = State.lots.find((l) => String(l.id) === String(qItem.lot_id));
    if (lot) return Math.round(Number(lot.avg_unit_cost));
  }
  const ask = Number(qItem.asking_price || 0);
  return Math.round(ask * Number(State.settings.default_cost_ratio || 0.42));
}

function renderSnapQueue(focusFirstEmpty = false) {
  const grid = document.getElementById('snap-queue-grid');
  const saveBtn = document.getElementById('btn-save-all-snaps');
  const tagBtn = document.getElementById('btn-save-and-print-tags');
  document.getElementById('snap-queue-count').textContent = State.snapQueue.length;

  saveBtn.style.display = State.snapQueue.length > 0 ? 'inline-flex' : 'none';
  tagBtn.style.display = State.snapQueue.length > 0 ? 'inline-flex' : 'none';

  if (State.snapQueue.length === 0) {
    grid.innerHTML = '';
    return;
  }

  grid.innerHTML = State.snapQueue.map((q, idx) => {
    const estCost = getEstimatedUnitCost(q);
    const askNum = Number(q.asking_price || 0);
    const estProfit = askNum > 0 ? askNum - estCost : 0;
    return `
      <div class="snap-card spotlight-card">
        <div style="position:relative;">
          <img src="${esc(q.image_data)}" class="snap-preview" alt="Item preview" />
          <span class="sku-badge" style="display:inline-flex;align-items:center;gap:6px;">
            <i class="color-dot" style="background:${esc(q.color_hex)}"></i> ${esc(q.color_name)}
          </span>
          <button type="button" class="btn btn-danger" style="position:absolute;top:8px;right:8px;padding:4px 8px;" onclick="removeSnapIdx(${idx})">${icon('x', 13)}</button>
        </div>

        <div>
          <label style="font-size:11px;color:var(--success-text);font-weight:800;display:flex;justify-content:space-between;margin-bottom:4px;">
            <span>SELLING PRICE * (ENTER)</span>
            ${!isRestrictedView() ? `<span id="snap-profit-hint-${idx}" class="mono" style="color:#38bdf8;">${askNum > 0 ? `Profit: ${money(estProfit)}` : 'Auto-Audit'}</span>` : ''}
          </label>
          <input type="number" class="price-hero-input snap-price-field" data-idx="${idx}" value="${esc(q.asking_price)}" min="1" placeholder="e.g. 2400" />
          ${window.BaleTierPricer ? `
            <div class="snap-card-tiers">
              ${window.BaleTierPricer.computeBaleTiers(estCost).map((t) => `
                <button type="button" class="snap-tier-mini" onclick="window.BaleTierPricer.applySingleCardTier(${idx}, ${t.price}, '${esc(t.grade)}')">
                  ${esc(t.short.replace(' Branded', ''))}<strong>${money(t.price)}</strong>
                </button>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <div class="snap-card-row-2" style="display:grid;grid-template-columns:1.4fr 1fr;gap:7px;">
          <select class="input" onchange="handleSnapCatChange(${idx}, this)" style="font-size:12px;padding:7px 8px;">
            ${buildGroupedCategoryOptionsHtml(q.category)}
          </select>
          <select class="input" onchange="updateSnapField(${idx}, 'grade', this.value)" style="font-size:12px;padding:7px 8px;">
            ${['A+ Branded','Grade A','Grade B','Clearance']
              .map((g) => `<option value="${esc(g)}" ${q.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
          </select>
        </div>

        <div class="snap-card-row-3" style="display:grid;grid-template-columns:2fr 1fr 0.8fr;gap:7px;">
          <input type="text" class="input" style="font-size:12px;padding:7px 8px;" placeholder="Title (Auto if blank)" value="${esc(q.title)}" oninput="updateSnapField(${idx}, 'title', this.value)" />
          <input type="text" class="input" style="font-size:12px;padding:7px 8px;" placeholder="Size" value="${esc(q.size_label)}" oninput="updateSnapField(${idx}, 'size_label', this.value)" />
          <input type="number" class="input mono" style="font-size:12px;padding:7px 8px;" placeholder="Qty" min="1" value="${q.qty}" oninput="updateSnapField(${idx}, 'qty', this.value)" />
        </div>
      </div>
    `;
  }).join('');

  const priceInputs = grid.querySelectorAll('.snap-price-field');
  priceInputs.forEach((inp) => {
    const idx = Number(inp.dataset.idx);
    inp.addEventListener('input', () => {
      State.snapQueue[idx].asking_price = inp.value;
      const estCost = getEstimatedUnitCost(State.snapQueue[idx]);
      const ask = Number(inp.value || 0);
      const hint = document.getElementById(`snap-profit-hint-${idx}`);
      if (hint) hint.textContent = ask > 0 ? `Profit: ${money(ask - estCost)}` : 'Auto-Audit';
    });

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const nextInput = priceInputs[idx + 1];
        if (nextInput) { nextInput.focus(); nextInput.select(); }
        else submitSnapQueue(false);
      }
    });
  });

  if (focusFirstEmpty) {
    const emptyInp = Array.from(priceInputs).find((i) => !i.value) || priceInputs[0];
    emptyInp?.focus();
  }
}

window.handleSnapCatChange = function (idx, selectEl) {
  if (selectEl.value === '__ADD_CUSTOM__') {
    selectEl.value = State.snapQueue[idx].category;
    openCustomCategoryStudio(null, (newCatName) => {
      if (State.snapQueue[idx]) State.snapQueue[idx].category = newCatName;
      renderSnapQueue(false);
    });
    return;
  }
  updateSnapField(idx, 'category', selectEl.value);
};

window.removeSnapIdx = function (idx) {
  State.snapQueue.splice(idx, 1);
  renderSnapQueue(false);
};

window.updateSnapField = function (idx, field, val) {
  if (State.snapQueue[idx]) State.snapQueue[idx][field] = val;
};

async function submitSnapQueue(printTagsAfter = false) {
  if (State.snapQueue.length === 0) return;
  const missingPrice = State.snapQueue.findIndex((q) => !q.asking_price || Number(q.asking_price) <= 0);
  if (missingPrice !== -1) {
    window.PosAudio.play('warn', State.soundEnabled);
    showToast(`Enter selling price for Photo #${missingPrice + 1}`, '#f59e0b');
    document.querySelectorAll('.snap-price-field')[missingPrice]?.focus();
    return;
  }

  try {
    const res = await api('/api/items', 'POST', { items: State.snapQueue });
    State.snapQueue = [];
    renderSnapQueue(false);
    await loadBootstrap();
    window.PosAudio.play('sale', State.soundEnabled);
    showToast(`Uploaded ${res.items.length} item(s) to POS!`);
    if (printTagsAfter && res.items.length > 0) openTagSlipModal(res.items);
  } catch (err) {
    showToast(err.message, '#ef4444');
  }
}

function bindSnapControls() {
  const dz = document.getElementById('snap-dropzone');
  const fi = document.getElementById('snap-file-input');
  const nativeCamBtn = document.getElementById('btn-native-phone-cam');
  const nativeCamInp = document.getElementById('snap-camera-capture-input');

  dz.addEventListener('click', () => fi.click());
  fi.addEventListener('change', () => {
    if (fi.files.length) enqueueImageFiles(fi.files);
    fi.value = '';
  });

  if (nativeCamBtn && nativeCamInp) {
    nativeCamBtn.addEventListener('click', () => nativeCamInp.click());
    nativeCamInp.addEventListener('change', () => {
      if (nativeCamInp.files.length) enqueueImageFiles(nativeCamInp.files);
      nativeCamInp.value = '';
    });
  }

  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    if (e.dataTransfer.files.length) enqueueImageFiles(e.dataTransfer.files);
  });

  window.addEventListener('paste', (e) => {
    if (!State.authenticated) return;
    const items = e.clipboardData?.items || [];
    const files = [];
    for (const it of items) {
      if (it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      switchTab('snap');
      enqueueImageFiles(files);
      showToast(`Pasted ${files.length} photo(s)!`);
    }
  });

  document.getElementById('btn-save-all-snaps').addEventListener('click', () => submitSnapQueue(false));
  document.getElementById('btn-save-and-print-tags').addEventListener('click', () => submitSnapQueue(true));

  document.getElementById('btn-start-camera').addEventListener('click', async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      State.cameraStream = stream;
      document.getElementById('camera-video').srcObject = stream;
      document.getElementById('camera-live-panel').style.display = 'block';
    } catch (err) {
      showToast(`Camera unavailable: ${err.message}`, '#ef4444');
    }
  });

  document.getElementById('btn-stop-camera').addEventListener('click', stopCamera);
  document.getElementById('btn-capture-frame').addEventListener('click', () => {
    const vid = document.getElementById('camera-video');
    if (!vid.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = vid.videoWidth;
    canvas.height = vid.videoHeight;
    canvas.getContext('2d').drawImage(vid, 0, 0);
    canvas.toBlob((blob) => {
      if (blob) enqueueImageFiles([new File([blob], `cam_${Date.now()}.jpg`, { type: 'image/jpeg' })]);
    }, 'image/jpeg', 0.88);
  });
}

function stopCamera() {
  if (State.cameraStream) {
    State.cameraStream.getTracks().forEach((t) => t.stop());
    State.cameraStream = null;
  }
  document.getElementById('camera-live-panel').style.display = 'none';
}

// ============================================================================
// TAB 3: EXECUTIVE AUTO-AUDIT DASHBOARD WITH ANIMATED VECTOR CHARTS
// ============================================================================
async function loadAuditReport(period = 'daily', customStart = '', customEnd = '') {
  State.currentAuditPeriod = period;
  document.querySelectorAll('.audit-period-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.period === period);
  });

  if (period==='custom') {
    customStart ||= $('audit-custom-start').value;
    customEnd ||= $('audit-custom-end').value;
    if (!customStart || !customEnd || customStart>customEnd) return showToast('Choose a valid date range.','#be3a39');
  }
  const qs = period === 'custom'
    ? `?period=custom&start=${encodeURIComponent(customStart)}&end=${encodeURIComponent(customEnd)}`
    : `?period=${encodeURIComponent(period)}`;

  const data = await api(`/api/audit${qs}`);
  if (period!==State.currentAuditPeriod || isRestrictedView()) return;
  State.currentAuditData = data;
  renderAuditDashboard(data);
}

function pctDeltaHtml(curr, prev) {
  const c = Number(curr || 0);
  const p = Number(prev || 0);
  if (p === 0 && c === 0) return `<span style="color:var(--text-muted);">Steady vs prior</span>`;
  if (p === 0) return `<span style="color:var(--success-text);font-weight:700;">New growth</span>`;
  const diffPct = Math.round(((c - p) / Math.abs(p)) * 100);
  const color = diffPct >= 0 ? 'var(--success-text)' : 'var(--danger-text)';
  const sign = diffPct >= 0 ? '+' : '';
  return `<span style="color:${color};font-weight:800;">${sign}${diffPct}%</span> vs prior (${money(p)})`;
}

function buildSvgTrendChart(dailyTrend) {
  if (!dailyTrend || dailyTrend.length === 0) {
    return `<div style="padding:40px;text-align:center;color:var(--text-muted);">No transactions in selected period.</div>`;
  }
  const W = 560, H = 235, padL = 52, padR = 16, padT = 18, padB = 34;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const maxVal = Math.max(...dailyTrend.map((d) => Math.max(Number(d.revenue || 0), Number(d.net_profit || 0))), 100);

  const count = dailyTrend.length;
  const slotW = chartW / count;
  const barW = Math.min(34, Math.max(10, slotW * 0.34));

  let gridLines = '';
  for (let i = 0; i <= 4; i++) {
    const y = padT + (chartH * i) / 4;
    const val = Math.round(maxVal * (1 - i / 4));
    gridLines += `
      <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="4 4"/>
      <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10" fill="#8b9bb4" font-family="JetBrains Mono, monospace">${val >= 1000 ? (val / 1000).toFixed(1) + 'k' : val}</text>
    `;
  }

  let bars = '';
  const linePts = [];
  dailyTrend.forEach((d, idx) => {
    const cx = padL + slotW * idx + slotW / 2;
    const revH = Math.max(3, (Number(d.revenue || 0) / maxVal) * chartH);
    const profH = Math.max(3, (Math.max(0, Number(d.net_profit || 0)) / maxVal) * chartH);
    const revY = padT + chartH - revH;
    const profY = padT + chartH - profH;
    const label = (d.day || '').slice(5);
    linePts.push(`${cx.toFixed(1)},${revY.toFixed(1)}`);

    bars += `
      <rect class="svg-bar-anim" style="animation-delay:${idx * 40}ms;" x="${(cx - barW - 2).toFixed(1)}" y="${revY.toFixed(1)}" width="${barW.toFixed(1)}" height="${revH.toFixed(1)}" rx="5" fill="url(#revGrad)"/>
      <rect class="svg-bar-anim" style="animation-delay:${idx * 40 + 60}ms;" x="${(cx + 2).toFixed(1)}" y="${profY.toFixed(1)}" width="${barW.toFixed(1)}" height="${profH.toFixed(1)}" rx="5" fill="url(#profGrad)"/>
      <text x="${cx.toFixed(1)}" y="${H - 11}" text-anchor="middle" font-size="10" fill="#8b9bb4" font-family="JetBrains Mono, monospace">${esc(label)}</text>
    `;
  });

  const trendLine = linePts.length > 1
    ? `<polyline points="${linePts.join(' ')}" fill="none" stroke="#7dd3fc" stroke-width="2" stroke-opacity="0.65" stroke-linecap="round"/>`
    : '';

  return `
    <div style="display:flex;gap:16px;font-size:11.5px;margin-bottom:8px;justify-content:flex-end;">
      <span style="display:inline-flex;align-items:center;gap:6px;"><i style="width:10px;height:10px;border-radius:3px;background:#38bdf8;display:inline-block;"></i> Net Revenue</span>
      <span style="display:inline-flex;align-items:center;gap:6px;"><i style="width:10px;height:10px;border-radius:3px;background:#10b981;display:inline-block;"></i> Pure Net Profit</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      <defs>
        <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#2563eb"/></linearGradient>
        <linearGradient id="profGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34d399"/><stop offset="100%" stop-color="#059669"/></linearGradient>
      </defs>
      ${gridLines}
      ${bars}
      ${trendLine}
    </svg>
  `;
}

function renderAuditDashboard(data) {
  const r = data.report;
  const p = r.pnl;
  const prev = data.previous_pnl || {};
  const d = r.payments_and_drawer;
  const inv = r.live_inventory_audit;

  document.getElementById('audit-period-label').textContent =
    `${r.period.start_date} → ${r.period.end_date} • ${r.period.generated_at}`;

  document.getElementById('audit-smart-insights').innerHTML = (r.smart_insights || []).map((ins) => {
    const ic = ins.type === 'warning' ? 'alert' : (ins.type === 'info' ? 'target' : 'shield');
    const col = ins.type === 'warning' ? 'var(--warning-text)' : (ins.type === 'info' ? '#38bdf8' : 'var(--success-text)');
    return `
      <div class="insight-card spotlight-card ${esc(ins.type)}">
        <div style="color:${col};margin-top:2px;">${icon(ic, 19)}</div>
        <div>
          <div style="font-size:12.8px;font-weight:800;color:var(--text-main);">${esc(ins.title)}</div>
          <div style="font-size:11.8px;color:var(--text-soft);margin-top:2px;line-height:1.45;">${esc(ins.detail)}</div>
        </div>
      </div>
    `;
  }).join('');

  document.getElementById('audit-kpi-grid').innerHTML = `
    <div class="kpi-card spotlight-card" style="--kpi-accent:linear-gradient(90deg,#2563eb,#38bdf8);">
      <div class="kpi-label"><span>Net Sales Revenue</span><span>${icon('trendUp', 15)}</span></div>
      <div class="kpi-val" style="color:#38bdf8;">${money(p.net_sales_revenue)}</div>
      <div class="kpi-sub">${p.transactions_count} slips • ${p.items_sold_count} pcs sold</div>
      <div class="kpi-sub" style="font-size:11px;">${pctDeltaHtml(p.net_sales_revenue, prev.net_sales_revenue)}</div>
    </div>
    <div class="kpi-card spotlight-card" style="--kpi-accent:linear-gradient(90deg,#059669,#34d399);animation-delay:40ms;">
      <div class="kpi-label"><span>Pure Take-Home Profit</span><span>${icon('shield', 15)}</span></div>
      <div class="kpi-val" style="color:${p.pure_net_profit >= 0 ? 'var(--success-text)' : 'var(--danger-text)'};">${money(p.pure_net_profit)}</div>
      <div class="kpi-sub">Net Margin: <strong>${p.net_margin_pct}%</strong></div>
      <div class="kpi-sub" style="font-size:11px;">${pctDeltaHtml(p.pure_net_profit, prev.pure_net_profit)}</div>
    </div>
    <div class="kpi-card spotlight-card" style="--kpi-accent:linear-gradient(90deg,#d97706,#fbbf24);animation-delay:80ms;">
      <div class="kpi-label"><span>Bargain Discount Audit</span><span>${icon('tags', 15)}</span></div>
      <div class="kpi-val" style="color:var(--warning-text);">${money(p.total_discounts_given)}</div>
      <div class="kpi-sub">Leakage: <strong>${p.discount_leakage_pct}%</strong> of Asking</div>
      <div class="kpi-sub" style="font-size:11px;">Asking Sold: ${money(p.gross_asking_sales)}</div>
    </div>
    <div class="kpi-card spotlight-card" style="--kpi-accent:linear-gradient(90deg,#10b981,#06b6d4);animation-delay:120ms;">
      <div class="kpi-label"><span>Expected Drawer Cash</span><span>${icon('cash', 15)}</span></div>
      <div class="kpi-val">${money(d.expected_cash_in_drawer)}</div>
      <div class="kpi-sub">Float ${money(d.opening_cash_float)} + Cash In − Exp</div>
    </div>
    <div class="kpi-card spotlight-card" style="--kpi-accent:linear-gradient(90deg,#7c3aed,#c084fc);animation-delay:160ms;">
      <div class="kpi-label"><span>Digital Wallets &amp; Bank</span><span>${icon('wallet', 15)}</span></div>
      <div class="kpi-val" style="color:#a78bfa;">${money(d.digital_sales_collected + d.khata_digital_recovered)}</div>
      <div class="kpi-sub">EP: ${money(d.easypaisa_total)} • JC: ${money(d.jazzcash_total)}</div>
    </div>
    <div class="kpi-card spotlight-card" style="--kpi-accent:linear-gradient(90deg,#ec4899,#f43f5e);animation-delay:200ms;">
      <div class="kpi-label"><span>Active Rack Valuation</span><span>${icon('bale', 15)}</span></div>
      <div class="kpi-val">${money(inv.asking_value)}</div>
      <div class="kpi-sub">${inv.available_units} pcs • Profit: <strong style="color:var(--success-text);">${money(inv.projected_unrealized_profit)}</strong></div>
    </div>
  `;

  document.getElementById('audit-pnl-table').innerHTML = `
    <tbody>
      <tr><td>Gross Asking Value Sold (${p.items_sold_count} pcs)</td><td class="mono" style="text-align:right;font-weight:700;">${money(p.gross_asking_sales)}</td></tr>
      <tr><td style="color:var(--warning-text);">(−) Counter Bargain &amp; Bill Discounts (${p.discount_leakage_pct}%)</td><td class="mono" style="text-align:right;color:var(--warning-text);">- ${money(p.total_discounts_given)}</td></tr>
      <tr><td>(=) <strong>Net Realized Sales Revenue</strong></td><td class="mono" style="text-align:right;font-weight:800;color:#38bdf8;">${money(p.net_sales_revenue)}</td></tr>
      <tr><td style="color:var(--text-muted);">(−) Cost of Goods Sold (Auto COGS)</td><td class="mono" style="text-align:right;color:var(--text-muted);">- ${money(p.total_cogs)}</td></tr>
      <tr><td>(=) <strong>Gross Merchandise Profit</strong></td><td class="mono" style="text-align:right;font-weight:700;color:var(--success-text);">${money(p.gross_merchandise_profit)}</td></tr>
      <tr><td style="color:var(--danger-text);">(−) Operating Shop Expenses</td><td class="mono" style="text-align:right;color:var(--danger-text);">- ${money(p.total_expenses)}</td></tr>
      <tr style="background:var(--success-bg);font-size:14.5px;">
        <td><strong>(=) PURE NET PROFIT (${p.net_margin_pct}% Margin)</strong></td>
        <td class="mono" style="text-align:right;font-weight:900;color:${p.pure_net_profit >= 0 ? 'var(--success-text)' : 'var(--danger-text)'};">${money(p.pure_net_profit)}</td>
      </tr>
      <tr><td style="font-size:12px;color:var(--text-muted);">Stock Uploaded in Period (${r.uploads_in_period.units_uploaded} pcs)</td><td class="mono" style="text-align:right;font-size:12px;color:var(--text-muted);">${money(r.uploads_in_period.asking_value_uploaded)}</td></tr>
    </tbody>
  `;

  document.getElementById('audit-drawer-table').innerHTML = `
    <tbody>
      <tr><td>Opening Cash Float in Drawer</td><td class="mono" style="text-align:right;">${money(d.opening_cash_float)}</td></tr>
      <tr><td>(+) Cash Sales Collected</td><td class="mono" style="text-align:right;color:var(--success-text);">+ ${money(d.cash_sales_collected)}</td></tr>
      <tr><td>(+) Udhaar Khata Recovered in Cash</td><td class="mono" style="text-align:right;color:var(--success-text);">+ ${money(d.khata_cash_recovered)}</td></tr>
      <tr><td>(−) Cash Paid for Shop Expenses</td><td class="mono" style="text-align:right;color:var(--danger-text);">- ${money(d.cash_expenses_paid)}</td></tr>
      <tr style="background:rgba(56,189,248,0.13);font-weight:800;">
        <td>EXPECTED PHYSICAL CASH IN DRAWER</td>
        <td class="mono" style="text-align:right;color:#38bdf8;">${money(d.expected_cash_in_drawer)}</td>
      </tr>
      <tr><td>EasyPaisa / JazzCash / Bank Wallets</td><td class="mono" style="text-align:right;">${money(d.easypaisa_total + d.jazzcash_total + d.bank_total)}</td></tr>
      <tr><td>Customer Khata Receivable (Due TO Shop)</td><td class="mono" style="text-align:right;color:var(--warning-text);font-weight:700;">${money(d.total_udhaar_receivable_all_time)}</td></tr>
      <tr><td>Wholesale Bale Payable (Owed BY Shop)</td><td class="mono" style="text-align:right;color:var(--danger-text);font-weight:700;">${money(d.total_supplier_payable_all_time || 0)}</td></tr>
    </tbody>
  `;

  document.getElementById('audit-daily-chart').innerHTML = buildSvgTrendChart(r.daily_trend);

  const catWrap = document.getElementById('audit-category-table-wrap');
  if (!r.category_breakdown || r.category_breakdown.length === 0) {
    catWrap.innerHTML = `<div style="padding:36px;text-align:center;color:var(--text-muted);">No category sales in selected period.</div>`;
  } else {
    const maxCatRev = Math.max(...r.category_breakdown.map((c) => Number(c.revenue || 0)), 1);
    catWrap.innerHTML = `
      <table class="data-table">
        <thead><tr><th>Category</th><th>Sold</th><th>Revenue</th><th>Profit</th></tr></thead>
        <tbody>
          ${r.category_breakdown.map((c) => {
            const meta = getCategoryMeta(c.category);
            const shareW = Math.max(6, Math.round((Number(c.revenue || 0) / maxCatRev) * 100));
            return `
              <tr>
                <td>
                  <div style="display:flex;align-items:center;gap:7px;">
                    <span style="color:${esc(meta.accent_color)};display:inline-flex;">${icon(meta.icon_key, 15)}</span>
                    <strong>${esc(c.category)}</strong>
                  </div>
                  <div style="height:4px;background:var(--bg-input);border-radius:99px;margin-top:5px;overflow:hidden;">
                    <div style="height:100%;width:${shareW}%;background:${esc(meta.accent_color)};border-radius:99px;"></div>
                  </div>
                </td>
                <td class="mono">${c.units_sold}</td>
                <td class="mono">${money(c.revenue)}</td>
                <td class="mono" style="color:var(--success-text);font-weight:800;">${money(c.profit)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  const cashWrap = document.getElementById('audit-cashier-wrap');
  if (!r.cashier_breakdown || r.cashier_breakdown.length === 0) {
    cashWrap.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);">No counter transactions in this window yet.</div>`;
  } else {
    cashWrap.innerHTML = `
      <table class="data-table">
        <thead><tr><th>Staff Member</th><th>Slips</th><th>Pieces</th><th>Net Revenue</th><th>Discounts</th><th>Gross Profit</th></tr></thead>
        <tbody>
          ${r.cashier_breakdown.map((cb) => `
            <tr>
              <td><strong>${esc(cb.cashier_name)}</strong></td>
              <td class="mono">${cb.bills_count}</td>
              <td class="mono">${cb.items_sold} pcs</td>
              <td class="mono" style="color:#38bdf8;font-weight:700;">${money(cb.revenue)}</td>
              <td class="mono" style="color:var(--warning-text);">${money(cb.discounts_given)}</td>
              <td class="mono" style="color:var(--success-text);font-weight:800;">${money(cb.gross_profit)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  const b = inv.aging_buckets;
  document.getElementById('audit-aging-buckets').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(195px,1fr));gap:10px;">
      <div style="background:var(--bg-input);padding:11px 14px;border-radius:12px;border-left:4px solid #10b981;">
        <div style="font-size:10.5px;color:var(--text-muted);font-weight:700;">FRESH (0–7 DAYS)</div>
        <div class="mono" style="font-size:15.5px;font-weight:800;margin-top:3px;">${b.fresh_0_7.count} pcs • ${money(b.fresh_0_7.value)}</div>
      </div>
      <div style="background:var(--bg-input);padding:11px 14px;border-radius:12px;border-left:4px solid #38bdf8;">
        <div style="font-size:10.5px;color:var(--text-muted);font-weight:700;">ACTIVE (8–14 DAYS)</div>
        <div class="mono" style="font-size:15.5px;font-weight:800;margin-top:3px;">${b.moderate_8_14.count} pcs • ${money(b.moderate_8_14.value)}</div>
      </div>
      <div style="background:var(--bg-input);padding:11px 14px;border-radius:12px;border-left:4px solid #f59e0b;">
        <div style="font-size:10.5px;color:var(--text-muted);font-weight:700;">AGING (15–30 DAYS)</div>
        <div class="mono" style="font-size:15.5px;font-weight:800;color:var(--warning-text);margin-top:3px;">${b.aging_15_30.count} pcs • ${money(b.aging_15_30.value)}</div>
      </div>
      <div style="background:var(--bg-input);padding:11px 14px;border-radius:12px;border-left:4px solid #ef4444;">
        <div style="font-size:10.5px;color:var(--text-muted);font-weight:700;">DEAD STOCK (30+ DAYS)</div>
        <div class="mono" style="font-size:15.5px;font-weight:800;color:var(--danger-text);margin-top:3px;">${b.dead_30_plus.count} pcs • ${money(b.dead_30_plus.value)}</div>
      </div>
    </div>
  `;

  const agingListEl = document.getElementById('audit-aging-list');
  if (!inv.aging_alerts || inv.aging_alerts.length === 0) {
    agingListEl.innerHTML = `<div style="font-size:12.8px;color:var(--success-text);display:flex;align-items:center;gap:7px;">${icon('check', 16)} 100% of rack stock is fresh (&lt; 15 days).</div>`;
  } else {
    agingListEl.innerHTML = `
      <table class="data-table">
        <thead><tr><th>SKU</th><th>Item</th><th>Age</th><th>Asking</th><th>Cost</th><th>Action</th></tr></thead>
        <tbody>
          ${inv.aging_alerts.map((a) => `
            <tr>
              <td class="mono"><strong>${esc(a.sku)}</strong></td>
              <td>${esc(a.title)}</td>
              <td><span class="badge ${a.age_days > 30 ? 'badge-red' : 'badge-amber'}">${a.age_days}d</span></td>
              <td class="mono">${money(a.asking_price)}</td>
              <td class="mono">${money(a.cost_price)}</td>
              <td><button class="btn btn-warning" style="padding:4px 10px;font-size:11px;" onclick="markdownSingleItem(${a.id}, 20)">-20%</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  document.getElementById('audit-logs-table').innerHTML = `
    <thead><tr><th>Timestamp</th><th>Event</th><th>User</th><th>Ref</th><th>Summary</th></tr></thead>
    <tbody>
      ${(data.audit_logs || []).map((l) => {
        const badgeCls = l.severity === 'ALERT' ? 'badge-red' : (l.severity === 'WARN' ? 'badge-amber' : 'badge-green');
        return `
          <tr>
            <td class="mono" style="white-space:nowrap;color:var(--text-muted);font-size:11.5px;">${esc(l.created_at)}</td>
            <td><span class="badge ${badgeCls}">${esc(l.event_type)}</span></td>
            <td>${esc(l.actor)}</td>
            <td class="mono" style="color:#38bdf8;">${esc(l.entity_ref)}</td>
            <td>${esc(l.summary)}</td>
          </tr>
        `;
      }).join('')}
    </tbody>
  `;
}

window.markdownSingleItem = async function (itemId, pct) {
  await api('/api/items/markdown', 'POST', { item_ids: [itemId], discount_pct: pct });
  await loadBootstrap();
  await loadAuditReport(State.currentAuditPeriod);
  showToast(`Applied -${pct}% clearance markdown!`);
};

function bindAuditControls() {
  document.querySelectorAll('.audit-period-btn').forEach((btn) => {
    btn.addEventListener('click', () => loadAuditReport(btn.dataset.period));
  });

  document.getElementById('btn-audit-custom').addEventListener('click', () => {
    const s = document.getElementById('audit-custom-start').value;
    const e = document.getElementById('audit-custom-end').value;
    if (!s || !e || s>e) return showToast('Select start and end dates', '#f59e0b');
    loadAuditReport('custom', s, e);
  });

  document.getElementById('btn-print-z-slip').addEventListener('click', () => {
    if (State.currentAuditData) openZReportSlipModal(State.currentAuditData.report);
  });

  document.getElementById('btn-open-day-close').addEventListener('click', async () => {
    const todayData = await api('/api/audit?period=daily');
    const exp = todayData.report.payments_and_drawer.expected_cash_in_drawer;
    document.getElementById('zc-expected-cash').textContent = money(exp);
    document.getElementById('zc-counted-cash').value = cents(exp);
    openModal('modal-day-close');
  });

  document.getElementById('form-day-close').addEventListener('submit', async (e) => {
    e.preventDefault();
    const counted = Number(document.getElementById('zc-counted-cash').value || 0);
    const notes = document.getElementById('zc-notes').value.trim();
    const res = await api('/api/day-close', 'POST', { counted_cash: counted, notes });
    closeModal('modal-day-close');
    await loadBootstrap();
    await loadAuditReport(State.currentAuditPeriod);
    openZReportSlipModal(res.report, res.closure);
    showToast('Drawer count saved.');
  });

  document.getElementById('btn-markdown-aging-20').addEventListener('click', async () => {
    if(!confirm('Reduce current prices by 20% for all available stock aged 15 days or more?')) return;
    const res = await api('/api/items/markdown', 'POST', { min_age_days: 15, discount_pct: 20 });
    await loadBootstrap();
    await loadAuditReport(State.currentAuditPeriod);
    showToast(`Marked down ${res.updatedCount} item(s) by -20%!`);
  });

  document.getElementById('btn-markdown-aging-35').addEventListener('click', async () => {
    if(!confirm('Reduce current prices by 35% for all available stock aged 30 days or more?')) return;
    const res = await api('/api/items/markdown', 'POST', { min_age_days: 30, discount_pct: 35 });
    await loadBootstrap();
    await loadAuditReport(State.currentAuditPeriod);
    showToast(`Clearance markdown (-35%) applied to ${res.updatedCount} item(s)!`);
  });

  document.getElementById('btn-export-audit-csv').addEventListener('click', () => {
    if (!State.currentAuditData) return;
    const r = State.currentAuditData.report;
    const p = r.pnl;
    const d = r.payments_and_drawer;
    const sName = shopLabel();
    const rows = [
      [sName + ' — Automated Audit Report', `${r.period.start_date} to ${r.period.end_date}`],
      ['Metric', 'Value'],
      ['Transactions / Slips', p.transactions_count],
      ['Total Pieces Sold', p.items_sold_count],
      ['Gross Asking Sales', p.gross_asking_sales],
      ['Total Bargain Discounts', p.total_discounts_given],
      ['Discount Leakage %', p.discount_leakage_pct + '%'],
      ['Net Sales Revenue', p.net_sales_revenue],
      ['Cost of Goods Sold (COGS)', p.total_cogs],
      ['Gross Merchandise Profit', p.gross_merchandise_profit],
      ['Shop Operating Expenses', p.total_expenses],
      ['Pure Net Profit', p.pure_net_profit],
      ['Net Profit Margin %', p.net_margin_pct + '%'],
      ['Expected Cash in Drawer', d.expected_cash_in_drawer],
      ['EasyPaisa Total', d.easypaisa_total],
      ['JazzCash Total', d.jazzcash_total],
      ['Bank Total', d.bank_total],
      ['Customer Udhaar Receivable', d.total_udhaar_receivable_all_time],
      ['Supplier Bale Payable', d.total_supplier_payable_all_time || 0]
    ];
    const csv = rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF',csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${shopFileName(sName)}_audit_${r.period.start_date}_${r.period.end_date}.csv`;
    a.click();
  });
}

// ============================================================================
// TAB 4: BALES / LOTS ROI & LIVE SVG PORTFOLIO RING GAUGE
// ============================================================================
async function refreshLotsAudit() {
  const res = await api('/api/lots');
  renderLotsRoiCards(res.lots || []);
}

function renderLotsTab() {
  if (State.todayAudit && State.todayAudit.lots_roi_audit) {
    renderLotsRoiCards(State.todayAudit.lots_roi_audit);
  }
}

function renderLotsPortfolioSummary(lotsAudit) {
  const box = document.getElementById('lots-portfolio-summary');
  if (!box) return;

  const totalInvested = lotsAudit.reduce((a, b) => a + Number(b.total_cost || 0), 0);
  const totalRecovered = lotsAudit.reduce((a, b) => a + Number(b.realized_revenue || 0), 0);
  const totalRackLeft = lotsAudit.reduce((a, b) => a + Number(b.unsold_asking_value || 0), 0);
  const totalSupplierDue = lotsAudit.reduce((a, b) => a + Number(b.balance_due || 0), 0);
  const recPct = totalInvested > 0 ? Math.min(100, Math.round((totalRecovered / totalInvested) * 100)) : 0;

  const r = 56;
  const circ = 2 * Math.PI * r;
  const offset = circ - (recPct / 100) * circ;

  box.innerHTML = `
    <div class="panel-header">
      <div class="panel-title"><span class="title-icon-box" data-icon="target">${icon('target', 17)}</span> Live Bale Capital Portfolio</div>
      <span class="badge badge-blue mono">${lotsAudit.length} Bales</span>
    </div>
    <div style="display:flex;align-items:center;gap:22px;flex-wrap:wrap;padding:6px 0;">
      <svg width="144" height="144" viewBox="0 0 140 140" style="flex-shrink:0;">
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#10b981"/>
          </linearGradient>
        </defs>
        <circle cx="70" cy="70" r="${r}" fill="none" stroke="rgba(148,163,184,0.15)" stroke-width="12"/>
        <circle cx="70" cy="70" r="${r}" fill="none" stroke="url(#ringGrad)" stroke-width="12" stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" transform="rotate(-90 70 70)"/>
        <text x="70" y="67" text-anchor="middle" font-size="22" font-weight="800" fill="currentColor" font-family="JetBrains Mono, monospace">${recPct}%</text>
        <text x="70" y="85" text-anchor="middle" font-size="9.5" font-weight="700" fill="#8b9bb4" font-family="JetBrains Mono, monospace">RECOVERED</text>
      </svg>

      <div style="flex:1;min-width:190px;display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div style="background:var(--bg-input);padding:11px 13px;border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:10px;color:var(--text-muted);font-weight:700;">CAPITAL INVESTED</div>
          <div class="mono" style="font-size:15px;font-weight:800;margin-top:3px;">${money(totalInvested)}</div>
        </div>
        <div style="background:var(--bg-input);padding:11px 13px;border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:10px;color:var(--text-muted);font-weight:700;">CASH RECOVERED</div>
          <div class="mono" style="font-size:15px;font-weight:800;color:var(--success-text);margin-top:3px;">${money(totalRecovered)}</div>
        </div>
        <div style="background:var(--bg-input);padding:11px 13px;border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:10px;color:var(--text-muted);font-weight:700;">ON-RACK VALUE</div>
          <div class="mono" style="font-size:15px;font-weight:800;color:#38bdf8;margin-top:3px;">${money(totalRackLeft)}</div>
        </div>
        <div style="background:var(--bg-input);padding:11px 13px;border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:10px;color:var(--text-muted);font-weight:700;">SUPPLIER PAYABLE</div>
          <div class="mono" style="font-size:15px;font-weight:800;color:${totalSupplierDue > 0 ? 'var(--danger-text)' : 'var(--success-text)'};margin-top:3px;">${money(totalSupplierDue)}</div>
        </div>
      </div>
    </div>
  `;
}

function renderLotsRoiCards(lotsAudit) {
  renderLotsPortfolioSummary(lotsAudit || []);
  const wrap = document.getElementById('lots-roi-cards');
  if (!lotsAudit || lotsAudit.length === 0) {
    wrap.innerHTML = `<div style="color:var(--text-muted);padding:24px;">No Bales registered yet.</div>`;
    return;
  }

  wrap.innerHTML = lotsAudit.map((l) => {
    const pct = Math.min(100, Math.max(0, Number(l.recovery_pct || 0)));
    const meta = getCategoryMeta(l.category);
    const balDue = Number(l.balance_due || 0);
    return `
      <div class="snap-card spotlight-card">
        <div style="display:flex;justify-content:space-between;align-items:start;gap:8px;">
          <div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="badge badge-blue mono">${esc(l.code)}</span>
              <span style="font-size:11.5px;color:${esc(meta.accent_color)};display:inline-flex;align-items:center;gap:4px;">${icon(meta.icon_key, 13)} ${esc(l.category)}</span>
            </div>
            <div style="font-size:15px;font-weight:800;margin-top:6px;">${esc(l.name)}</div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${esc(l.supplier_name || 'Direct')} • <strong class="mono">${money(l.avg_unit_cost)}/pc</strong></div>
          </div>
          <span class="badge ${l.is_breakeven ? 'badge-green' : 'badge-amber'}">
            ${l.is_breakeven ? 'BREAKEVEN +' : `${l.recovery_pct}%`}
          </span>
        </div>

        <div class="progress-track" style="margin:6px 0;">
          <div class="progress-fill" style="width:${pct}%;"></div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;background:var(--bg-input);padding:11px;border-radius:10px;border:1px solid var(--border);">
          <div>Bale Cost:<br/><strong class="mono">${money(l.total_cost)}</strong></div>
          <div>Recovered:<br/><strong class="mono" style="color:var(--success-text);">${money(l.realized_revenue)}</strong></div>
          <div>Unpacked / Sold:<br/><strong class="mono">${l.uploaded_pieces} / ${l.sold_pieces} of ${l.expected_pieces}</strong></div>
          <div>Supplier Due:<br/><strong class="mono" style="color:${balDue > 0 ? 'var(--danger-text)' : 'var(--success-text)'};">${balDue > 0 ? money(balDue) : 'Settled'}</strong></div>
        </div>

        <div style="font-size:12px;display:flex;justify-content:space-between;align-items:center;padding-top:4px;flex-wrap:wrap;gap:6px;">
          <span>Net Position: <strong class="mono" style="color:${l.net_cash_position >= 0 ? 'var(--success-text)' : 'var(--warning-text)'};">${signedMoney(l.net_cash_position)}</strong></span>
          ${balDue > 0
            ? `<button class="btn btn-warning" style="padding:4px 10px;font-size:11px;" onclick="openPaySupplierModal(${l.id}, '${esc(l.code)}', ${balDue})">${icon('cash', 13)} Pay Supplier</button>`
            : `<span style="color:var(--text-muted);">Rack Left: <strong class="mono">${money(l.unsold_asking_value)}</strong></span>`}
        </div>
      </div>
    `;
  }).join('');
}

window.openPaySupplierModal = function (lotId, code, balanceDue) {
  document.getElementById('khata-modal-title').textContent = `Pay Supplier • ${code}`;
  document.getElementById('khata-modal-body').innerHTML = `
    <form id="form-pay-supplier" style="display:flex;flex-direction:column;gap:12px;">
      <div style="font-size:13px;color:var(--text-soft);">Balance Payable on <strong>${esc(code)}</strong>: <strong class="mono" style="color:var(--danger-text);">${money(balanceDue)}</strong></div>
      <input type="number" id="sp-amount" class="price-hero-input" required min="1" max="${balanceDue}" value="${balanceDue}" />
      <button type="submit" class="btn btn-success btn-lg">${icon('check', 16)} Record Payment</button>
    </form>
  `;
  openModal('modal-khata');
  document.getElementById('form-pay-supplier').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api(`/api/lots/${lotId}/pay`, 'POST', { amount: Number(document.getElementById('sp-amount').value) });
    closeModal('modal-khata');
    await loadBootstrap();
    await refreshLotsAudit();
    showToast(`Supplier payment recorded on ${code}!`);
  });
};

function bindLotsControls() {
  const costEl = document.getElementById('lot-cost');
  const trEl = document.getElementById('lot-transport');
  const paidEl = document.getElementById('lot-paid');
  const pcsEl = document.getElementById('lot-pieces');

  const updateAvg = () => {
    const total = Number(costEl.value || 0) + Number(trEl.value || 0);
    const pcs = Math.max(1, Number(pcsEl.value || 1));
    const paid = paidEl.value !== '' ? Math.min(total, Number(paidEl.value || 0)) : total;
    const due = Math.max(0, total - paid);
    document.getElementById('lot-avg-preview').textContent =
      `${money(total / pcs)} / pc ${due > 0 ? `• Due: ${money(due)}` : '• Paid Full'}`;
  };
  [costEl, trEl, paidEl, pcsEl].forEach((el) => el.addEventListener('input', updateAvg));

  document.getElementById('form-add-lot').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/lots', 'POST', {
      name: document.getElementById('lot-name').value.trim(),
      supplier_name: document.getElementById('lot-supplier').value.trim(),
      category: document.getElementById('lot-category').value,
      purchase_cost: Number(costEl.value || 0),
      transport_cost: Number(trEl.value || 0),
      amount_paid: paidEl.value !== '' ? Number(paidEl.value) : undefined,
      expected_pieces: Number(pcsEl.value || 1)
    });
    e.target.reset();
    document.getElementById('lot-transport').value = 1500;
    document.getElementById('lot-pieces').value = 40;
    updateAvg();
    await loadBootstrap();
    await refreshLotsAudit();
    showToast('Bale registered!');
  });
}

// ============================================================================
// TAB 5: FULL STOCK CATALOG, FULL ITEM EDITOR & MINI PRICE TAG PRINTING
// ============================================================================
function renderInventoryTable() {
  const q = (document.getElementById('inv-search')?.value || '').trim().toLowerCase();
  const st = document.getElementById('inv-status-filter')?.value || 'available';

  const rows = State.items.filter((it) => {
    if (st==='low') { if(!lowItem(it))return false; }
    else if(st==='aging') {if(!agedItem(it))return false;}
    else if (st !== 'all' && it.status !== st) return false;
    if (q) {
      const hay = `${it.sku} ${it.title} ${it.category} ${it.rack_location} ${it.lot_code || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const restricted = isRestrictedView();
  State.exportRows=rows;
  const tbl = document.getElementById('inventory-table');
  tbl.innerHTML = `
    <thead>
      <tr>
        <th><input type="checkbox" id="chk-all-tags" /></th>
        <th>Photo</th>
        <th>SKU</th>
        <th>Item &amp; Bale</th>
        <th>Category</th>
        <th>Asking Price</th>
        ${!restricted ? '<th>Auto Cost</th>' : ''}
        <th>Qty</th>
        <th>Status</th>
        <th>Actions</th>
      </tr>
    </thead>
    <tbody>
      ${rows.map((it) => {
        const meta = getCategoryMeta(it.category);
        return `
          <tr>
            <td><input type="checkbox" class="chk-tag-item" data-id="${it.id}" ${State.selectedTagIds.has(it.id) ? 'checked' : ''} /></td>
            <td><img src="${esc(it.image_url || '')}" style="width:42px;height:42px;border-radius:8px;object-fit:cover;background:#080f1f;" alt="" /></td>
            <td class="mono" style="font-weight:800;color:#38bdf8;">${esc(it.sku)}</td>
            <td>
              <strong>${esc(it.title)}</strong>
              <div style="font-size:11px;color:var(--text-muted);">${it.lot_code ? `Bale: ${esc(it.lot_code)}` : 'Direct'} ${it.rack_location ? `• ${esc(it.rack_location)}` : ''}</div>
            </td>
            <td>
              <span style="display:inline-flex;align-items:center;gap:5px;">
                <span style="color:${esc(meta.accent_color)};display:inline-flex;">${icon(meta.icon_key, 14)}</span>
                <span>${esc(it.category)}</span>
              </span>
              <span class="badge badge-blue" style="margin-left:4px;">${esc(it.grade)}</span>
            </td>
            <td>
              <input type="number" class="input mono" style="width:94px;padding:5px 8px;font-weight:800;color:var(--success-text);" value="${it.asking_price}" onchange="quickEditItemPrice(${it.id}, this.value)" />
            </td>
            ${!restricted ? `<td class="mono" style="color:var(--text-muted);">${money(it.cost_price)}</td>` : ''}
            <td class="mono">${it.qty_available} / ${it.qty_total}</td>
            <td><span class="badge ${it.status === 'available' ? 'badge-green' : 'badge-amber'}">${esc(it.status)}</span></td>
            <td style="display:flex;gap:5px;">
              <button class="btn btn-ghost" style="padding:5px 8px;font-size:11px;" onclick="openEditItemModal(${it.id})" title="Edit">${icon('edit', 13)}</button>
              <button class="btn btn-ghost" style="padding:5px 8px;font-size:11px;" onclick="printSingleItemTag(${it.id})">${icon('tags', 13)} Tag</button>
              ${!restricted ? `<button class="btn btn-danger" style="padding:5px 8px;font-size:11px;" onclick="archiveItem(${it.id})">${icon('trash', 13)}</button>` : ''}
            </td>
          </tr>
        `;
      }).join('')}
    </tbody>
  `;

  tbl.querySelectorAll('.chk-tag-item').forEach((chk) => {
    chk.addEventListener('change', () => {
      const id = Number(chk.dataset.id);
      if (chk.checked) State.selectedTagIds.add(id);
      else State.selectedTagIds.delete(id);
    });
  });

  document.getElementById('chk-all-tags')?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    rows.forEach((r) => {
      if (checked) State.selectedTagIds.add(r.id);
      else State.selectedTagIds.delete(r.id);
    });
    renderInventoryTable();
  });
}

window.openEditItemModal = function (itemId) {
  const it = State.items.find((x) => x.id === itemId);
  if (!it) return;
  const restricted = isRestrictedView();
  document.getElementById('khata-modal-title').textContent = `Edit Item • ${it.sku}`;
  document.getElementById('khata-modal-body').innerHTML = `
    <form id="form-edit-item" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
      <div style="grid-column:span 2;">
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">ITEM TITLE</label>
        <input type="text" id="ei-title" class="input" style="width:100%;" value="${esc(it.title)}" required />
      </div>
      <div>
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">CATEGORY</label>
        <select id="ei-cat" class="input" style="width:100%;">${buildGroupedCategoryOptionsHtml(it.category)}</select>
      </div>
      <div>
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">GRADE</label>
        <select id="ei-grade" class="input" style="width:100%;">
          ${['A+ Branded','Grade A','Grade B','Clearance'].map((g) => `<option value="${g}" ${it.grade === g ? 'selected' : ''}>${g}</option>`).join('')}
        </select>
      </div>
      <div>
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">ASKING PRICE</label>
        <input type="number" id="ei-price" class="input mono" style="width:100%;" value="${it.asking_price}" required />
      </div>
      ${!restricted ? `
      <div>
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">UNIT COST</label>
        <input type="number" id="ei-cost" class="input mono" style="width:100%;" value="${it.cost_price}" />
      </div>` : ''}
      <div>
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">AVAILABLE QTY</label>
        <input type="number" id="ei-qty" class="input mono" style="width:100%;" min="0" value="${it.qty_available}" />
      </div>
      <div>
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">RACK / LOCATION</label>
        <input type="text" id="ei-rack" class="input" style="width:100%;" value="${esc(it.rack_location || '')}" />
      </div>
      <div style="grid-column:span 2;">
        <label style="font-size:11px;color:var(--text-muted);font-weight:700;">REPLACE PHOTO (OPTIONAL)</label>
        <input type="file" id="ei-photo" accept="image/*" class="input" style="width:100%;" />
      </div>
      <div style="grid-column:span 2;">
        <button type="submit" class="btn btn-success btn-lg">${icon('check', 16)} Save Changes</button>
      </div>
    </form>
  `;
  openModal('modal-khata');
  document.getElementById('form-edit-item').addEventListener('submit', async (e) => {
    e.preventDefault();
    let imgData = undefined;
    const f = document.getElementById('ei-photo').files[0];
    if (f) imgData = (await processImageFileToCompressedDataUrl(f)).dataUrl;

    await api(`/api/items/${it.id}`, 'PUT', {
      title: document.getElementById('ei-title').value.trim(),
      category: document.getElementById('ei-cat').value,
      grade: document.getElementById('ei-grade').value,
      asking_price: Number(document.getElementById('ei-price').value),
      cost_price: !restricted ? Number(document.getElementById('ei-cost').value) : undefined,
      qty_available: Number(document.getElementById('ei-qty').value),
      rack_location: document.getElementById('ei-rack').value.trim(),
      image_data: imgData
    });
    closeModal('modal-khata');
    await loadBootstrap();
    showToast(`Updated ${it.sku}!`);
  });
};

window.quickEditItemPrice = async function (itemId, newPrice) {
  await api(`/api/items/${itemId}`, 'PUT', { asking_price: Number(newPrice) });
  await loadBootstrap();
  showToast('Price updated!');
};

window.printSingleItemTag = function (itemId) {
  const it = State.items.find((i) => i.id === itemId);
  if (it) openTagSlipModal([it]);
};

window.archiveItem = async function (itemId) {
  if (!confirm('Archive/remove this item from active rack?')) return;
  await api(`/api/items/${itemId}`, 'DELETE');
  await loadBootstrap();
  showToast('Item archived');
};

function bindInventoryControls() {
  document.getElementById('inv-search').addEventListener('input', renderInventoryTable);
  document.getElementById('inv-status-filter').addEventListener('change', renderInventoryTable);
  document.getElementById('btn-print-selected-tags').addEventListener('click', () => {
    const chosen = State.items.filter((i) => State.selectedTagIds.has(i.id));
    if (chosen.length === 0) return showToast('Select 1 or more items first', '#f59e0b');
    openTagSlipModal(chosen);
  });
}

// ============================================================================
// TAB 6: RECEIPTS & PARTIAL RETURNS • EXPENSES • WHATSAPP KHATA
// ============================================================================
function renderOperationsTab() {
  const salesTbl = document.getElementById('sales-history-table');
  salesTbl.innerHTML = `
    <thead><tr><th>Slip #</th><th>Timestamp</th><th>Buyer / Desk</th><th>Pcs</th><th>Discount</th><th>Net Total</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>
      ${State.recentSales.map((s) => `
        <tr style="${s.status === 'REFUNDED' ? 'opacity:0.55;' : ''}">
          <td class="mono" style="font-weight:800;color:#38bdf8;">${esc(s.receipt_no)}</td>
          <td class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc((s.created_at || '').slice(0, 16))}</td>
          <td>${esc(s.customer_name)}<div style="font-size:10.5px;color:var(--text-muted);">Desk: ${esc(s.cashier_name || 'Owner')}</div></td>
          <td class="mono">${s.items_count}</td>
          <td class="mono" style="color:var(--warning-text);">${money(s.total_discount)}</td>
          <td class="mono" style="font-weight:800;color:var(--success-text);">${money(s.grand_total)}</td>
          <td><span class="badge ${s.status === 'REFUNDED' ? 'badge-red' : (s.status === 'PARTIAL_RETURN' ? 'badge-amber' : 'badge-green')}">${s.status === 'COMPLETED' ? esc(s.payment_method) : esc(s.status)}</span></td>
          <td style="display:flex;gap:5px;">
            <button class="btn btn-primary" style="padding:4px 9px;font-size:11px;" onclick="viewAndReprintSale(${s.id})">${icon('printer', 13)} Slip</button>
            ${s.status !== 'REFUNDED' ? `<button class="btn btn-danger" style="padding:4px 9px;font-size:11px;" onclick="openSlipReturnModal(${s.id})">${icon('refresh', 12)} Return</button>` : ''}
          </td>
        </tr>
      `).join('')}
    </tbody>
  `;

  const expTbl = document.getElementById('expenses-list-table');
  expTbl.innerHTML = `
    <tbody>
      ${State.expenses.map((ex) => `
        <tr>
          <td>
            <strong>${esc(ex.title)}</strong>
            <div style="font-size:11px;color:var(--text-muted);">${esc(ex.expense_date)} • ${esc(ex.category)} (${esc(ex.payment_source)})</div>
          </td>
          <td class="mono" style="text-align:right;font-weight:700;color:var(--danger-text);">${money(ex.amount)}</td>
          <td style="text-align:right;">${!isRestrictedView() ? `<button class="btn btn-danger" style="padding:3px 6px;" onclick="deleteExpense(${ex.id})">${icon('x', 12)}</button>` : ''}</td>
        </tr>
      `).join('')}
    </tbody>
  `;

  const shopName = shopLabel();
  const custTbl = document.getElementById('customers-khata-table');
  custTbl.innerHTML = `
    <thead><tr><th>Customer</th><th>Phone / WhatsApp</th><th>Visits</th><th>Total Spent</th><th>Udhaar Due</th><th>Actions</th></tr></thead>
    <tbody>
      ${State.customers.filter(c=>(!$('only-due').checked||c.credit_balance>0)&&[c.name,c.phone].join(' ').toLowerCase().includes($('customer-filter').value.toLowerCase().trim())).map((c) => {
        const cleanPh = String(c.phone || '').replace(/[^0-9]/g, '');
        const intlPh = cleanPh.startsWith('03') ? '92' + cleanPh.slice(1) : cleanPh;
        const waMsg = `Assalam-o-Alaikum ${c.name}, reminder from *${shopName}*: Your pending Udhaar balance is *${money(c.credit_balance)}*. JazakAllah!`;
        const waLink = `https://wa.me/${intlPh}?text=${encodeURIComponent(waMsg)}`;

        return `
          <tr>
            <td><strong>${esc(c.name)}</strong><div style="font-size:11px;color:var(--text-muted);">${esc(c.notes || '')}</div></td>
            <td class="mono">${esc(c.phone || '—')}</td>
            <td class="mono">${c.visits_count}</td>
            <td class="mono">${money(c.total_spent)}</td>
            <td class="mono" style="font-weight:800;color:${Number(c.credit_balance) > 0 ? 'var(--warning-text)' : 'var(--success-text)'};">${money(c.credit_balance)}</td>
            <td style="display:flex;gap:6px;flex-wrap:wrap;">
              ${Number(c.credit_balance) > 0 ? `
                <button class="btn btn-success" style="padding:5px 10px;font-size:11.5px;" onclick="openReceiveKhataModal(${c.id})">${icon('cash', 13)} Receive</button>
                <a href="${waLink}" target="_blank" rel="noopener" class="btn btn-ghost" style="padding:5px 10px;font-size:11.5px;text-decoration:none;">${icon('whatsapp', 13)} WA Reminder</a>
              ` : ''}
              <button class="btn btn-ghost" style="padding:5px 10px;font-size:11.5px;" onclick="openCustomerLedgerModal(${c.id})">${icon('book', 13)} Statement</button>
            </td>
          </tr>
        `;
      }).join('')}
    </tbody>
  `;
}

window.viewAndReprintSale = async function (saleId) {
  const res = await api(`/api/sales/${saleId}`);
  openSaleSlipModal(res.sale);
};

window.openSlipReturnModal = async function (saleId) {
  const res = await api(`/api/sales/${saleId}`);
  const sale = res.sale;
  document.getElementById('khata-modal-title').textContent = `Return / Exchange • ${sale.receipt_no}`;
  document.getElementById('khata-modal-body').innerHTML = `
    <table class="data-table" style="margin-bottom:14px;">
      <thead><tr><th>Item</th><th>Active Qty</th><th>Paid</th><th>Action</th></tr></thead>
      <tbody>
        ${sale.items.map((ln) => {
          const activeQty = Number(ln.qty) - Number(ln.qty_returned || 0);
          return `
            <tr>
              <td><strong>${esc(ln.title)}</strong><div class="mono" style="font-size:11px;color:var(--text-muted);">${esc(ln.sku)}</div></td>
              <td class="mono">${activeQty} / ${ln.qty}</td>
              <td class="mono">${money(ln.line_total)}</td>
              <td>
                ${activeQty > 0
                  ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">
                      <button class="btn btn-success" style="padding:4px 9px;font-size:11px;" onclick="window.ExchangeFlow.startItemExchange(${sale.id}, ${ln.id}, ${sale.items_count})">${icon('swap', 12)} Exchange 1 Pc</button>
                      <button class="btn btn-warning" style="padding:4px 9px;font-size:11px;" onclick="returnSingleLineItem(${sale.id}, ${ln.id}, ${sale.items_count})">Return 1 Pc</button>
                    </div>`
                  : `<span class="badge badge-red">Returned</span>`}
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
    <button class="btn btn-danger btn-lg" onclick="refundEntireSale(${sale.id}, ${sale.items_count})">
      ${icon('refresh', 15)} Refund Entire Slip &amp; Restock All
    </button>
  `;
  openModal('modal-khata');
};

window.returnSingleLineItem = (id,line,count)=>processReturn(id,count,line);
window.refundEntireSale = (id,count)=>processReturn(id,count);

window.deleteExpense = async function (id) {
  await api(`/api/expenses/${id}`, 'DELETE');
  await loadBootstrap();
  showToast('Expense removed');
};

window.openReceiveKhataModal = function (customerId) {
  const c = State.customers.find((x) => x.id === customerId);
  if (!c) return;
  document.getElementById('khata-modal-title').textContent = `Receive Udhaar • ${c.name}`;
  document.getElementById('khata-modal-body').innerHTML = `
    <form id="form-khata-pay" style="display:flex;flex-direction:column;gap:11px;">
      <div style="font-size:13px;color:var(--text-soft);">Balance Due: <strong class="mono" style="color:var(--warning-text);">${money(c.credit_balance)}</strong></div>
      <input type="number" id="kp-amount" class="price-hero-input" required min="1" max="${c.credit_balance}" value="${c.credit_balance}" />
      <select id="kp-method" class="input">
        <option value="CASH">Cash Drawer</option>
        <option value="EASYPAISA">EasyPaisa</option>
        <option value="JAZZCASH">JazzCash</option>
        <option value="BANK">Bank Transfer</option>
      </select>
      <input type="text" id="kp-notes" class="input" placeholder="Note (optional)" />
      <button type="submit" class="btn btn-success btn-lg">${icon('check', 16)} Record Recovery</button>
    </form>
  `;
  openModal('modal-khata');
  document.getElementById('form-khata-pay').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api(`/api/customers/${c.id}/payment`, 'POST', {
      amount: Number(document.getElementById('kp-amount').value),
      payment_method: document.getElementById('kp-method').value,
      notes: document.getElementById('kp-notes').value.trim()
    });
    closeModal('modal-khata');
    await loadBootstrap();
    showToast(`Recovery recorded for ${c.name}!`);
  });
};

window.openCustomerLedgerModal = async function (customerId) {
  const res = await api(`/api/customers/${customerId}/ledger`);
  document.getElementById('khata-modal-title').textContent = `Khata Statement • ${res.customer.name}`;
  document.getElementById('khata-modal-body').innerHTML = `
    <div style="margin-bottom:10px;font-size:13px;">Current Due: <strong class="mono" style="color:var(--warning-text);">${money(res.customer.credit_balance)}</strong></div>
    <div style="max-height:300px;overflow-y:auto;">
      <table class="data-table">
        <thead><tr><th>Date</th><th>Entry</th><th>Amount</th></tr></thead>
        <tbody>
          ${(res.ledger || []).map((l) => `
            <tr>
              <td class="mono" style="font-size:11.5px;">${esc(l.created_at.slice(0, 16))}</td>
              <td><span class="badge ${l.type === 'PAYMENT_RECEIVED' ? 'badge-green' : 'badge-amber'}">${esc(l.type)}</span> ${esc(l.notes)}</td>
              <td class="mono" style="font-weight:700;">${money(l.amount)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
  openModal('modal-khata');
};

function bindOperationsControls() {
  document.getElementById('btn-search-sales').addEventListener('click', async () => {
    const q = document.getElementById('sales-search-input').value.trim();
    const res = await api(`/api/sales?q=${encodeURIComponent(q)}`);
    State.recentSales = res.sales || [];
    renderOperationsTab();
  });

  document.getElementById('form-add-expense').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/expenses', 'POST', {
      category: document.getElementById('exp-category').value,
      title: document.getElementById('exp-title').value.trim(),
      amount: Number(document.getElementById('exp-amount').value),
      payment_source: document.getElementById('exp-source').value
    });
    e.target.reset();
    await loadBootstrap();
    showToast('Expense recorded!');
  });

  document.getElementById('btn-open-add-customer').addEventListener('click', () => {
    document.getElementById('khata-modal-title').textContent = 'Add Khata Customer';
    document.getElementById('khata-modal-body').innerHTML = `
      <form id="form-new-cust" style="display:flex;flex-direction:column;gap:10px;">
        <input type="text" id="nc-name" class="input" required placeholder="Customer Name *" />
        <input type="text" id="nc-phone" class="input mono" placeholder="Phone / WhatsApp (03XX-...)" />
        <input type="number" id="nc-credit" class="input mono" min="0" value="0" placeholder="Opening Udhaar (0 if none)" />
        <input type="text" id="nc-notes" class="input" placeholder="Notes" />
        <button type="submit" class="btn btn-success btn-lg">${icon('check', 16)} Save Customer</button>
      </form>
    `;
    openModal('modal-khata');
    document.getElementById('form-new-cust').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api('/api/customers', 'POST', {
        name: document.getElementById('nc-name').value.trim(),
        phone: document.getElementById('nc-phone').value.trim(),
        opening_credit: Number(document.getElementById('nc-credit').value || 0),
        notes: document.getElementById('nc-notes').value.trim()
      });
      closeModal('modal-khata');
      await loadBootstrap();
      showToast('Customer saved!');
    });
  });
}

// ============================================================================
// TAB 7: TEAM STAFF ACCOUNTS, MINI PRINTER & SHOP SETTINGS
// ============================================================================
function renderStaffAccountsTable() {
  const tbl = document.getElementById('staff-accounts-table');
  if (!tbl) return;
  tbl.innerHTML = `
    <thead><tr><th>Full Name</th><th>Login ID</th><th>Role</th><th>Status</th><th>Last Sign-In</th><th>Actions</th></tr></thead>
    <tbody>
      ${(State.staff || []).map((u) => `
        <tr>
          <td><strong>${esc(u.full_name)}</strong></td>
          <td class="mono" style="color:#38bdf8;">${esc(u.login_id)}</td>
          <td><span class="badge ${u.role === 'OWNER' ? 'badge-green' : (u.role === 'MANAGER' ? 'badge-blue' : 'badge-amber')}">${esc(u.role)}</span></td>
          <td><span class="badge ${u.is_active ? 'badge-green' : 'badge-red'}">${u.is_active ? 'Active' : 'Disabled'}</span></td>
          <td class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc(u.last_login_at || 'Never')}</td>
          <td>
            ${u.role !== 'OWNER' && State.user?.role === 'OWNER' ? `
              <button class="btn btn-ghost" style="padding:4px 9px;font-size:11px;" onclick="toggleStaffActive(${u.id}, ${u.is_active ? 0 : 1})">${u.is_active ? 'Disable' : 'Enable'}</button>
            ` : '<span style="font-size:11px;color:var(--text-muted);">Owner</span>'}
          </td>
        </tr>
      `).join('')}
    </tbody>
  `;
}

window.toggleStaffActive = async function (staffId, nextActive) {
  await api(`/api/staff/${staffId}`, 'PUT', { is_active: nextActive });
  await loadBootstrap();
  showToast(nextActive ? 'Staff login enabled' : 'Staff login disabled');
};

function populateSettingsForm() {
  const s = State.settings;
  document.getElementById('set-shop-name').value = s.shop_name || State.shop?.shop_name || '';
  document.getElementById('set-shop-tagline').value = s.shop_tagline || '';
  document.getElementById('set-shop-address').value = s.shop_address || '';
  document.getElementById('set-shop-phone').value = s.shop_phone || '';
  document.getElementById('set-currency').value = s.currency || 'Rs.';
  document.getElementById('set-opening-float').value = s.opening_cash_float || '0';
  document.getElementById('set-daily-target').value = s.daily_sales_target || '0';
  document.getElementById('set-cost-ratio').value = s.default_cost_ratio || '0.42';
  $('set-low').value=s.low_stock_threshold || 2;
  $('set-tax').value=s.tax_rate_pct||0;
  document.getElementById('set-max-disc').value = s.max_discount_warn_pct || '20';
  document.getElementById('set-owner-pin').value = s.owner_pin || '';
  document.getElementById('set-printer-width').value = s.printer_width || '58mm';
  document.getElementById('set-auto-print').value = s.auto_print_on_sale || 'false';
  document.getElementById('set-show-savings').value = s.show_savings_on_slip || 'true';
  document.getElementById('set-footer-note').value = s.receipt_footer_note || '';

  const lanBox = document.getElementById('lan-urls-box');
  lanBox.innerHTML=`<div class="business-link"><strong dir="auto">${esc(shopLabel())}</strong>
    <button type="button" id="copy-pos-link" class="btn btn-ghost">Copy sign-in link</button></div>`+
    State.lanUrls.filter(u=>u!==location.origin).map(u=>`<p class="fine">${esc(u)}</p>`).join('');
  $('copy-pos-link').onclick=async()=>{
    try {
      await navigator.clipboard.writeText(location.origin+'/');
      showToast('Sign-in link copied');
    } catch {
      window.prompt('Copy the sign-in link',location.origin+'/');
    }
  };
}

function bindSettingsControls() {
  document.getElementById('btn-open-add-staff').addEventListener('click', () => {
    document.getElementById('khata-modal-title').textContent = 'Create Staff Login';
    document.getElementById('khata-modal-body').innerHTML = `
      <form id="form-new-staff" style="display:flex;flex-direction:column;gap:11px;">
        <input type="text" id="st-name" class="input" required placeholder="Staff Full Name *" />
        <input type="text" id="st-login" class="input" required placeholder="Login Username or Email *" />
        <select id="st-role" class="input">
          <option value="CASHIER">CASHIER (POS &amp; Slips — Profit Hidden)</option>
          <option value="MANAGER">MANAGER (POS, Bales &amp; Audits)</option>
        </select>
        <input type="password" id="st-pw" class="input" required minlength="6" placeholder="Password * (6+ chars)" />
        <button type="submit" class="btn btn-success btn-lg">${icon('check', 16)} Create Staff Account</button>
      </form>
    `;
    openModal('modal-khata');
    document.getElementById('form-new-staff').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api('/api/staff', 'POST', {
        full_name: document.getElementById('st-name').value.trim(),
        login_id: document.getElementById('st-login').value.trim(),
        role: document.getElementById('st-role').value,
        password: document.getElementById('st-pw').value
      });
      closeModal('modal-khata');
      await loadBootstrap();
      showToast('Staff account created!');
    });
  });

  document.getElementById('btn-open-change-pw').addEventListener('click', () => {
    document.getElementById('khata-modal-title').textContent = 'Change Password';
    document.getElementById('khata-modal-body').innerHTML = `
      <form id="form-change-pw" style="display:flex;flex-direction:column;gap:11px;">
        <input type="password" id="cp-old" class="input" required placeholder="Current Password *" />
        <input type="password" id="cp-new" class="input" required minlength="6" placeholder="New Password * (6+ chars)" />
        <button type="submit" class="btn btn-success btn-lg">${icon('key', 16)} Update Password</button>
      </form>
    `;
    openModal('modal-khata');
    document.getElementById('form-change-pw').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api('/api/auth/change-password', 'POST', {
        current_password: document.getElementById('cp-old').value,
        new_password: document.getElementById('cp-new').value
      });
      closeModal('modal-khata');
      showToast('Password updated!');
    });
  });

  document.getElementById('form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const newShopName = document.getElementById('set-shop-name').value.trim();
    if (!newShopName) return showToast('Shop Name cannot be empty', '#ef4444');
    await api('/api/settings', 'PUT', {
      shop_name: newShopName,
      shop_tagline: document.getElementById('set-shop-tagline').value.trim(),
      shop_address: document.getElementById('set-shop-address').value.trim(),
      shop_phone: document.getElementById('set-shop-phone').value.trim(),
      currency: document.getElementById('set-currency').value.trim() || 'Rs.',
      opening_cash_float: document.getElementById('set-opening-float').value,
      daily_sales_target: document.getElementById('set-daily-target').value,
      default_cost_ratio: document.getElementById('set-cost-ratio').value,
      low_stock_threshold: $('set-low').value,
      tax_rate_pct:$('set-tax').value,
      max_discount_warn_pct: document.getElementById('set-max-disc').value,
      owner_pin: document.getElementById('set-owner-pin').value.trim(),
      printer_width: document.getElementById('set-printer-width').value,
      auto_print_on_sale: document.getElementById('set-auto-print').value,
      show_savings_on_slip: document.getElementById('set-show-savings').value,
      receipt_footer_note: document.getElementById('set-footer-note').value.trim()
    });
    State.settingsEdited=false;
    if (State.shop) State.shop.shop_name = newShopName;
    await loadBootstrap();
    showToast(`Saved configuration for ${newShopName}!`);
  });

  document.getElementById('btn-connect-escpos').addEventListener('click', async () => {
    try {
      await window.ThermalEngine.connectEscPosSerial();
      renderHeader();
      showToast('Direct USB/Serial ESC/POS Connected!');
    } catch (err) {
      showToast(err.message, '#f59e0b');
    }
  });

  document.getElementById('btn-test-thermal-slip').addEventListener('click', () => {
    if (State.recentSales[0]) {
      window.viewAndReprintSale(State.recentSales[0].id);
    } else {
      openSaleSlipModal({
        receipt_no: 'RCP-TEST-001',
        created_at: State.today+' '+$('hdr-live-clock').textContent,
        customer_name: 'Sample Customer',
        cashier_name: State.user?.full_name || 'Owner Counter',
        items_count: 2,
        asking_subtotal: 6000,
        total_discount: 400,
        tax_amount: 0,
        grand_total: 5600,
        payment_method: 'CASH',
        cash_paid: 5600,
        cash_tendered: 6000,
        change_returned: 400,
        digital_paid: 0,
        udhaar_amount: 0,
        status: 'COMPLETED',
        items: [
          { sku: 'TEST-01', title: 'Sample item A', qty: 1, asking_price: 4200, sold_price: 3950, line_total: 3950 },
          { sku: 'TEST-02', title: 'Sample item B', qty: 1, asking_price: 1800, sold_price: 1650, line_total: 1650 }
        ]
      });
    }
  });

  const restoreBtn = document.getElementById('btn-restore-backup');
  const restoreInput = document.getElementById('restore-backup-file');
  if (restoreBtn && restoreInput) {
    restoreBtn.addEventListener('click', () => restoreInput.click());
    restoreInput.addEventListener('change', async () => {
      const f = restoreInput.files[0];
      restoreInput.value = '';
      if (!f) return;
      try {
        const text = await f.text();
        const parsed = JSON.parse(text);
        if (!confirm('Restore records for '+shopLabel()+' from '+parsed.exported_at+'? The shop must be empty. The current business profile will stay unchanged.'))return;
        const res = await api('/api/restore', 'POST', parsed);
        State.heldCarts=[]; restoreDraft();
        await loadBootstrap();
        showToast(`Restored ${res.restoredItems} items & ${res.restoredSales} sales!`);
      } catch (err) {
        showToast(`Restore failed: ${err.message}`, '#ef4444');
      }
    });
  }
}

// ============================================================================
// INITIALIZE APPLICATION
// ============================================================================
document.addEventListener('DOMContentLoaded', async () => {
  hydrateStaticIcons();
  initRealtimeVisualEngine();
  document.documentElement.setAttribute('data-theme', State.theme);
  bindAuthPortalControls();
  bindTopUtilityControls();
  bindNavigation();
  bindCustomCategoryControls();
  bindPosControls();
  bindSlipModalControls();
  bindSnapControls();
  bindAuditControls();
  bindLotsControls();
  bindInventoryControls();
  bindOperationsControls();
  bindSettingsControls();
  bindRetailControls();
  Recovery.bind();

  try {
    const status = await api('/api/auth/status');
    $('start-warning').hidden=!status.temporaryStorage;
    let requireLogin=false;
    try {
      requireLogin=!!sessionStorage.getItem('retail:show-login');
      sessionStorage.removeItem('retail:show-login');
    } catch {}
    if (!requireLogin && status.authenticated && status.user) {
      State.user = status.user;
      State.shop = status.shop;
      enterAuthenticatedApp();
      await loadBootstrap();
      connectLiveEvents();
    } else {
      showAuthPortal(status.has_registered_shops ? 'login' : 'register', status.has_registered_shops);
    }
  } catch {
    showAuthPortal('login', true);
    showToast('Cannot reach the shop. Please refresh to reconnect.','#ef4444');
  }
});
