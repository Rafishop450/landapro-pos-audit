const fs = require('node:fs');
const path = require('node:path');

// Studio-lit vector product photography renders (ZERO emojis — crisp architectural & textile silhouettes,
// lighting gradients, stitching, fabric folds, and soft studio drop-shadows)
function getArtworkInnerSvg(artType, accent1, accent2) {
  switch (artType) {
    case 'mink_blanket':
      return `
        <!-- Folded Plush Korean Double Mink Blanket Stack -->
        <ellipse cx="240" cy="348" rx="148" ry="22" fill="rgba(0,0,0,0.42)"/>
        <!-- Bottom Plush Layer -->
        <rect x="96" y="258" width="288" height="68" rx="32" fill="${accent2}" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
        <path d="M122 292 H358" stroke="rgba(255,255,255,0.18)" stroke-width="3" stroke-dasharray="10 8"/>
        <!-- Middle Folded Layer -->
        <rect x="104" y="202" width="272" height="66" rx="30" fill="${accent1}" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>
        <path d="M126 235 Q180 223 240 235 T354 235" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="3"/>
        <!-- Top Rolled Plush Mink Layer with Satin Ribbon Band -->
        <rect x="116" y="144" width="248" height="68" rx="34" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.38)" stroke-width="2"/>
        <circle cx="150" cy="178" r="22" fill="rgba(0,0,0,0.22)" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
        <path d="M150 166 A12 12 0 1 1 142 187" fill="none" stroke="rgba(255,255,255,0.5)" stroke-width="2.5" stroke-linecap="round"/>
        <!-- Luxury Satin Belly Band -->
        <rect x="218" y="142" width="46" height="186" rx="6" fill="rgba(255,255,255,0.88)"/>
        <rect x="225" y="185" width="32" height="54" rx="4" fill="#0f172a"/>
        <line x1="231" y1="202" x2="251" y2="202" stroke="#38bdf8" stroke-width="2.5"/>
        <line x1="231" y1="214" x2="251" y2="214" stroke="rgba(255,255,255,0.6)" stroke-width="2"/>
        <line x1="234" y1="225" x2="248" y2="225" stroke="#fbbf24" stroke-width="2"/>
      `;

    case 'comforter_quilt':
      return `
        <!-- Cloud Diamond-Quilted Winter Comforter / Razai -->
        <ellipse cx="240" cy="350" rx="152" ry="20" fill="rgba(0,0,0,0.4)"/>
        <rect x="92" y="138" width="296" height="194" rx="28" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.35)" stroke-width="2.5"/>
        <!-- Quilted Baffle Grid -->
        <path d="M96 186 H384 M96 235 H384 M96 284 H384 M166 140 V330 M240 140 V330 M314 140 V330" stroke="rgba(15,23,42,0.32)" stroke-width="2.5" stroke-dasharray="6 4"/>
        <!-- Folded Top-Right Corner Reveal -->
        <path d="M292 138 L388 228 L292 228 Z" fill="${accent2}" stroke="rgba(255,255,255,0.45)" stroke-width="2"/>
        <!-- Pair of Coordinated Pillows -->
        <rect x="122" y="114" width="102" height="48" rx="18" fill="#f8fafc" stroke="rgba(148,163,184,0.6)" stroke-width="2"/>
        <rect x="242" y="114" width="102" height="48" rx="18" fill="#e2e8f0" stroke="rgba(148,163,184,0.6)" stroke-width="2"/>
      `;

    case 'sherpa_throw':
      return `
        <!-- Reversible Sherpa Fleece Throw Blanket -->
        <ellipse cx="240" cy="346" rx="135" ry="18" fill="rgba(0,0,0,0.38)"/>
        <path d="M118 156 C118 136 362 136 362 156 L374 304 C374 326 106 326 106 304 Z" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.3)" stroke-width="2"/>
        <!-- Fluffy Sherpa Lambswool Trim Lining -->
        <rect x="108" y="274" width="264" height="44" rx="20" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/>
        <circle cx="136" cy="296" r="10" fill="#e2e8f0"/><circle cx="164" cy="296" r="11" fill="#f1f5f9"/>
        <circle cx="194" cy="296" r="10" fill="#e2e8f0"/><circle cx="224" cy="296" r="11" fill="#f1f5f9"/>
        <circle cx="254" cy="296" r="10" fill="#e2e8f0"/><circle cx="284" cy="296" r="11" fill="#f1f5f9"/>
        <circle cx="314" cy="296" r="10" fill="#e2e8f0"/><circle cx="344" cy="296" r="10" fill="#e2e8f0"/>
        <path d="M138 196 H342 M132 234 H348" stroke="rgba(255,255,255,0.24)" stroke-width="2.5"/>
      `;

    case 'puffer_jacket':
      return `
        <!-- Insulated Down Puffer Jacket Silhouette -->
        <ellipse cx="240" cy="356" rx="126" ry="18" fill="rgba(0,0,0,0.42)"/>
        <!-- Sleeves -->
        <path d="M162 132 L92 246 L132 268 L174 188 Z" fill="${accent2}" stroke="rgba(255,255,255,0.25)" stroke-width="2"/>
        <path d="M318 132 L388 246 L348 268 L306 188 Z" fill="${accent2}" stroke="rgba(255,255,255,0.25)" stroke-width="2"/>
        <!-- Torso -->
        <rect x="156" y="124" width="168" height="208" rx="22" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.34)" stroke-width="2.5"/>
        <!-- High Stand Collar / Hood -->
        <path d="M192 94 H288 L302 132 H178 Z" fill="${accent2}" stroke="rgba(255,255,255,0.38)" stroke-width="2"/>
        <!-- Quilted Puffer Channels -->
        <line x1="158" y1="166" x2="322" y2="166" stroke="rgba(0,0,0,0.38)" stroke-width="3"/>
        <line x1="158" y1="208" x2="322" y2="208" stroke="rgba(0,0,0,0.38)" stroke-width="3"/>
        <line x1="158" y1="250" x2="322" y2="250" stroke="rgba(0,0,0,0.38)" stroke-width="3"/>
        <line x1="158" y1="292" x2="322" y2="292" stroke="rgba(0,0,0,0.38)" stroke-width="3"/>
        <!-- Center Zipper & Chest Emblem -->
        <line x1="240" y1="100" x2="240" y2="332" stroke="rgba(255,255,255,0.65)" stroke-width="3"/>
        <rect x="266" y="146" width="28" height="10" rx="3" fill="rgba(255,255,255,0.85)"/>
      `;

    case 'hoodie':
      return `
        <!-- Heavyweight Streetwear Fleece Hoodie -->
        <ellipse cx="240" cy="354" rx="124" ry="18" fill="rgba(0,0,0,0.38)"/>
        <path d="M160 138 L94 256 L134 274 L174 192 Z" fill="${accent2}" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
        <path d="M320 138 L386 256 L346 274 L306 192 Z" fill="${accent2}" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
        <rect x="158" y="132" width="164" height="196" rx="18" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.3)" stroke-width="2"/>
        <!-- Hood & Drawstrings -->
        <path d="M188 94 C188 74 292 74 292 94 L306 136 H174 Z" fill="${accent1}" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
        <line x1="226" y1="134" x2="226" y2="184" stroke="#f8fafc" stroke-width="3" stroke-linecap="round"/>
        <line x1="254" y1="134" x2="254" y2="180" stroke="#f8fafc" stroke-width="3" stroke-linecap="round"/>
        <!-- Kangaroo Pocket -->
        <path d="M184 248 L200 248 L280 248 L296 248 L304 306 H176 Z" fill="rgba(0,0,0,0.2)" stroke="rgba(255,255,255,0.26)" stroke-width="2"/>
        <rect x="162" y="314" width="156" height="16" rx="5" fill="rgba(0,0,0,0.28)"/>
      `;

    case 'sneaker':
      return `
        <!-- Sculpted Running / Street Sneaker Profile -->
        <ellipse cx="240" cy="340" rx="154" ry="18" fill="rgba(0,0,0,0.45)"/>
        <!-- Upper Shoe Body -->
        <path d="M98 272 C98 228 134 196 176 188 L224 152 L254 166 C284 206 334 226 382 238 C396 242 400 262 394 276 Z" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.38)" stroke-width="2.5"/>
        <!-- Dynamic Midsole -->
        <path d="M88 272 H396 C402 288 394 306 376 308 H104 C88 308 82 288 88 272 Z" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/>
        <path d="M114 290 H374" stroke="${accent1}" stroke-width="4" stroke-linecap="round"/>
        <!-- Vector Side Stripe & Laces -->
        <path d="M158 248 L244 212 L292 246" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
        <line x1="236" y1="176" x2="254" y2="168" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/>
        <line x1="252" y1="190" x2="270" y2="182" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/>
        <line x1="268" y1="204" x2="286" y2="196" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/>
      `;

    case 'denim_jeans':
      return `
        <!-- Selvedge Straight-Fit Denim Jeans -->
        <ellipse cx="240" cy="358" rx="108" ry="16" fill="rgba(0,0,0,0.4)"/>
        <path d="M168 104 H312 L326 336 H256 L240 198 L224 336 H154 Z" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.3)" stroke-width="2.5"/>
        <!-- Waistband, Belt Loops & Gold Contrast Stitching -->
        <rect x="168" y="104" width="144" height="24" rx="4" fill="${accent2}" stroke="#fbbf24" stroke-width="1.8"/>
        <circle cx="240" cy="116" r="4.5" fill="#fbbf24"/>
        <path d="M172 146 Q198 154 206 128 M308 146 Q282 154 274 128" fill="none" stroke="#fbbf24" stroke-width="2" stroke-dasharray="4 3"/>
        <line x1="240" y1="128" x2="240" y2="184" stroke="#fbbf24" stroke-width="2"/>
        <!-- Selvedge Cuff Roll -->
        <rect x="153" y="320" width="72" height="18" rx="3" fill="#cbd5e1"/>
        <rect x="255" y="320" width="72" height="18" rx="3" fill="#cbd5e1"/>
      `;

    case 'leather_bag':
      return `
        <!-- Structured Leather Messenger / Crossbody Bag -->
        <ellipse cx="240" cy="348" rx="134" ry="18" fill="rgba(0,0,0,0.44)"/>
        <!-- Handle Arch -->
        <path d="M192 154 C192 106 288 106 288 154" fill="none" stroke="${accent2}" stroke-width="12" stroke-linecap="round"/>
        <!-- Main Leather Body -->
        <rect x="116" y="150" width="248" height="174" rx="22" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.32)" stroke-width="2.5"/>
        <!-- Flap & Twin Brass Buckle Straps -->
        <path d="M118 154 H362 L352 242 C350 256 130 256 128 242 Z" fill="${accent1}" stroke="rgba(255,255,255,0.38)" stroke-width="2"/>
        <rect x="166" y="196" width="22" height="68" rx="5" fill="${accent2}" stroke="#fbbf24" stroke-width="1.8"/>
        <rect x="292" y="196" width="22" height="68" rx="5" fill="${accent2}" stroke="#fbbf24" stroke-width="1.8"/>
        <rect x="163" y="226" width="28" height="18" rx="4" fill="none" stroke="#fbbf24" stroke-width="3.5"/>
        <rect x="289" y="226" width="28" height="18" rx="4" fill="none" stroke="#fbbf24" stroke-width="3.5"/>
      `;

    case 'curtain_rug':
      return `
        <!-- Velvet Blackout Drapes & Woven Turkish Rug Motif -->
        <ellipse cx="240" cy="352" rx="136" ry="18" fill="rgba(0,0,0,0.4)"/>
        <line x1="96" y1="108" x2="384" y2="108" stroke="#fbbf24" stroke-width="6" stroke-linecap="round"/>
        <circle cx="94" cy="108" r="8" fill="#fbbf24"/><circle cx="386" cy="108" r="8" fill="#fbbf24"/>
        <!-- Left & Right Pleated Velvet Drapes -->
        <path d="M114 110 H226 L204 226 L220 334 H110 L124 226 Z" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.32)" stroke-width="2"/>
        <path d="M254 110 H366 L356 226 L370 334 H260 L276 226 Z" fill="url(#itemGrad)" stroke="rgba(255,255,255,0.32)" stroke-width="2"/>
        <path d="M148 112 V332 M182 112 V332 M298 112 V332 M332 112 V332" stroke="rgba(0,0,0,0.28)" stroke-width="3"/>
        <path d="M118 226 Q162 238 206 226 M274 226 Q316 238 358 226" fill="none" stroke="#fbbf24" stroke-width="5" stroke-linecap="round"/>
      `;

    default:
      return `
        <!-- Studio Electronics / Premium Imported Surplus Piece -->
        <ellipse cx="240" cy="350" rx="116" ry="18" fill="rgba(0,0,0,0.42)"/>
        <path d="M146 238 C146 146 334 146 334 238" fill="none" stroke="url(#itemGrad)" stroke-width="22" stroke-linecap="round"/>
        <rect x="122" y="218" width="46" height="92" rx="22" fill="${accent1}" stroke="rgba(255,255,255,0.4)" stroke-width="2.5"/>
        <rect x="312" y="218" width="46" height="92" rx="22" fill="${accent1}" stroke="rgba(255,255,255,0.4)" stroke-width="2.5"/>
        <rect x="158" y="230" width="16" height="68" rx="8" fill="#38bdf8"/>
        <rect x="306" y="230" width="16" height="68" rx="8" fill="#38bdf8"/>
      `;
  }
}

function writeStudioSvgFile(uploadsDir, filename, artType, bgDark, accent1, accent2, sku, gradeLabel) {
  const filePath = path.join(uploadsDir, filename);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="420" viewBox="0 0 480 400">
    <defs>
      <radialGradient id="studioBg" cx="50%" cy="38%" r="72%">
        <stop offset="0%" stop-color="#1e293b"/>
        <stop offset="100%" stop-color="${bgDark}"/>
      </radialGradient>
      <linearGradient id="itemGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${accent1}"/>
        <stop offset="100%" stop-color="${accent2}"/>
      </linearGradient>
    </defs>
    <rect width="480" height="400" fill="url(#studioBg)"/>
    <!-- Subtle Studio Grid Floor Glow -->
    <circle cx="240" cy="185" r="145" fill="${accent1}" opacity="0.11"/>
    ${getArtworkInnerSvg(artType, accent1, accent2)}
  </svg>`;
  fs.writeFileSync(filePath, svg, 'utf8');
  return `/uploads/${filename}`;
}

module.exports = { writeStudioSvgFile };
