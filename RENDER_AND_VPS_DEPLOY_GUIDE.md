# Retail POS 4.2 deployment and recovery

## Before changing an existing server

A service restart can erase a free Render instance's local SQLite files. Check for active shops **before** changing environment settings, restarting or merging a deployment. Stop new entries during the cutover.

If there are shops, preserve their data first. An authorized owner should export each shop and verify the JSON, photos, totals and latest receipt. Basic exports omit login credentials, staff accounts, sessions and the counter PIN. Restore keeps the receiving shop's registered profile and receipt notes. Record these settings separately. For a full migration that retains existing logins, arrange a private, verified database migration before replacing the instance. This version does not automatically migrate SQLite.

## Configure an empty service

1. Choose a dedicated PostgreSQL database in a region close to the web service. Stay within the selected free plan and check its limits. A Neon pooled connection is supported. Keep database access private.
2. Save the PostgreSQL connection URL directly as the secret environment variable `POS_DATABASE_URL` in the Render web service. Use the provider's standard host, user, password, port and database path. Keep the URL out of chat, repository files, logs and browser code. The app requires verified TLS for remote servers. For a fresh, dedicated database, run `postgres-setup.sql` once in a transaction using a separate migration owner and a direct connection. Use an application role with read/write access to tables and sequence usage in the public schema. Confirm that the owner’s new tables and sequences inherit these rights. The Render runtime checks for the tables at startup and does not create database objects. Do not give the web service the administrator connection. Outside Render, set `POS_PREPROVISIONED=true` to use the same arrangement.
3. Keep the existing Docker deployment or use Node 22.20 with `npm ci --omit=dev` and `npm start`. The service listens on `PORT`. The default timezone is Asia/Karachi. Keep the service on a single instance for live browser events. Configure the database before deploying this release. Reverting to an older SQLite-only release will hide PostgreSQL records.
4. Check `/api/health` for Retail POS 4.2 and `storage` set to `postgresql`. This is a process check after startup. Visit the sign-in page to exercise the database. Test a disposable shop, photo and checkout. Restart the app, sign in again and verify the same sale, stock balance, photo and shop name. Verify that a different shop starts empty. Check the recovery timestamp, download a copy and verify the contents.
5. Confirm limits, export copies and test recovery before recording real sales. If connectivity fails during checkout, check recent receipts when the connection returns. Retry the original checkout with its same reference to avoid duplicates.

## Recovery and limits

- Business writes commit before the app confirms them. Unfinished carts are temporary drafts scoped to a browser tab.
- On PostgreSQL, the first qualifying change each day and day close schedule one compressed recovery copy per shop. Each new copy replaces the previous one. Closing the web service immediately can interrupt the copy. Verify its saved time in Settings. An owner can download it for use with Restore Backup.
- Store independent exports on a private device. In a desktop Chromium browser over HTTPS, choose a backup folder for this open session. Other browsers can export manually. Repeated backups include photos and consume network transfer. Check database, network and compute limits regularly.
- JSON restores accept up to 60 MiB. The automatic copy also limits encoded photo data to 55 MiB. Arrange a database-level backup before reaching these limits. Keep exports private. Check the export size and contents before any reset.
- Restoring replaces transaction data for the active shop. Confirm the business name and currency, preserve a fresh copy first, and reconcile inventory, customer credit, expenses and sales afterward. Use separate credentials for each staff member.

## Development tests

`npm test` uses a disposable local SQLite database and ignores the production connection. For PostgreSQL, set `POS_TEST_DATABASE_URL` to a fresh, empty loopback database whose name starts with `retailtest_`, then run `npm test`. Use a new database per run. The suite covers concurrent sales, two shops, staff access, backup and restore, transaction rollback, and restart with a new empty app directory on PostgreSQL.
