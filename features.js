'use strict';

// ============================================================================
// RETAIL POS 4.4 — ADVANCED AUTOMATION, OFFLINE QUEUE & HARDWARE SUITE
//   1. PWA Service Worker, Install Prompt, Keep-Alive & Offline Sale Queue
//   2. Direct Bluetooth BLE & Android RawBT Thermal Printing Controls
//   3. Built-In Camera Barcode / QR Scanner (Items + Receipt Lookup)
//   4. 1-Click Item Exchange / Swap Credit Workflow
//   5. Rapid "Bale Unpack" 1-Tap Tier Pricer (A+ / Grade A / Grade B / Clearance)
//   6. Automated Nightly Owner Audit & Fraud-Guard Digest (WhatsApp / Email / Copy)
//   7. 1-Click WhatsApp Status Arrival Poster Generator (1080x1350 HD Canvas)
// ============================================================================

(() => {
  // --------------------------------------------------------------------------
  // 1. PWA INSTALLER, 24/7 KEEP-ALIVE & OFFLINE SALE QUEUE
  // --------------------------------------------------------------------------
  let deferredInstallPrompt = null;
  let swRegistration = null;
  let pendingUpdateReload = false;
  let reloadTriggered = false;
  let flushingOffline = false;

  function isIosSafariDevice() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return isIOS && !window.MSStream;
  }

  function isRunningStandalone() {
    return Boolean(
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: window-controls-overlay)')?.matches ||
      window.navigator.standalone === true
    );
  }

  async function syncPwaButtonsVisibility() {
    const standalone = isRunningStandalone();
    let relatedInstalled = false;
    if (!standalone && typeof navigator.getInstalledRelatedApps === 'function') {
      try {
        const apps = await navigator.getInstalledRelatedApps();
        if (apps && apps.length > 0) relatedInstalled = true;
      } catch {}
    }

    // Only show Install button when 1-click native OS prompt is genuinely available (not yet installed),
    // or on iPhone/iPad Safari when not yet added to Home Screen. Never show a fake link modal!
    const canInstallNow = !standalone && !relatedInstalled && (Boolean(deferredInstallPrompt) || isIosSafariDevice());
    document.querySelectorAll('.pwa-install-trigger').forEach((btn) => {
      btn.hidden = !canInstallNow;
    });

    const statusBadge = document.getElementById('pwa-status-badge');
    if (statusBadge) {
      statusBadge.textContent = standalone
        ? 'Installed App • Auto-Update v4.4.3'
        : (canInstallNow ? 'Web Mode • Auto-Update v4.4.3' : 'App Installed • Auto-Update v4.4.3');
    }
  }

  function safelyApplyNewServiceWorker() {
    if (reloadTriggered) return;
    const hasUnsavedBasket = Array.isArray(window.State?.cart) && window.State.cart.length > 0;
    if (hasUnsavedBasket || window.State?.busy) {
      pendingUpdateReload = true;
      showToast('App update downloaded — will apply automatically after current sale.');
      return;
    }
    reloadTriggered = true;
    window.location.reload();
  }

  function registerPwaAndKeepAlive() {
    if ('serviceWorker' in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);

      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          swRegistration = reg;
          reg.update().catch(() => {});

          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }

          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                newWorker.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });
        })
        .catch(() => {});

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // Reload automatically only when upgrading an existing version, not on first-ever visit
        if (hadController) {
          safelyApplyNewServiceWorker();
        }
      });

      // Automatically check for new deployments whenever app comes to foreground & every 5 minutes
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          swRegistration?.update().catch(() => {});
          if (pendingUpdateReload && (!window.State?.cart?.length && !window.State?.busy)) {
            safelyApplyNewServiceWorker();
          }
        }
      });
      setInterval(() => {
        if (navigator.onLine) swRegistration?.update().catch(() => {});
      }, 5 * 60 * 1000);
    }

    syncPwaButtonsVisibility();
    window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', syncPwaButtonsVisibility);

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      syncPwaButtonsVisibility();
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      syncPwaButtonsVisibility();
      closeModal('modal-install-guide');
      showToast('App installed! Future updates will apply automatically.');
    });

    // Lightweight 9-minute shop-hours keep-alive ping to prevent idle cold-starts while open
    setInterval(() => {
      if (navigator.onLine) {
        fetch('/api/health', { cache: 'no-store' }).catch(() => {});
      }
    }, 9 * 60 * 1000);

    const healthUrlEl = document.getElementById('keepalive-url-text');
    if (healthUrlEl) {
      healthUrlEl.textContent = `${window.location.origin}/api/health`;
    }
  }

  function offlineStorageKey() {
    const scope = typeof workspaceScope === 'function' ? workspaceScope() : '';
    return scope ? `retail:offline_sales:${scope}` : '';
  }

  function readOfflineQueue() {
    const key = offlineStorageKey();
    if (!key) return [];
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeOfflineQueue(list) {
    const key = offlineStorageKey();
    if (!key) return;
    try {
      if (!list.length) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(list));
    } catch {
      showToast('Device storage full — keep this tab open until online.', '#d97706');
    }
    renderOfflineQueueBadge();
  }

  function renderOfflineQueueBadge() {
    const pill = document.getElementById('offline-sync-pill');
    if (!pill) return;
    const q = State.authenticated ? readOfflineQueue() : [];
    if (!q.length) {
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    pill.innerHTML = `${icon('wifiOff', 13)} <span>${q.length} Offline ${q.length === 1 ? 'Sale' : 'Sales'} • ${navigator.onLine ? 'Sync Now' : 'Waiting'}</span>`;
  }

  async function queueSaleOffline(payload, cartSnapshot, math) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const tempReceiptNo = `OFF-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    // Deduct local in-memory stock immediately so counter doesn't double-sell offline
    for (const c of cartSnapshot) {
      if (c.item_id) {
        const it = State.items.find((i) => i.id === c.item_id);
        if (it) {
          it.qty_available = Math.max(0, Number(it.qty_available || 0) - Number(c.qty || 1));
          if (it.qty_available <= 0) it.status = 'sold';
        }
      }
    }

    const offlineSale = {
      id: `offline_${Date.now()}`,
      receipt_no: tempReceiptNo,
      created_at: ts,
      customer_name: payload.customer_name || 'Walk-in Customer',
      customer_phone: payload.customer_phone || '',
      cashier_name: State.user?.full_name || 'Counter',
      items_count: math.totalQty,
      asking_subtotal: math.askingSub,
      total_discount: math.totalDisc,
      bill_discount: math.billDisc,
      tax_amount: math.taxAmount || 0,
      grand_total: math.grandTotal,
      payment_method: payload.payment_method,
      cash_paid: payload.payment_method === 'CASH' ? math.grandTotal : Number(payload.cash_paid || 0),
      cash_tendered: payload.payment_method === 'CASH' ? Number(payload.cash_tendered || math.grandTotal) : Number(payload.cash_paid || 0),
      change_returned: payload.payment_method === 'CASH' ? Math.max(0, Number(payload.cash_tendered || math.grandTotal) - math.grandTotal) : 0,
      digital_paid: ['EASYPAISA', 'JAZZCASH', 'BANK'].includes(payload.payment_method) ? math.grandTotal : Number(payload.digital_paid || 0),
      digital_channel: payload.digital_channel || (['EASYPAISA', 'JAZZCASH', 'BANK'].includes(payload.payment_method) ? payload.payment_method : ''),
      digital_ref: payload.digital_ref || '',
      udhaar_amount: ['UDHAAR', 'SPLIT'].includes(payload.payment_method)
        ? Math.max(0, math.grandTotal - Number(payload.cash_paid || 0) - Number(payload.digital_paid || 0))
        : 0,
      status: 'COMPLETED',
      notes: payload.notes || '',
      is_offline_queued: true,
      items: cartSnapshot.map((c) => ({
        sku: c.sku || 'ITEM',
        title: c.title,
        qty: c.qty,
        qty_returned: 0,
        asking_price: c.asking_price,
        sold_price: c.sold_price,
        line_total: Number(c.sold_price) * Number(c.qty)
      }))
    };

    const q = readOfflineQueue();
    q.push({ queued_at: ts, payload });
    writeOfflineQueue(q);
    renderPosGrid();
    return offlineSale;
  }

  async function flushOfflineQueue() {
    if (flushingOffline || !navigator.onLine || !State.authenticated) return;
    const q = readOfflineQueue();
    if (!q.length) {
      renderOfflineQueueBadge();
      return;
    }
    flushingOffline = true;
    renderOfflineQueueBadge();
    let synced = 0;
    const remaining = [];

    for (let i = 0; i < q.length; i++) {
      const entry = q[i];
      try {
        await api('/api/sales', 'POST', entry.payload);
        synced++;
      } catch (err) {
        const msg = String(err?.message || '');
        // Keep entry if network is still unstable; drop with warning only on hard validation conflict
        if (!navigator.onLine || /connection|network|fetch|503|Confirm/i.test(msg)) {
          remaining.push(...q.slice(i));
          break;
        } else {
          showToast(`Skipped 1 offline sale conflict: ${msg}`, '#d97706');
        }
      }
    }

    writeOfflineQueue(remaining);
    flushingOffline = false;
    if (synced > 0) {
      try { await loadBootstrap(); } catch {}
      showToast(`Synced ${synced} offline ${synced === 1 ? 'sale' : 'sales'} to cloud database!`);
    }
  }

  window.OfflineQueue = {
    queueSaleOffline,
    flushOfflineQueue,
    renderOfflineQueueBadge,
    count: () => readOfflineQueue().length
  };

  // --------------------------------------------------------------------------
  // 2. BUILT-IN CAMERA BARCODE / QR SCANNER (ITEMS & RECEIPT SLIPS)
  // --------------------------------------------------------------------------
  let scanStream = null;
  let scanLoopTimer = null;
  let scanTargetMode = 'pos'; // 'pos' | 'sales'

  function stopBarcodeScanner() {
    clearInterval(scanLoopTimer);
    scanLoopTimer = null;
    if (scanStream) {
      scanStream.getTracks().forEach((t) => t.stop());
      scanStream = null;
    }
    const vid = document.getElementById('barcode-scan-video');
    if (vid) vid.srcObject = null;
  }

  async function handleScannedCode(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return;
    stopBarcodeScanner();
    closeModal('modal-barcode-scanner');
    window.PosAudio.play('scan', State.soundEnabled);

    // 1. Receipt Barcode (e.g. RCP-261228-001) -> Open Return / Exchange directly!
    if (code.startsWith('RCP-') || scanTargetMode === 'sales') {
      try {
        const res = await api(`/api/sales?q=${encodeURIComponent(code)}&limit=10`);
        const exact = (res.sales || []).find((s) => s.receipt_no.toUpperCase() === code) || (res.sales || [])[0];
        if (exact) {
          switchTab('operations');
          document.getElementById('sales-search-input').value = exact.receipt_no;
          window.openSlipReturnModal(exact.id);
          showToast(`Loaded receipt ${exact.receipt_no}`);
          return;
        }
      } catch {}
      if (scanTargetMode === 'sales') {
        showToast(`No receipt matching "${code}"`, '#d97706');
        return;
      }
    }

    // 2. Item SKU Barcode (e.g. LM-1008 or 1008) -> Add straight to POS Cart!
    const match = State.items.find(
      (i) =>
        i.status === 'available' &&
        Number(i.qty_available) > 0 &&
        (i.sku.toUpperCase() === code || i.sku.toUpperCase() === `LM-${code}`)
    );

    if (match) {
      switchTab('pos');
      addItemToCart(match.id);
      showToast(`Scanned ${match.sku} • ${match.title}`);
    } else {
      switchTab('pos');
      const searchEl = document.getElementById('pos-search');
      if (searchEl) {
        searchEl.value = rawCode;
        State.posSearch = rawCode;
        renderPosGrid();
      }
      showToast(`Filtered stock by "${code}"`, '#d97706');
    }
  }

  async function openBarcodeScanner(mode = 'pos') {
    scanTargetMode = mode;
    const statusEl = document.getElementById('barcode-scan-status');
    const manualInp = document.getElementById('barcode-manual-input');
    const videoWrap = document.getElementById('barcode-video-wrap');
    if (manualInp) manualInp.value = '';

    openModal('modal-barcode-scanner');
    setTimeout(() => manualInp?.focus(), 80);

    if (!navigator.mediaDevices?.getUserMedia) {
      if (videoWrap) videoWrap.style.display = 'none';
      if (statusEl) statusEl.textContent = 'Camera unavailable in this browser. Type or scan SKU / Receipt # below.';
      return;
    }

    try {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
        audio: false
      });
      const vid = document.getElementById('barcode-scan-video');
      if (videoWrap) videoWrap.style.display = 'block';
      vid.srcObject = scanStream;
      await vid.play();

      if ('BarcodeDetector' in window) {
        if (statusEl) statusEl.textContent = mode === 'sales'
          ? 'Point camera at printed Customer Slip barcode (RCP-...)'
          : 'Point camera at Mini Price Tag (LM-...) or Customer Slip barcode';
        const detector = new window.BarcodeDetector({
          formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'qr_code', 'upc_a']
        });
        scanLoopTimer = setInterval(async () => {
          if (!vid.videoWidth || vid.paused) return;
          try {
            const found = await detector.detect(vid);
            if (found && found.length > 0 && found[0].rawValue) {
              handleScannedCode(found[0].rawValue);
            }
          } catch {}
        }, 180);
      } else {
        if (statusEl) statusEl.textContent = 'Live camera preview active. Use hardware scanner or enter code below.';
      }
    } catch (err) {
      if (videoWrap) videoWrap.style.display = 'none';
      if (statusEl) statusEl.textContent = `Camera permission declined (${err.message}). Enter SKU or Receipt # below.`;
    }
  }

  window.BarcodeScanner = { openBarcodeScanner, stopBarcodeScanner, handleScannedCode };

  // --------------------------------------------------------------------------
  // 3. 1-CLICK ITEM EXCHANGE / SWAP WORKFLOW (LANDA MAAL EXCHANGE POLICY)
  // --------------------------------------------------------------------------
  function clearActiveExchange() {
    State.activeExchange = null;
    updateExchangeBanner();
    updateCartTotals();
  }

  function updateExchangeBanner() {
    const box = document.getElementById('pos-exchange-banner');
    if (!box) return;
    const ex = State.activeExchange;
    if (!ex) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const m = computeCartMath();
    const diff = Math.round((m.grandTotal - ex.credit) * 100) / 100;
    box.hidden = false;
    box.innerHTML = `
      <div class="exchange-banner-top">
        <div>
          <span class="badge badge-green">${icon('swap', 12)} EXCHANGE ACTIVE • ${esc(ex.from_receipt)}</span>
          <div style="font-size:12px;margin-top:4px;color:var(--text-soft);">
            Restocked <strong>${esc(ex.returned_sku)}</strong> (${esc(ex.returned_title)}) • Credit: <strong>${money(ex.credit)}</strong>
          </div>
        </div>
        <button type="button" class="btn btn-ghost" style="padding:4px 8px;font-size:11px;" onclick="window.ExchangeFlow.clearActiveExchange()">Clear</button>
      </div>
      <div class="exchange-banner-math">
        <span>${diff >= 0 ? 'Customer Pays Difference:' : 'Remaining Credit to Add Items:'}</span>
        <strong>${money(Math.abs(diff))}</strong>
      </div>
    `;
  }

  async function startItemExchange(saleId, lineId, expectedCount) {
    if (State.returning) return;
    try {
      const res = await api(`/api/sales/${saleId}`);
      const sale = res.sale;
      const line = (sale.items || []).find((l) => Number(l.id) === Number(lineId));
      if (!line) return;
      const activeQty = Number(line.qty) - Number(line.qty_returned || 0);
      if (activeQty <= 0) return showToast('Item already returned.', '#d97706');
      const unitPaid = Math.round((Number(line.line_total) / activeQty) * 100) / 100;

      if (!confirm(`Exchange 1 pc of "${line.title}" [${line.sku}] from ${sale.receipt_no}?\n\n• 1 pc will be restocked to your rack immediately.\n• ${money(unitPaid)} Exchange Credit will open in POS Checkout for replacement item(s).`)) {
        return;
      }

      State.returning = true;
      await api(`/api/sales/${saleId}/return-item`, 'POST', {
        sale_item_id: lineId,
        return_qty: 1,
        expected_count: expectedCount
      });

      await loadBootstrap();
      closeModal('modal-khata');

      State.activeExchange = {
        from_receipt: sale.receipt_no,
        returned_sku: line.sku,
        returned_title: line.title,
        credit: unitPaid
      };

      if (sale.customer_id && Array.from(document.getElementById('cart-customer-select').options).some((o) => o.value === String(sale.customer_id))) {
        document.getElementById('cart-customer-select').value = String(sale.customer_id);
        document.getElementById('walkin-inputs-row').style.display = 'none';
      } else {
        document.getElementById('cart-customer-select').value = '';
        document.getElementById('walkin-inputs-row').style.display = 'grid';
        document.getElementById('cart-cust-name').value = sale.customer_name && sale.customer_name !== 'Walk-in Customer' ? sale.customer_name : '';
        document.getElementById('cart-cust-phone').value = sale.customer_phone || '';
      }

      switchTab('pos');
      updateExchangeBanner();
      showToast(`Exchange credit ${money(unitPaid)} ready — pick replacement item(s)!`);
    } catch (err) {
      showToast(err.message, '#ef4444');
    } finally {
      State.returning = false;
    }
  }

  window.ExchangeFlow = { startItemExchange, clearActiveExchange, updateExchangeBanner };

  // --------------------------------------------------------------------------
  // 4. RAPID "BALE UNPACK" 1-TAP TIER PRICER (SNAP & PRICE STUDIO)
  // --------------------------------------------------------------------------
  function roundNearest50(val) {
    return Math.max(50, Math.round(Number(val || 0) / 50) * 50);
  }

  function computeBaleTiers(unitCostOverride = null) {
    let baseCost = Number(unitCostOverride || 0);
    if (!(baseCost > 0)) {
      const lotId = document.getElementById('snap-default-lot')?.value;
      const lot = lotId ? State.lots.find((l) => String(l.id) === String(lotId)) : null;
      baseCost = lot && Number(lot.avg_unit_cost) > 0 ? Number(lot.avg_unit_cost) : 700;
    }
    return [
      { grade: 'A+ Branded', short: 'A+ Branded', price: roundNearest50(baseCost * 2.4) },
      { grade: 'Grade A', short: 'Grade A', price: roundNearest50(baseCost * 1.9) },
      { grade: 'Grade B', short: 'Grade B', price: roundNearest50(baseCost * 1.45) },
      { grade: 'Clearance', short: 'Clearance', price: roundNearest50(baseCost * 1.15) }
    ];
  }

  function renderBaleTierBar() {
    const bar = document.getElementById('bale-tier-pricer-bar');
    if (!bar) return;
    const lotId = document.getElementById('snap-default-lot')?.value;
    const lot = lotId ? State.lots.find((l) => String(l.id) === String(lotId)) : null;
    const tiers = computeBaleTiers();
    const costLabel = !isRestrictedView() && lot
      ? `${esc(lot.code)} Cost ${money(lot.avg_unit_cost)}/pc`
      : (lot ? esc(lot.code) : 'Quick Tier Presets');

    bar.innerHTML = `
      <div class="tier-bar-label">
        ${icon('bolt', 15)} <strong>Rapid Bale 1-Tap Pricer</strong>
        <span class="fine">(${costLabel} — tap to batch-price queued photos)</span>
      </div>
      <div class="tier-chips-wrap">
        ${tiers.map((t) => `
          <button type="button" class="chip tier-preset-btn" data-grade="${esc(t.grade)}" data-price="${t.price}">
            <span>${esc(t.short)}</span>
            <strong>${money(t.price)}</strong>
          </button>
        `).join('')}
      </div>
    `;

    bar.querySelectorAll('.tier-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const price = Number(btn.dataset.price);
        const grade = btn.dataset.grade;
        const gradeSel = document.getElementById('snap-default-grade');
        if (gradeSel) gradeSel.value = grade;

        if (!State.snapQueue.length) {
          showToast(`Selected ${grade} (${money(price)}). Snap or drop item photos now!`);
          return;
        }
        const hasUnpriced = State.snapQueue.some((q) => !q.asking_price || Number(q.asking_price) <= 0);
        let count = 0;
        State.snapQueue.forEach((q) => {
          if (!hasUnpriced || !q.asking_price || Number(q.asking_price) <= 0) {
            q.asking_price = price;
            q.grade = grade;
            count++;
          }
        });
        renderSnapQueue(false);
        showToast(`Applied ${grade} (${money(price)}) to ${count} photo${count === 1 ? '' : 's'}!`);
      });
    });
  }

  function applySingleCardTier(idx, price, grade) {
    const q = State.snapQueue[idx];
    if (!q) return;
    q.asking_price = price;
    q.grade = grade;
    renderSnapQueue(false);
  }

  window.BaleTierPricer = { computeBaleTiers, renderBaleTierBar, applySingleCardTier };

  // --------------------------------------------------------------------------
  // 5. AUTOMATED NIGHTLY OWNER AUDIT & FRAUD-GUARD DIGEST
  // --------------------------------------------------------------------------
  async function openOwnerAuditDigest() {
    if (isRestrictedView()) return showToast('Restricted to Shop Owner / Manager', '#d97706');
    let auditPayload = State.currentAuditData;
    if (!auditPayload || !auditPayload.report) {
      const res = await api('/api/audit?period=daily');
      auditPayload = res;
    }
    const r = auditPayload.report;
    const p = r.pnl;
    const d = r.payments_and_drawer;
    const inv = r.live_inventory_audit;
    const shopName = shopLabel();
    const maxDiscPct = Number(State.settings.max_discount_warn_pct || 20);
    const highDiscLogs = (r.recent_audit_logs || []).filter((l) => l.event_type === 'HIGH_DISCOUNT' || l.severity === 'WARN');
    const lowCount = State.items.filter(lowItem).length;
    const agedCount = State.items.filter(agedItem).length;

    const digestLines = [
      `*${shopName} — AUTOMATED OWNER AUDIT DIGEST*`,
      `Period: ${r.period.start_date} to ${r.period.end_date}`,
      `Generated: ${r.period.generated_at}`,
      `------------------------------`,
      `*1. PROFIT & SALES SUMMARY*`,
      `• Net Sales: *${money(p.net_sales_revenue)}* (${p.transactions_count} slips / ${p.items_sold_count} pcs)`,
      `• Auto COGS: -${money(p.total_cogs)}`,
      `• Shop Expenses: -${money(p.total_expenses)}`,
      `• *PURE NET PROFIT: ${money(p.pure_net_profit)} (${p.net_margin_pct}%)*`,
      `------------------------------`,
      `*2. CASH DRAWER & WALLETS*`,
      `• *Expected Cash in Drawer: ${money(d.expected_cash_in_drawer)}*`,
      `• EasyPaisa / JazzCash / Bank: ${money(d.easypaisa_total + d.jazzcash_total + d.bank_total)}`,
      `• Customer Udhaar Receivable: ${money(d.total_udhaar_receivable_all_time)}`,
      `• Wholesale Bale Payable: ${money(d.total_supplier_payable_all_time || 0)}`,
      `------------------------------`,
      `*3. DISCOUNT & FRAUD GUARD*`,
      `• Bargain Discounts Given: ${money(p.total_discounts_given)} (${p.discount_leakage_pct}% of asking)`,
      `• High-Discount / Warning Events (>${maxDiscPct}%): *${highDiscLogs.length}*`,
      `• Active Rack Stock: ${inv.available_units} pcs (${money(inv.asking_value)})`,
      `• Alerts: ${lowCount} low-stock • ${agedCount} aging (15d+)`
    ];
    const digestText = digestLines.join('\n');

    const cleanPh = String(State.settings.shop_phone || '').replace(/[^0-9]/g, '');
    const intlPh = cleanPh.startsWith('03') ? '92' + cleanPh.slice(1) : cleanPh;
    const waHref = `https://wa.me/${intlPh}?text=${encodeURIComponent(digestText)}`;
    const mailHref = `mailto:?subject=${encodeURIComponent(`${shopName} Audit Digest (${r.period.start_date})`)}&body=${encodeURIComponent(digestText.replace(/\*/g, ''))}`;

    document.getElementById('khata-modal-title').textContent = 'Owner Closing & Fraud-Guard Digest';
    document.getElementById('khata-modal-body').innerHTML = `
      <p class="fine" style="margin-bottom:10px;">Instant closing audit formatted for Owner WhatsApp, Email, or nightly record keeping.</p>
      <pre class="digest-preview-box">${esc(digestText)}</pre>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px;">
        <a href="${waHref}" target="_blank" rel="noopener" class="btn btn-success" style="text-decoration:none;grid-column:1 / -1;min-height:42px;">
          ${icon('whatsapp', 15)} Send Digest to Owner WhatsApp
        </a>
        <a href="${mailHref}" class="btn btn-ghost" style="text-decoration:none;">
          ${icon('mail', 14)} Send via Email
        </a>
        <button type="button" class="btn btn-primary" id="btn-copy-owner-digest">
          ${icon('copy', 14)} Copy Report
        </button>
      </div>
    `;
    openModal('modal-khata');

    document.getElementById('btn-copy-owner-digest')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(digestText);
        showToast('Owner Audit Digest copied to clipboard!');
      } catch {
        showToast('Select text above to copy manually.', '#d97706');
      }
    });
  }

  window.OwnerDigest = { openOwnerAuditDigest };

  // --------------------------------------------------------------------------
  // 6. 1-CLICK WHATSAPP STATUS ARRIVAL POSTER GENERATOR (1080x1350 HD CANVAS)
  // --------------------------------------------------------------------------
  function loadImgElement(src) {
    return new Promise((resolve) => {
      if (!src) return resolve(null);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  async function openWhatsappPromoPoster() {
    let chosen = State.items.filter((i) => State.selectedTagIds.has(i.id));
    if (!chosen.length) {
      chosen = State.items.filter((i) => i.status === 'available' && Number(i.qty_available) > 0).slice(0, 4);
    } else {
      chosen = chosen.slice(0, 4);
    }
    if (!chosen.length) {
      return showToast('Add or select at least 1 available item first.', '#d97706');
    }

    const W = 1080, H = 1350;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Deep Emerald Studio Backdrop matching Retail POS 4.4
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#0b2923');
    grad.addColorStop(0.55, '#0f1d1d');
    grad.addColorStop(1, '#09221c');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Header Badge & Shop Name
    const sName = shopLabel();
    const sPhone = State.settings.shop_phone || 'Order at Counter';
    const sAddr = State.settings.shop_address || 'Fresh Imported Stock Available Now';

    roundRectPath(ctx, 56, 48, 250, 44, 22);
    ctx.fillStyle = '#acf0c9';
    ctx.fill();
    ctx.fillStyle = '#0d302a';
    ctx.font = '800 19px "Plus Jakarta Sans", Segoe UI, sans-serif';
    ctx.fillText('FRESH ARRIVALS', 84, 77);

    ctx.fillStyle = '#f0f6f4';
    ctx.font = '800 46px "Plus Jakarta Sans", Segoe UI, sans-serif';
    ctx.fillText(sName.slice(0, 30), 56, 150);

    ctx.fillStyle = '#a9bfba';
    ctx.font = '600 23px "Plus Jakarta Sans", Segoe UI, sans-serif';
    ctx.fillText(sAddr.slice(0, 56), 56, 188);

    // 2x2 Grid of Product Showcase Cards
    const images = await Promise.all(chosen.map((it) => loadImgElement(it.image_url)));
    const cardW = 468, cardH = 445;
    const positions = [
      [56, 226],
      [556, 226],
      [56, 700],
      [556, 700]
    ];

    for (let i = 0; i < chosen.length; i++) {
      const it = chosen[i];
      const [x, y] = positions[i];

      roundRectPath(ctx, x, y, cardW, cardH, 26);
      ctx.fillStyle = '#172827';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#2d4b46';
      ctx.stroke();

      // Image Box
      ctx.save();
      roundRectPath(ctx, x + 16, y + 16, cardW - 32, 286, 18);
      ctx.clip();
      ctx.fillStyle = '#0f1919';
      ctx.fillRect(x + 16, y + 16, cardW - 32, 286);
      if (images[i]) {
        const img = images[i];
        const scale = Math.max((cardW - 32) / img.width, 286 / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, x + 16 + ((cardW - 32) - dw) / 2, y + 16 + (286 - dh) / 2, dw, dh);
      }
      ctx.restore();

      // Grade Pill
      roundRectPath(ctx, x + 30, y + 30, 148, 36, 10);
      ctx.fillStyle = '#e2f7ea';
      ctx.fill();
      ctx.fillStyle = '#113e30';
      ctx.font = '800 17px "Plus Jakarta Sans", Segoe UI, sans-serif';
      ctx.fillText((it.grade || 'Grade A').slice(0, 13), x + 44, y + 54);

      // Title & SKU
      ctx.fillStyle = '#f0f6f4';
      ctx.font = '700 23px "Plus Jakarta Sans", Segoe UI, sans-serif';
      ctx.fillText(String(it.title || 'Imported Item').slice(0, 26), x + 22, y + 344);

      ctx.fillStyle = '#9db7b1';
      ctx.font = '600 18px "Plus Jakarta Sans", Segoe UI, sans-serif';
      ctx.fillText(`${it.sku} • ${String(it.category || '').slice(0, 24)}`, x + 22, y + 375);

      // Price Pill
      roundRectPath(ctx, x + 22, y + 392, cardW - 44, 40, 11);
      ctx.fillStyle = '#126650';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 24px "Plus Jakarta Sans", Segoe UI, sans-serif';
      ctx.fillText(money(it.asking_price), x + 38, y + 420);
    }

    // Bottom Order Callout Strip
    roundRectPath(ctx, 56, 1184, W - 112, 114, 24);
    ctx.fillStyle = '#acf0c9';
    ctx.fill();
    ctx.fillStyle = '#0d302a';
    ctx.font = '800 22px "Plus Jakarta Sans", Segoe UI, sans-serif';
    ctx.fillText('MESSAGE ON WHATSAPP OR VISIT COUNTER TO RESERVE', 92, 1230);
    ctx.font = '900 34px "Plus Jakarta Sans", Segoe UI, sans-serif';
    ctx.fillText(`WhatsApp / Call: ${sPhone}`, 92, 1274);

    const dataUrl = canvas.toDataURL('image/png');
    const caption = [
      `*NEW ARRIVALS AT ${sName.toUpperCase()}*`,
      ...chosen.map((it, idx) => `${idx + 1}. *${it.title}* (${it.sku}) — *${money(it.asking_price)}*`),
      sAddr ? `Location: ${sAddr}` : '',
      sPhone ? `Order / Reserve: ${sPhone}` : ''
    ].filter(Boolean).join('\n');

    document.getElementById('khata-modal-title').textContent = 'WhatsApp Status Arrival Poster';
    document.getElementById('khata-modal-body').innerHTML = `
      <p class="fine" style="margin-bottom:10px;">Ready for WhatsApp Status, Broadcast Lists, or Facebook/Instagram Stories (${chosen.length} featured items).</p>
      <img src="${dataUrl}" alt="Shop Arrival Poster" style="width:100%;max-height:410px;object-fit:contain;border-radius:12px;border:1px solid var(--border);background:#0b201c;" />
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px;">
        <button type="button" class="btn btn-success" id="btn-download-poster-png" style="grid-column:1 / -1;min-height:42px;">
          ${icon('download', 15)} Download HD Poster (.png)
        </button>
        <button type="button" class="btn btn-primary" id="btn-share-poster-native">
          ${icon('share', 14)} Share Image
        </button>
        <button type="button" class="btn btn-ghost" id="btn-copy-poster-caption">
          ${icon('copy', 14)} Copy WA Caption
        </button>
      </div>
    `;
    openModal('modal-khata');

    document.getElementById('btn-download-poster-png')?.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${shopFileName(sName)}-arrivals-${State.today || 'poster'}.png`;
      a.click();
      showToast('Downloaded HD Arrival Poster!');
    });

    document.getElementById('btn-copy-poster-caption')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(caption);
        showToast('WhatsApp caption copied!');
      } catch {
        showToast('Could not copy caption automatically.', '#d97706');
      }
    });

    document.getElementById('btn-share-poster-native')?.addEventListener('click', async () => {
      try {
        const blob = await (await fetch(dataUrl)).blob();
        const file = new File([blob], `${shopFileName(sName)}-arrivals.png`, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ title: sName, text: caption, files: [file] });
          return;
        }
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
      const waUrl = `https://wa.me/?text=${encodeURIComponent(caption)}`;
      window.open(waUrl, '_blank', 'noopener');
    });
  }

  window.PromoPoster = { openWhatsappPromoPoster };

  // --------------------------------------------------------------------------
  // 7. WIRE ALL NEW CONTROLS ON DOM READY
  // --------------------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', () => {
    registerPwaAndKeepAlive();

    // PWA Native 1-Click Install & Silent Auto-Update Trigger
    const triggerInstallOrGuide = async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice?.outcome === 'accepted') {
          deferredInstallPrompt = null;
          syncPwaButtonsVisibility();
        }
        return;
      }
      if (isIosSafariDevice()) {
        openModal('modal-install-guide');
      }
    };
    document.querySelectorAll('.pwa-install-trigger').forEach((btn) => {
      btn.addEventListener('click', triggerInstallOrGuide);
    });

    document.getElementById('btn-force-app-update')?.addEventListener('click', async () => {
      try {
        showToast('Checking & applying latest app update...');
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        // Re-fetch manifest & icons fresh so browser updates installed shortcut assets
        await Promise.allSettled([
          fetch('/manifest.webmanifest?v=4.4.3', { cache: 'reload' }),
          fetch('/icon-192.png?v=4.4.3', { cache: 'reload' }),
          fetch('/icon-512.png?v=4.4.3', { cache: 'reload' }),
          fetch('/icon-maskable-512.png?v=4.4.3', { cache: 'reload' })
        ]);
        if (swRegistration) {
          await swRegistration.update().catch(() => {});
          if (swRegistration.waiting) swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        setTimeout(() => window.location.reload(), 350);
      } catch {
        window.location.reload();
      }
    });

    document.getElementById('btn-copy-keepalive')?.addEventListener('click', async () => {
      const url = `${window.location.origin}/api/health`;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Copied 24/7 Keep-Alive Health URL!');
      } catch {
        showToast(url);
      }
    });

    // Offline Sync Pill & Auto-Flush on Reconnect
    document.getElementById('offline-sync-pill')?.addEventListener('click', () => {
      if (!navigator.onLine) return showToast('Still offline — queued sales will auto-sync once internet returns.', '#d97706');
      flushOfflineQueue();
    });
    window.addEventListener('online', () => {
      renderOfflineQueueBadge();
      setTimeout(flushOfflineQueue, 600);
    });
    window.addEventListener('offline', renderOfflineQueueBadge);

    // Bluetooth Printer Controls (Settings + Slip Modal + Android RawBT)
    const updatePrinterHardwarePill = () => {
      if (typeof renderHeader === 'function') renderHeader();
    };

    document.getElementById('btn-connect-bluetooth')?.addEventListener('click', async () => {
      try {
        const name = await window.ThermalEngine.connectBluetoothPrinter();
        updatePrinterHardwarePill();
        showToast(`Connected Bluetooth Printer: ${name}`);
      } catch (err) {
        if (err?.name !== 'NotFoundError') showToast(err.message, '#d97706');
      }
    });

    document.getElementById('btn-bt-escpos-now')?.addEventListener('click', async () => {
      if (!State.activeSlipSale) return;
      try {
        if (!window.ThermalEngine.isBluetoothConnected()) {
          await window.ThermalEngine.connectBluetoothPrinter();
          updatePrinterHardwarePill();
        }
        await window.ThermalEngine.sendBluetoothEscPosSale(State.activeSlipSale, State.settings);
        showToast('Printed on Bluetooth Mini Thermal Printer!');
      } catch (err) {
        if (err?.name !== 'NotFoundError') showToast(err.message, '#d97706');
      }
    });

    document.getElementById('btn-rawbt-android-now')?.addEventListener('click', () => {
      if (!State.activeSlipSale) return;
      window.ThermalEngine.sendAndroidRawBtSale(State.activeSlipSale, State.settings);
      showToast('Sent slip to Android RawBT Thermal Service!');
    });

    // Camera Barcode Scanner Triggers
    document.getElementById('btn-pos-camera-scan')?.addEventListener('click', () => openBarcodeScanner('pos'));
    document.getElementById('btn-sales-camera-scan')?.addEventListener('click', () => openBarcodeScanner('sales'));
    document.getElementById('btn-close-barcode-scanner')?.addEventListener('click', () => {
      stopBarcodeScanner();
      closeModal('modal-barcode-scanner');
    });
    document.getElementById('form-barcode-manual')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = document.getElementById('barcode-manual-input')?.value.trim();
      if (val) handleScannedCode(val);
    });

    // Bale Tier Pricer Reactivity
    document.getElementById('snap-default-lot')?.addEventListener('change', renderBaleTierBar);

    // Nightly Owner Audit Digest & WhatsApp Arrival Poster
    document.getElementById('btn-owner-audit-digest')?.addEventListener('click', openOwnerAuditDigest);
    document.getElementById('btn-generate-promo-poster')?.addEventListener('click', openWhatsappPromoPoster);
  });
})();
