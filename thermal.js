// ============================================================================
// MINI THERMAL SLIP PRINTER ENGINE
//   - 58mm Mini Thermal Slip & 80mm Restaurant POS Slip & Express Token
//   - Direct WebSerial Raw ESC/POS Hardware Thermal Printing (Auto-Cut & Drawer Kick)
//   - Offline Code-128 SVG Barcode + High-DPI PNG Receipt Image Exporter + WhatsApp
// ============================================================================

window.ThermalEngine = (() => {
  let serialPort = null;
  let serialWriter = null;
  let btDevice = null;
  let btCharacteristic = null;

  function parseExchangeNote(notes) {
    const str = String(notes || '');
    const m = str.match(/EXCHANGE\|([^|]+)\|([^|]+)\|([0-9.]+)/);
    if (!m) return null;
    const credit = amount(m[3]);
    if (!(credit > 0)) return null;
    return { from_receipt: m[1], returned_sku: m[2], credit };
  }

  const CODE128B_PATTERNS = [
    '11011001100','11001101100','11001100110','10010011000','10010001100','10001001100','10011001000','10011000100',
    '10001100100','11001001000','11001000100','11000100100','10110011100','10011011100','10011001110','10111001100',
    '10011101100','10011100110','11001110010','11001011100','11001001110','11011100100','11001110100','11101101110',
    '11101001100','11100101100','11100100110','11101100100','11100110100','11100110010','11011011000','11011000110',
    '11000110110','10100011000','10001011000','10001000110','10110001000','10001101000','10001100010','11010001000',
    '11000101000','11000100010','10110111000','10110001110','10001101110','10111011000','10111000110','10001110110',
    '11101110110','11010001110','11000101110','11011101000','11011100010','11011101110','11101011000','11101000110',
    '11100010110','11101101000','11101100010','11100011010','11101111010','11001000010','11110001010','10100110000',
    '10100001100','10010110000','10010000110','10000101100','10000100110','10110010000','10110000100','10011010000',
    '10011000010','10000110100','10000110010','11000010010','11001010000','11110111010','11000010100','10001111010',
    '10100111100','10010111100','10010011110','10111100100','10011110100','10011110010','11110100100','11110010100',
    '11110010010','11011011110','11011110110','11110110110','10101111000','10100011110','10001011110','10111101000',
    '10111100010','11110101000','11110100010','10111011110','10111101110','11101011110','11110101110','11010000100',
    '11010010000','11010011100','1100011101011'
  ];

  function computeBarcodeBits(text) {
    const clean = String(text || 'LM-1001').replace(/[^\x20-\x7E]/g, '');
    let checksum = 104;
    let bits = CODE128B_PATTERNS[104];
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i) - 32;
      const idx = Math.max(0, Math.min(94, code));
      bits += CODE128B_PATTERNS[idx];
      checksum += idx * (i + 1);
    }
    bits += CODE128B_PATTERNS[checksum % 103];
    bits += CODE128B_PATTERNS[106];
    return { clean, bits };
  }

  function generateBarcodeSvg(text, height = 34) {
    const { clean, bits } = computeBarcodeBits(text);
    const barW = 1.35;
    const totalW = Math.ceil(bits.length * barW + 12);
    let rects = '';
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] === '1') {
        rects += `<rect x="${(6 + i * barW).toFixed(2)}" y="2" width="${barW.toFixed(2)}" height="${height}" fill="#000"/>`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${height + 16}" style="max-width:100%;height:${height + 14}px;display:block;margin:4px auto 0;">
      ${rects}
      <text x="${totalW / 2}" y="${height + 13}" text-anchor="middle" font-size="10" font-family="Consolas, monospace" font-weight="700" fill="#000">${escapeHtml(clean)}</text>
    </svg>`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const amount = v => Math.round((Number(v || 0)+Number.EPSILON)*100)/100;
  const activeUnits = line => Math.max(0, Number(line.qty)-Number(line.qty_returned||0));
  function fmtMoney(n, cur = 'Rs.') {
    const val = amount(n);
    if (val < 0) return `-${cur} ${Math.abs(val).toLocaleString()}`;
    return `${cur} ${val.toLocaleString()}`;
  }

  function buildSaleSlipHtml(sale, settings = {}, widthOverride = null) {
    const cur = settings.currency || 'Rs.';
    const widthClass = (widthOverride || settings.printer_width || '58mm') === '80mm' ? 'w-80mm' : 'w-58mm';
    const isExpress = widthOverride === 'express';
    const showSavings = settings.show_savings_on_slip !== 'false';
    const showBarcode = settings.show_barcode_on_slip !== 'false';

    const itemsRows = (sale.items || []).map((it, idx) => {
      const hasDisc = Number(it.asking_price) > Number(it.sold_price);
      return `
        <tr>
          <td colspan="3" class="t-bold">${idx + 1}. ${escapeHtml(it.title)} <span style="font-weight:400;">[${escapeHtml(it.sku)}]</span></td>
        </tr>
        <tr>
          <td style="padding-left:8px;">${activeUnits(it)} x ${Number(it.sold_price).toLocaleString()}${hasDisc ? ` <s style="font-size:10px;">${Number(it.asking_price).toLocaleString()}</s>` : ''}</td>
          <td class="t-right">${hasDisc ? `-${amount((it.asking_price - it.sold_price) * activeUnits(it))}` : ''}</td>
          <td class="t-right t-bold">${amount(it.line_total).toLocaleString()}</td>
        </tr>
      `;
    }).join('');

    const totalDiscount = Number(sale.total_discount || 0);
    const exInfo = parseExchangeNote(sale.notes);
    const exDiff = exInfo ? Math.max(0, amount(Number(sale.grand_total || 0) - exInfo.credit)) : 0;
    const refundedBanner = sale.status === 'REFUNDED'
      ? `<div class="t-savings-banner">*** REFUNDED / CANCELLED SLIP ***</div>`
      : (sale.is_offline_queued ? `<div class="t-savings-banner">OFFLINE SLIP • AUTO-SYNCS ONLINE</div>` : '');

    return `
      <div class="thermal-paper ${widthClass}">
        ${refundedBanner}
        ${sale.returns?.length ? '<div class="t-center">Returned '+fmtMoney(sale.returns.reduce((sum,r)=>sum+r.amount,0),cur)+'</div>' : ''}
        <div class="t-center">
          <div class="t-shop-title">${escapeHtml(settings.shop_name || 'Your shop')}</div>
          ${!isExpress && settings.shop_tagline ? `<div style="font-size:10.5px;">${escapeHtml(settings.shop_tagline)}</div>` : ''}
          ${settings.shop_address ? `<div style="font-size:10.5px;">${escapeHtml(settings.shop_address)}</div>` : ''}
          ${settings.shop_phone ? `<div class="t-bold" style="font-size:11px;">TEL / WA: ${escapeHtml(settings.shop_phone)}</div>` : ''}
          ${!isExpress && settings.receipt_header_note ? `<div style="font-size:10px;margin-top:2px;">${escapeHtml(settings.receipt_header_note)}</div>` : ''}
        </div>

        <div class="t-double-divider"></div>

        <div style="font-size:10.8px;">
          <div style="display:flex;justify-content:space-between;">
            <span>SLIP: <strong>${escapeHtml(sale.receipt_no)}</strong></span>
            <span>${escapeHtml((sale.created_at || '').slice(0, 16))}</span>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <span>Buyer: ${escapeHtml(sale.customer_name || 'Walk-in')}</span>
            <span>Desk: ${escapeHtml(sale.cashier_name || 'Owner')}</span>
          </div>
        </div>

        <div class="t-divider"></div>

        <table>
          <thead>
            <tr style="border-bottom:1px dashed #000;">
              <th style="text-align:left;">ITEM / QTY x RATE</th>
              <th class="t-right">DISC</th>
              <th class="t-right">AMT</th>
            </tr>
          </thead>
          <tbody>
            ${itemsRows}
          </tbody>
        </table>

        <div class="t-divider"></div>

        <table>
          <tr>
            <td>Items (${sale.items_count} pcs) Asking:</td>
            <td class="t-right">${fmtMoney(sale.asking_subtotal, cur)}</td>
          </tr>
          ${totalDiscount > 0 ? `
          <tr>
            <td class="t-bold">Special Bargain Off:</td>
            <td class="t-right t-bold">-${fmtMoney(totalDiscount, cur)}</td>
          </tr>` : ''}
          ${Number(sale.tax_amount) > 0 ? `
          <tr>
            <td>Tax:</td>
            <td class="t-right">${fmtMoney(sale.tax_amount, cur)}</td>
          </tr>` : ''}
        </table>

        <div class="t-total-box">
          <span>NET PAYABLE</span>
          <span>${fmtMoney(sale.grand_total, cur)}</span>
        </div>

        ${exInfo ? `
          <div style="border:1px dashed #000;padding:4px 6px;margin:5px 0;font-size:10.8px;">
            <div style="display:flex;justify-content:space-between;">
              <span>Exchange (${escapeHtml(exInfo.from_receipt)}):</span>
              <strong>-${fmtMoney(exInfo.credit, cur)}</strong>
            </div>
            <div style="display:flex;justify-content:space-between;margin-top:2px;font-weight:900;">
              <span>BALANCE DIFFERENCE:</span>
              <span>${fmtMoney(exDiff, cur)}</span>
            </div>
          </div>
        ` : ''}

        ${showSavings && totalDiscount > 0 ? `
          <div class="t-savings-banner">SPECIAL SAVINGS: ${fmtMoney(totalDiscount, cur)}</div>
        ` : ''}

        <table style="font-size:10.8px;">
          <tr>
            <td>Paid Mode:</td>
            <td class="t-right t-bold">${escapeHtml(sale.payment_method)}${sale.digital_ref ? ` (${escapeHtml(sale.digital_ref)})` : ''}</td>
          </tr>
          ${Number(sale.cash_paid) > 0 ? `
          <tr>
            <td>Cash Tendered:</td>
            <td class="t-right">${fmtMoney(sale.cash_tendered || sale.cash_paid, cur)}</td>
          </tr>
          <tr>
            <td class="t-bold">Change Returned:</td>
            <td class="t-right t-bold">${fmtMoney(sale.change_returned || 0, cur)}</td>
          </tr>` : ''}
          ${Number(sale.digital_paid) > 0 ? `
          <tr>
            <td>Digital (${escapeHtml(sale.digital_channel || sale.payment_method)}):</td>
            <td class="t-right">${fmtMoney(sale.digital_paid, cur)}</td>
          </tr>` : ''}
          ${Number(sale.udhaar_amount) > 0 ? `
          <tr>
            <td class="t-bold">Udhaar Balance Due:</td>
            <td class="t-right t-bold">${fmtMoney(sale.udhaar_amount, cur)}</td>
          </tr>` : ''}
        </table>

        ${showBarcode && !isExpress ? `
          <div class="t-divider"></div>
          <div class="t-center">${generateBarcodeSvg(sale.receipt_no, 30)}</div>
        ` : ''}

        <div class="t-divider"></div>
        <div class="t-center" style="font-size:10px;">
          ${escapeHtml(settings.receipt_footer_note || 'Thank you for shopping with us!')}
          <div style="margin-top:4px;font-weight:800;letter-spacing:0.4px;">${escapeHtml(settings.shop_name || '')}</div>
        </div>
      </div>
    `;
  }

  function buildItemTagSlipHtml(items, settings = {}) {
    const cur = settings.currency || 'Rs.';
    const list = Array.isArray(items) ? items : [items];
    const widthClass = (settings.printer_width || '58mm') === '80mm' ? 'w-80mm' : 'w-58mm';

    const blocks = list.map((it, i) => `
      <div style="${i > 0 ? 'border-top:2px dashed #000;padding-top:10px;margin-top:10px;' : ''}" class="t-center">
        <div style="font-size:10.5px;font-weight:800;">${escapeHtml(settings.shop_name || 'Your shop')}</div>
        <div style="font-size:11.8px;font-weight:800;margin:2px 0;">${escapeHtml(it.title)}</div>
        <div style="font-size:10px;">${escapeHtml(it.category)} • ${escapeHtml(it.grade)} • ${escapeHtml(it.size_label || 'Free')}</div>
        <div style="border:2px solid #000;padding:4px;margin:5px auto;font-size:17px;font-weight:900;">
          ${fmtMoney(it.asking_price, cur)}
        </div>
        ${generateBarcodeSvg(it.sku, 26)}
      </div>
    `).join('');

    return `<div class="thermal-paper ${widthClass}">${blocks}</div>`;
  }

  function buildZReportSlipHtml(report, settings = {}, closure = null) {
    const cur = settings.currency || 'Rs.';
    const widthClass = (settings.printer_width || '58mm') === '80mm' ? 'w-80mm' : 'w-58mm';
    const p = report.pnl;
    const d = report.payments_and_drawer;

    return `
      <div class="thermal-paper ${widthClass}">
        <div class="t-center">
          <div class="t-shop-title">${escapeHtml(settings.shop_name || 'Your shop')}</div>
          <div class="t-savings-banner">AUTOMATED AUDIT Z-REPORT SLIP</div>
          <div style="font-size:10.8px;">Window: <strong>${escapeHtml(report.period.start_date)}</strong> to <strong>${escapeHtml(report.period.end_date)}</strong></div>
          <div style="font-size:10px;">Generated: ${escapeHtml(report.period.generated_at)}</div>
        </div>
        <div class="t-double-divider"></div>
        <table>
          <tr><td>Completed Slips:</td><td class="t-right t-bold">${p.transactions_count}</td></tr>
          <tr><td>Pieces Sold:</td><td class="t-right t-bold">${p.items_sold_count} pcs</td></tr>
          <tr><td>Asking Value Sold:</td><td class="t-right">${fmtMoney(p.gross_asking_sales, cur)}</td></tr>
          <tr><td>Bargain Discounts (${p.discount_leakage_pct}%):</td><td class="t-right">-${fmtMoney(p.total_discounts_given, cur)}</td></tr>
          <tr><td class="t-bold">NET SALES REVENUE:</td><td class="t-right t-bold">${fmtMoney(p.net_sales_revenue, cur)}</td></tr>
          <tr><td>Cost of Goods (COGS):</td><td class="t-right">-${fmtMoney(p.total_cogs, cur)}</td></tr>
          <tr><td>Gross Profit:</td><td class="t-right">${fmtMoney(p.gross_merchandise_profit, cur)}</td></tr>
          <tr><td>Shop Expenses:</td><td class="t-right">-${fmtMoney(p.total_expenses, cur)}</td></tr>
        </table>
        <div class="t-total-box">
          <span>PURE NET PROFIT</span>
          <span>${fmtMoney(p.pure_net_profit, cur)}</span>
        </div>
        <div class="t-divider"></div>
        <div class="t-bold" style="margin-bottom:3px;">CASH &amp; WALLET RECONCILIATION</div>
        <table>
          <tr><td>Opening Drawer Float:</td><td class="t-right">${fmtMoney(d.opening_cash_float, cur)}</td></tr>
          <tr><td>+ Cash Sales:</td><td class="t-right">${fmtMoney(d.cash_sales_collected, cur)}</td></tr>
          <tr><td>+ Khata Cash Recovered:</td><td class="t-right">${fmtMoney(d.khata_cash_recovered, cur)}</td></tr>
          <tr><td>- Cash Expenses:</td><td class="t-right">-${fmtMoney(d.cash_expenses_paid, cur)}</td></tr>
          <tr style="border-top:1px dashed #000;"><td class="t-bold">EXPECTED DRAWER CASH:</td><td class="t-right t-bold">${fmtMoney(d.expected_cash_in_drawer, cur)}</td></tr>
          ${closure ? `
          <tr><td class="t-bold">PHYSICAL COUNTED:</td><td class="t-right t-bold">${fmtMoney(closure.counted_cash, cur)}</td></tr>
          <tr><td class="t-bold">VARIANCE:</td><td class="t-right t-bold">${fmtMoney(closure.variance, cur)}</td></tr>
          ` : ''}
          <tr><td>EasyPaisa Wallet:</td><td class="t-right">${fmtMoney(d.easypaisa_total, cur)}</td></tr>
          <tr><td>JazzCash Wallet:</td><td class="t-right">${fmtMoney(d.jazzcash_total, cur)}</td></tr>
          <tr><td>Bank Transfer:</td><td class="t-right">${fmtMoney(d.bank_total, cur)}</td></tr>
          <tr><td>Udhaar Issued:</td><td class="t-right">${fmtMoney(d.udhaar_issued_in_period, cur)}</td></tr>
          <tr><td>Active Rack Stock:</td><td class="t-right">${report.live_inventory_audit.available_units} pcs</td></tr>
        </table>
        <div class="t-divider"></div>
        <div class="t-center" style="font-size:10px;font-weight:800;">${escapeHtml(settings.shop_name || '')}</div>
      </div>
    `;
  }

  // Export High-Resolution Thermal Slip PNG Image (great for sharing visual receipts on WhatsApp!)
  function downloadSaleSlipPng(sale, settings = {}) {
    const cur = settings.currency || 'Rs.';
    const w = 440;
    const itemLines = (sale.items || []).length;
    const name = String(settings.shop_name || 'Your shop');
    const heading=[name, settings.shop_tagline, settings.shop_address,settings.shop_phone && 'Ph/WA: '+settings.shop_phone].filter(Boolean);
    const footer=String(settings.receipt_footer_note || 'Thank you for shopping with us!');
    const h = 620 + itemLines * 64 + Math.ceil(footer.length/20)*18 + heading.reduce((sum,line)=>sum+Math.ceil(String(line).length/18)*24,0);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#000000';

    let y = 34;
    ctx.font = '900 18px Consolas, monospace';
    ctx.textAlign = 'center';
    for (const [index,value] of heading.entries()) {
      if(index) ctx.font='600 12px Consolas, monospace';
      let line='';
      for (const ch of String(value)) {
        if (line && ctx.measureText(line+ch).width > w-46) {
          ctx.fillText(line,w/2,y); y+=index?17:22;
          line='';
        }
        line+=ch;
      }
      ctx.fillText(line,w/2,y);
      y+=index?17:22;
    }

    const drawDash = () => {
      ctx.beginPath();
      ctx.setLineDash([5, 4]);
      ctx.moveTo(20, y);
      ctx.lineTo(w - 20, y);
      ctx.strokeStyle = '#000';
      ctx.stroke();
      ctx.setLineDash([]);
      y += 18;
    };

    drawDash();
    ctx.textAlign = 'left';
    ctx.font = '700 12.5px Consolas, monospace';
    ctx.fillText(`SLIP: ${sale.receipt_no}`, 22, y);
    ctx.textAlign = 'right';
    ctx.fillText((sale.created_at || '').slice(0, 16), w - 22, y);
    y += 18;
    ctx.textAlign = 'left';
    ctx.font = '500 12px Consolas, monospace';
    ctx.fillText(`Buyer: ${(sale.customer_name || 'Walk-in').slice(0, 24)}`, 22, y);
    ctx.textAlign = 'right';
    ctx.fillText(`${sale.items_count} pcs`, w - 22, y);
    y += 14;
    drawDash();

    for (let i = 0; i < (sale.items || []).length; i++) {
      const it = sale.items[i];
      ctx.textAlign = 'left';
      ctx.font = '700 12.5px Consolas, monospace';
      ctx.fillText(`${i + 1}. ${it.title.slice(0, 34)}`, 22, y);
      y += 17;
      ctx.font = '500 12px Consolas, monospace';
      ctx.fillText(`   ${activeUnits(it)} x ${amount(it.sold_price).toLocaleString()} [${it.sku}]`, 22, y);
      ctx.textAlign = 'right';
      ctx.font = '700 12.5px Consolas, monospace';
      ctx.fillText(fmtMoney(it.line_total, cur), w - 22, y);
      y += 22;
    }

    drawDash();
    const rowLR = (l, r, bold = false) => {
      ctx.font = `${bold ? '800 14px' : '600 12.5px'} Consolas, monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(l, 22, y);
      ctx.textAlign = 'right';
      ctx.fillText(r, w - 22, y);
      y += bold ? 24 : 19;
    };

    rowLR('Asking Subtotal:', fmtMoney(sale.asking_subtotal, cur));
    if (Number(sale.total_discount) > 0) {
      rowLR('Bargain Discount:', `-${fmtMoney(sale.total_discount, cur)}`);
    }

    if (sale.tax_amount) rowLR('Tax',fmtMoney(sale.tax_amount,cur));
    ctx.strokeRect(20, y - 14, w - 40, 32);
    y += 7;
    rowLR('NET PAYABLE:', fmtMoney(sale.grand_total, cur), true);
    y += 6;
    const pngEx = parseExchangeNote(sale.notes);
    if (pngEx) {
      rowLR(`Exchange (${pngEx.from_receipt}):`, `-${fmtMoney(pngEx.credit, cur)}`);
      rowLR('BALANCE DIFFERENCE:', fmtMoney(Math.max(0, amount(sale.grand_total - pngEx.credit)), cur), true);
    }
    rowLR('Payment Mode:', sale.payment_method);
    if (Number(sale.cash_paid) > 0) {
      rowLR('Cash Tendered:', fmtMoney(sale.cash_tendered || sale.cash_paid, cur));
      rowLR('Change Returned:', fmtMoney(sale.change_returned || 0, cur));
    }

    if(sale.digital_paid) rowLR(sale.digital_channel||'Digital',fmtMoney(sale.digital_paid,cur));
    if(sale.udhaar_amount) rowLR('Udhaar',fmtMoney(sale.udhaar_amount,cur));
    if(sale.status==='REFUNDED') rowLR('REFUNDED','',true);
    // Draw crisp Code-128 Barcode on PNG
    const { clean, bits } = computeBarcodeBits(sale.receipt_no);
    const barW = 1.8;
    const totalBarW = bits.length * barW;
    const startX = (w - totalBarW) / 2;
    y += 6;
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] === '1') {
        ctx.fillRect(startX + i * barW, y, barW, 34);
      }
    }
    y += 48;
    ctx.textAlign = 'center';
    ctx.font = '700 11.5px Consolas, monospace';
    ctx.fillText(clean, w / 2, y);
    y += 20;
    ctx.font = '500 11px Consolas, monospace';
    let footerLine='';
    for (const c of footer) {
      if (footerLine && ctx.measureText(footerLine+c).width>w-44) {
        ctx.fillText(footerLine,w/2,y);
        footerLine='';
        y+=16;
      }
      footerLine+=c;
    }
    ctx.fillText(footerLine,w/2,y);

    const a = document.createElement('a');
    const trimmed=document.createElement('canvas');
    trimmed.width=w; trimmed.height=Math.min(h,y+20);
    trimmed.getContext('2d').drawImage(canvas,0,0);
    a.href = trimmed.toDataURL('image/png');
    a.download = `${shopFileName(name)}_${sale.receipt_no}_slip.png`;
    a.click();
  }

  function printThermalHtml(htmlString) {
    const mount = document.getElementById('thermal-print-mount');
    if (!mount) return;
    mount.innerHTML = htmlString;
    setTimeout(() => {
      window.print();
    }, 60);
  }

  async function connectEscPosSerial() {
    if (!('serial' in navigator)) {
      throw new Error('Direct WebSerial requires Chrome or Edge. Standard Windows Print works on all browsers!');
    }
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 9600 });
    serialWriter = serialPort.writable.getWriter();
    return true;
  }

  function isSerialConnected() {
    return Boolean(serialPort && serialWriter);
  }

  function isBluetoothConnected() {
    return Boolean(btDevice && btDevice.gatt && btDevice.gatt.connected && btCharacteristic);
  }

  function getBluetoothPrinterName() {
    return isBluetoothConnected() ? (btDevice.name || 'BLE Printer') : '';
  }

  async function connectBluetoothPrinter() {
    if (!('bluetooth' in navigator)) {
      throw new Error('WebBluetooth requires Chrome/Edge on Android, Windows, or macOS. On Android you can also use RawBT mode!');
    }
    const BLE_SERVICES = [
      '000018f0-0000-1000-8000-00805f9b34fb',
      'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
      '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      '0000ff00-0000-1000-8000-00805f9b34fb',
      '0000ffe0-0000-1000-8000-00805f9b34fb'
    ];
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BLE_SERVICES
    });
    const server = await device.gatt.connect();
    const services = await server.getPrimaryServices();
    let writableChar = null;
    for (const svc of services) {
      const chars = await svc.getCharacteristics();
      for (const ch of chars) {
        if (ch.properties.write || ch.properties.writeWithoutResponse) {
          writableChar = ch;
          break;
        }
      }
      if (writableChar) break;
    }
    if (!writableChar) {
      throw new Error('Connected Bluetooth device does not expose an ESC/POS printable characteristic.');
    }
    btDevice = device;
    btCharacteristic = writableChar;
    device.addEventListener('gattserverdisconnected', () => {
      btCharacteristic = null;
    });
    return device.name || 'Bluetooth Thermal Printer';
  }

  function buildRawEscPosBytes(sale, settings = {}) {
    const enc = new TextEncoder();
    const cols = (settings.printer_width || '58mm') === '80mm' ? 48 : 32;
    const cur = settings.currency || 'Rs.';
    const line = '-'.repeat(cols) + '\n';
    const dline = '='.repeat(cols) + '\n';
    const exInfo = parseExchangeNote(sale.notes);

    function lr(left, right) {
      const l = String(left);
      const r = String(right);
      const spaces = Math.max(1, cols - l.length - r.length);
      return l + ' '.repeat(spaces) + r + '\n';
    }

    const chunks = [];
    const pushBytes = (...arr) => chunks.push(new Uint8Array(arr));
    const pushText = (txt) => chunks.push(enc.encode(txt));

    pushBytes(0x1B, 0x40);
    pushBytes(0x1B, 0x70, 0x00, 0x19, 0xFA);

    pushBytes(0x1B, 0x61, 0x01, 0x1B, 0x45, 0x01, 0x1D, 0x21, 0x10);
    pushText(`${settings.shop_name || 'Your shop'}\n`);
    pushBytes(0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00);
    if (settings.shop_tagline) pushText(settings.shop_tagline + '\n');
    if (settings.shop_address) pushText(`${settings.shop_address}\n`);
    if (settings.shop_phone) pushText(`Ph: ${settings.shop_phone}\n`);
    pushText(dline);

    pushBytes(0x1B, 0x61, 0x00);
    pushText(lr(`Slip: ${sale.receipt_no}`, (sale.created_at || '').slice(0, 16)));
    pushText(lr(`Buyer: ${(sale.customer_name || 'Walk-in').slice(0, 15)}`, `${sale.items_count} pcs`));
    pushText(line);

    for (const it of sale.items || []) {
      pushText(`${it.title.slice(0, cols)}\n`);
      pushText(lr(`  ${activeUnits(it)} x ${amount(it.sold_price)} [${it.sku}]`, `${amount(it.line_total)}`));
    }
    pushText(line);
    if (sale.tax_amount) pushText(lr('Tax:', fmtMoney(sale.tax_amount, cur)));
    pushText(lr('Asking Total:', `${cur} ${amount(sale.asking_subtotal)}`));
    if (Number(sale.total_discount) > 0) {
      pushText(lr('Bargain Discount:', `-${cur} ${amount(sale.total_discount)}`));
    }

    pushBytes(0x1B, 0x45, 0x01, 0x1D, 0x21, 0x10);
    pushText(lr('NET TOTAL:', `${cur} ${amount(sale.grand_total)}`));
    pushBytes(0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00);
    if (exInfo) {
      pushText(lr(`Exch (${exInfo.from_receipt}):`, `-${cur} ${amount(exInfo.credit)}`));
      pushBytes(0x1B, 0x45, 0x01);
      pushText(lr('BALANCE DIFF:', `${cur} ${Math.max(0, amount(sale.grand_total - exInfo.credit))}`));
      pushBytes(0x1B, 0x45, 0x00);
    }
    pushText(line);
    pushText(lr('Payment:', sale.payment_method));
    if (sale.digital_paid) pushText(lr(sale.digital_channel || 'Digital', fmtMoney(sale.digital_paid, cur)));
    if (sale.status === 'REFUNDED') pushText('REFUNDED\n');
    if (Number(sale.cash_paid) > 0) {
      pushText(lr('Cash Received:', `${cur} ${amount(sale.cash_tendered || sale.cash_paid)}`));
      pushText(lr('Change Back:', `${cur} ${amount(sale.change_returned || 0)}`));
    }
    if (Number(sale.udhaar_amount) > 0) {
      pushText(lr('Udhaar Balance:', `${cur} ${amount(sale.udhaar_amount)}`));
    }

    pushBytes(0x1B, 0x61, 0x01);
    pushText(`\n${settings.receipt_footer_note || 'Thank You!'}\n\n\n\n`);
    pushBytes(0x1D, 0x56, 0x42, 0x00);

    const totalLen = chunks.reduce((sum, arr) => sum + arr.length, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  }

  async function sendRawEscPosSale(sale, settings = {}) {
    if (!serialWriter) throw new Error('Mini Serial Thermal Printer not connected');
    const bytes = buildRawEscPosBytes(sale, settings);
    await serialWriter.write(bytes);
  }

  async function sendBluetoothEscPosSale(sale, settings = {}) {
    if (!isBluetoothConnected()) throw new Error('Bluetooth Thermal Printer not connected');
    const bytes = buildRawEscPosBytes(sale, settings);
    const chunkSize = 100;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.slice(i, i + chunkSize);
      if (btCharacteristic.properties.writeWithoutResponse && btCharacteristic.writeValueWithoutResponse) {
        await btCharacteristic.writeValueWithoutResponse(slice);
      } else {
        await btCharacteristic.writeValue(slice);
      }
      await new Promise((r) => setTimeout(r, 18));
    }
  }

  function sendAndroidRawBtSale(sale, settings = {}) {
    const bytes = buildRawEscPosBytes(sale, settings);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const b64 = btoa(binary);
    window.location.href = `rawbt:base64,${b64}`;
  }

  function buildWhatsAppReceiptUrl(sale, settings = {}) {
    const cur = settings.currency || 'Rs.';
    const lines = [
      `*${settings.shop_name || 'Your shop'}*`,
      settings.shop_address,
      settings.shop_phone,
      `Receipt: *${sale.receipt_no}*`,
      `Date: ${(sale.created_at || '').slice(0, 16)}`,
      `------------------------`,
      ...(sale.items || []).map((i, idx) => `${idx + 1}. ${i.title} (${i.sku}) — ${activeUnits(i)} x ${cur}${amount(i.sold_price)} = *${cur}${amount(i.line_total)}*`),
      `------------------------`,
      Number(sale.total_discount) > 0 ? `Special Bargain Discount: *-${cur} ${amount(sale.total_discount)}*` : null,
      sale.tax_amount ? 'Tax '+fmtMoney(sale.tax_amount,cur) : null,
      sale.status==='REFUNDED' ? 'REFUNDED' : null,
      `*NET TOTAL: ${cur} ${amount(sale.grand_total).toLocaleString()}*`,
      parseExchangeNote(sale.notes) ? `Exchange Credit (${parseExchangeNote(sale.notes).from_receipt}): *-${cur} ${amount(parseExchangeNote(sale.notes).credit).toLocaleString()}*` : null,
      parseExchangeNote(sale.notes) ? `*BALANCE DIFFERENCE: ${cur} ${Math.max(0, amount(sale.grand_total - parseExchangeNote(sale.notes).credit)).toLocaleString()}*` : null,
      `Paid via: ${sale.payment_method}`,
      `${settings.receipt_footer_note || 'Thank you for shopping!'}`
    ].filter(Boolean).join('\n');

    const cleanPhone = String(sale.customer_phone || '').replace(/[^0-9]/g, '');
    const intlPhone = cleanPhone.startsWith('03') ? '92' + cleanPhone.slice(1) : cleanPhone;
    return `https://wa.me/${intlPhone}?text=${encodeURIComponent(lines)}`;
  }

  return {
    parseExchangeNote,
    generateBarcodeSvg,
    buildSaleSlipHtml,
    buildItemTagSlipHtml,
    buildZReportSlipHtml,
    downloadSaleSlipPng,
    printThermalHtml,
    connectEscPosSerial,
    isSerialConnected,
    sendRawEscPosSale,
    connectBluetoothPrinter,
    isBluetoothConnected,
    getBluetoothPrinterName,
    sendBluetoothEscPosSale,
    sendAndroidRawBtSale,
    buildRawEscPosBytes,
    buildWhatsAppReceiptUrl
  };
})();
