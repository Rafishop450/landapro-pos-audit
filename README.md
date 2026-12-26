# Retail POS 4.1

The public entry screen is neutral. Each registration creates an independent shop with a unique login ID. A separate registration creates another business. To share inventory and sales with a colleague, the owner adds a staff login in Settings.

The registered business name appears on the counter, receipts, product tags, reports, exports and backup filenames. Change business details in Settings. An empty shop starts at zero cash with no target or sales policy. Set the opening drawer amount, sales goal and exchange terms before selling. Starter data is optional.

Sign out before changing shops on a shared device. Signing out clears the active drafts and signed-in screens in other tabs. Use separate browser profiles if two shops need to stay open at once. A backup restore leaves the current profile, contact details, currency and receipt notes in place. On a replacement server register the matching business name and currency before restoring a backup.

Run locally with Node 22.20 or newer and `npm start`. The default port is 4550. Use `npm test` to run automated checks in a disposable database.

## At the counter

- Owners and managers start on Today. Select a chart bar for that day's report, or select a daily check to see the matching items or balances.
- Cashiers start on Checkout. Scan an SKU and press Enter. Use F1 for checkout, F2 for intake, F3 for reports, F4 to finish a sale, or F8 for a quick sale.
- Hold and resume sales in the same browser tab. Drafts use session storage. They do not reserve stock or survive sign-out. Review any changed quantities before checkout.
- Leave cash tendered blank for exact cash. Split must cover the total. Select Udhaar and identify the buyer to leave an outstanding balance. Payment and refund records do not transfer funds.
- Returns reduce credit first, then cash and then digital payments. A credit amount already collected that needs to go back is shown as cash to refund. Confirm the actual payout with the buyer. Net sales are attributed to the original receipt date. Cash drawer adjustments use the date of the return.
- Settings includes tax, daily goal, opening float, the low-stock threshold, printer width and auto-print. The default business timezone is Asia/Karachi. Set TZ consistently if running elsewhere.
- The counter lock conceals owner information on screen. Give each cashier a separate staff login before handing over a terminal.

## Storage and recovery

SQLite, uploaded photos and rotating server backups are stored under DATA_DIR. On the supplied Docker image this defaults to /var/data. A free Render service can lose all local files when it stops, restarts or redeploys. Its local backup folder has the same limitation. Use durable storage before running a real shop. Set POS_PERSISTENT_STORAGE=true only after attaching persistent storage at DATA_DIR and verifying it survives a restart.

Open Settings and choose a private backup folder on a supported desktop browser over HTTPS. The open tab refreshes the day's file after changes. Keep this tab open and check its saved time. Each new folder session creates a separate file. Export a separate backup before resetting or restoring. For browsers without a folder picker, use Export Backup. Exports contain private customer and transaction data.

A restore replaces the active shop's transaction records. The JSON contains business records and photos. It excludes staff logins, passwords and the counter PIN. If the server is empty, register the shop first, restore its JSON as owner, then recreate staff accounts. Check stock totals, balances and the last receipt against your saved records. Keep independent copies in a private location.
