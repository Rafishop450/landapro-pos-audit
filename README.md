# Retail POS 4.2

The public entry screen is neutral. Each registration creates an independent shop with a unique login ID. A separate registration creates another business. To share inventory and sales with a colleague, the owner adds a staff login in Settings.

The registered business name appears on the counter, receipts, product tags, reports, exports and backup filenames. Change business details in Settings. An empty shop starts at zero cash with no target or sales policy. Set the opening drawer amount, sales goal and exchange terms before selling. Starter data is optional.

Sign out before changing shops on a shared device. Signing out clears the active drafts and signed-in screens in other tabs. Use separate browser profiles if two shops need to stay open at once. A backup restore leaves the current profile, contact details, currency and receipt notes in place. On a replacement server register the matching business name and currency before restoring a backup.

Run locally with Node 22.20 or newer, `npm ci` and `npm start`. The default port is 4550. Use `npm test` to run automated checks in a disposable database.

## At the counter

- Owners and managers start on Today. Select a chart bar for that day's report, or select a daily check to see the matching items or balances.
- Cashiers start on Checkout. Scan an SKU and press Enter. Use F1 for checkout, F2 for intake, F3 for reports, F4 to finish a sale, or F8 for a quick sale.
- Hold and resume sales in the same browser tab. Drafts use session storage. They do not reserve stock or survive sign-out. Review any changed quantities before checkout.
- Leave cash tendered blank for exact cash. Split must cover the total. Select Udhaar and identify the buyer to leave an outstanding balance. Payment and refund records do not transfer funds.
- Returns reduce credit first, then cash and then digital payments. A credit amount already collected that needs to go back is shown as cash to refund. Confirm the actual payout with the buyer. Net sales are attributed to the original receipt date. Cash drawer adjustments use the date of the return.
- Settings includes tax, daily goal, opening float, the low-stock threshold, printer width and auto-print. The default business timezone is Asia/Karachi. Set TZ consistently if running elsewhere.
- The counter lock conceals owner information on screen. Give each cashier a separate staff login before handing over a terminal.

## Storage and recovery

On Render, set `POS_DATABASE_URL` as a private environment variable before deploying. The server requires PostgreSQL on Render and stops when it cannot initialize the connection. This prevents an unconfigured restart from creating an empty local shop. No credentials belong in source control. See [Deployment and recovery](RENDER_AND_VPS_DEPLOY_GUIDE.md).

PostgreSQL holds business records, user accounts, sessions and photos. The owner can download a separate recovery copy from Settings after the first business change of the day or day close. There is one rolling copy per shop inside the same database. Allow a few seconds for the timestamp to appear. Check the date before using it. Database outages also affect access to that copy. The copy uses part of the provider's storage allowance.

For local development without a URL, SQLite stores records and media in the database under `DATA_DIR`. Local backups rotate across seven daily files. Make sure to preserve this directory when moving a local installation.

Open Settings and choose a private backup folder on a supported desktop browser over HTTPS. The open tab refreshes the day's file after changes. Keep this tab open and check its saved time. Each new folder session creates a separate file. Export a separate backup before resetting or restoring. For browsers without a folder picker, use Export Backup. Exports contain private customer and transaction data.

A restore replaces the active shop's transaction records. The JSON contains business records and photos. It excludes staff logins, passwords and the counter PIN. If the server is empty, register the shop first, restore its JSON as owner, then recreate staff accounts. Check stock totals, balances and the last receipt against your saved records. Keep independent copies in a private location.
