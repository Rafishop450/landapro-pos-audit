# Retail POS 4.3.1

The public entry screen is neutral. Each registration creates an independent shop with a unique login ID. A separate registration creates another business. To share inventory and sales with a colleague, the owner adds a staff login in Settings.

The registered business name appears on the counter, receipts, product tags, reports, exports and backup filenames. Change business details in Settings. An empty shop starts at zero cash with no target or sales policy. Set the opening drawer amount, sales goal and exchange terms before selling. Starter data is optional.

Sign out before changing shops on a shared device. Signing out clears the active drafts and signed-in screens in other tabs. Use separate browser profiles if two shops need to stay open at once. Full .pos backups belong to a specific registered shop. Legacy JSON imports preserve the current business profile and can be used for a matching business on a replacement server.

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

### Monthly owner checklist

1. Finish sales and stock edits on all counters. In Settings → Storage & backups choose **Download full backup**. Keep two private copies in separate locations. This compressed file contains customer and financial information and is not encrypted.
2. Select **Verify or restore a file** and choose the saved .pos file. Check the shop name, date and counts. If they match, close the panel for a normal monthly backup. A reminder appears in a later calendar month until verification. The app also warns at 70%, 85% and 95% of estimated shared capacity.
3. For extra space, review unused photos first. Cleanup excludes every photo still linked to a product, archived item or receipt. Space can become reusable while allocated size remains unchanged. Check provider capacity before relying on new writes.
4. Only for a complete fresh start, verify a current file, check **Select all shop records** under **Delete shop records**, review the counts, confirm the second copy, enter the owner password and type CLEAR. Choose **Delete selected records** to finish. Clearing removes stock, sales, returns, customers, balances, ledger, lots, day closes, expenses, audit history, photos and the rolling recovery copy. Opening cash resets to zero. Registration, staff, PIN, categories and other settings stay. A new audit entry records the action.
5. To go back, choose the saved file again in the same empty shop. Review the restore, enter the owner password and type RESTORE. Check the latest receipt, stock and balances. The archive restores the business profile, categories and settings. Separate periods cannot be merged. Save and verify the newer period before clearing it if you need to load an earlier one.

Account credentials, staff accounts, active sessions, counter PIN and unsaved drafts stay out of exports. Keep a database-level recovery plan for loss of the underlying registered shop. This workflow needs its original shop identity.

On a supported desktop browser over HTTPS, choose a private backup folder for the open session. Each new folder session uses a separate name. The owner gets .pos copies, while manager exports use legacy JSON. JSON restores accept at most 60 MiB into an empty shop. The daily database copy pauses at its size limit or when the estimated database usage reaches 95%. Always keep an independent copy.
