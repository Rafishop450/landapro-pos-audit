# LandaPro POS v3 — Render.com Cloud & Future VPS Deployment Guide

All files in `landa_maal_pos/` are 100% production-ready for **Render.com (Free or Paid Tier)** and future **1-Click Migration to your own Ubuntu/Linux VPS**.

---

## Built-In Shop Registration, Login & Staff Security (v3)

- **First Visit Flow:** When you open your deployed Render URL for the first time, the app automatically opens **Create Your Shop Account (Register)**.
- **Mandatory Shop Name Onboarding:** You enter your **Shop Name** (e.g., *Al-Madina Landa & Blanket House*), Owner Name, Login Email/Username, Password, and optional 4-Digit Recovery PIN.
- **Dynamic Shop Branding Everywhere:** Your registered Shop Name immediately brands the App Header, Browser Tab, **58mm & 80mm Customer Thermal Slips**, **Price Tag Slips**, **WhatsApp Khata Reminders**, and **Nightly Audit Z-Slips**.
- **Multi-Staff Logins:** Under **Team & Settings**, the Shop Owner can create individual **Cashier** or **Manager** logins (Cashiers can upload items, bill customers, and print slips while Owner Profit & Bale Costs remain hidden).

---

## Exact Render Settings (Where Everything Goes)

Render deploys web apps directly from a **GitHub Repository**:

1. **GitHub Repository:** Push this `landa_maal_pos` folder (already initialized with `git init` on branch `main`) or upload `landa_maal_pos_render_ready.zip` to a new GitHub repository (e.g., `landapro-pos`).
2. **In Render Dashboard (`https://dashboard.render.com`):**
   - **Option A — Automatic Blueprint (Fastest):** Click **New +** → **Blueprint** → Connect your GitHub repo → Click **Apply** (`render.yaml` fills everything automatically!).
   - **Option B — Manual Web Service:** Click **New +** → **Web Service** → Connect your GitHub repo and use:
     - **Runtime:** `Node`
     - **Build Command:** `npm install`
     - **Start Command:** `npm start`
     - **Instance Type:** `Free` (for complete testing) or `Starter`
     - **Health Check Path:** `/api/health`
     - **Environment Variables:**
       - `NODE_VERSION` = `22.20.0`
       - *(Optional if you attach a Render Persistent Disk later)*: `DATA_DIR` = `/var/data`

---

## Moving From Render Free Tier -> Your Own VPS Later (Zero Data Loss)

1. Inside the app (**Team & Settings → Portable Cloud Backup**), click **Download Full Backup (`.json`)** anytime — 100% of your uploaded item photos, custom categories, bales, receipts, Khata balances, and audit logs are embedded inside that single `.json` file.
2. When you move to your own Ubuntu VPS later:
   ```bash
   git clone <your-repo-url> /opt/landapro-pos
   cd /opt/landapro-pos
   npm install -g pm2 && pm2 start ecosystem.config.cjs && pm2 save
   ```
3. Register your Owner login on the VPS and click **Restore Backup (`.json`)** — all items, photos, receipts, and audits restore in 2 seconds!
