# Retail POS 4.3.1 deployment and recovery

## Before changing an existing server

A service restart can erase a free Render instance's local SQLite files. Check for active shops **before** changing environment settings, restarting or merging a deployment. Stop new entries during the cutover.

If there are shops, preserve their data first. An authorized owner should export each shop and verify the JSON, photos, totals and latest receipt. Basic exports omit login credentials, staff accounts, sessions and the counter PIN. Restore keeps the receiving shop's registered profile and receipt notes. Record these settings separately. For a full migration that retains existing logins, arrange a private, verified database migration before replacing the instance. This version does not automatically migrate SQLite.

## Configure an empty service

1. Choose a dedicated PostgreSQL database in a region close to the web service. Stay within the selected free plan and check its limits. A Neon pooled connection is supported. Keep database access private.
2. Save the PostgreSQL connection URL directly as the secret environment variable `POS_DATABASE_URL` in the Render web service. Use the provider's standard host, user, password, port and database path. Keep the URL out of chat, repository files, logs and browser code. The app requires verified TLS for remote servers. For a fresh, dedicated database, run `postgres-setup.sql` once in a transaction using a separate migration owner and a direct connection. Use an application role with read/write access to tables and sequence usage in the public schema. Confirm that the owner’s new tables and sequences inherit these rights. The Render runtime checks for the tables at startup and does not create database objects. Do not give the web service the administrator connection. Outside Render, set `POS_PREPROVISIONED=true` to use the same arrangement.
3. Keep the existing Docker deployment or use Node 22.20 with `npm ci --omit=dev` and `npm start`. The service listens on `PORT`. The default timezone is Asia/Karachi. Keep the service on a single instance for live browser events. Configure the database before deploying this release. Reverting to an older SQLite-only release will hide PostgreSQL records.
4. Check `/api/health` for Retail POS 4.3.1 and `storage` set to `postgresql`. This is a process check after startup. Visit the sign-in page to exercise the database. Test a disposable shop, photo and checkout. Restart the app, sign in again and verify the same sale, stock balance, photo and shop name. Verify that a different shop starts empty. Check the recovery timestamp, download a copy and verify the contents.
5. Confirm limits, export copies and test recovery before recording real sales. If connectivity fails during checkout, check recent receipts when the connection returns. Retry the original checkout with its same reference to avoid duplicates.

## Recovery and limits

- Business writes commit before the app confirms them. Unfinished carts are temporary drafts scoped to a browser tab.
- On PostgreSQL, the first qualifying change each day and day close schedule one compressed recovery copy per shop. Each new copy replaces the previous one. Closing the web service immediately can interrupt the copy. Verify its saved time in Settings. An owner can download it for use with Restore Backup.
- Store independent exports on a private device. In a desktop Chromium browser over HTTPS, choose a backup folder for this open session. Other browsers can export manually. Repeated backups include photos and consume network transfer. Check database, network and compute limits regularly.
- JSON restores accept up to 60 MiB. The automatic copy limits encoded photo data to 55 MiB and pauses near the shared capacity limit. Use the full .pos download for monthly backups and large shops. This is a compressed, unencrypted export specific to the registered workspace. See the [owner checklist](README.md#monthly-owner-checklist).
- Full archives use gzip-compressed line-delimited JSON, a SHA-256 integrity check and table counts. Files are streamed from a consistent database snapshot. Verification accepts 4 MiB parts up to 1.25 GiB compressed and 3 GiB expanded, subject to temporary disk, transfer, request time and database limits. Use a single app instance or sticky routing. A service restart invalidates pending checks.
- Temporary uploads are private to the owner session. A verification is valid for ten minutes. A matching archive and the owner's password are required to clear. The server rechecks the shop under its write lock before committing. Restore uses a transaction and requires an empty shop. There is no automatic monthly deletion or merge.
- Shared usage estimates include accessible PostgreSQL database files. Per-shop figures estimate record, encoded image and recovery payload bytes. Indexes, free space and overhead mean figures will differ from provider billing. The server uses the Neon capacity setting when available, or an optional POS_STORAGE_LIMIT_BYTES override on other installations. Keep headroom. Deleting records need not immediately reduce allocated size.
- Keep separate database-level backups for account recovery and migration. The app-level .pos restore requires the original registered shop. Keep exports private and avoid clearing any shop with outstanding obligations.

## Development tests

`npm test` uses a disposable local SQLite database and ignores the production connection. For PostgreSQL, set `POS_TEST_DATABASE_URL` to a fresh, empty loopback database whose name starts with `retailtest_`, then run `npm test`. Use a new database per run. The suite covers concurrent sales, two shops, staff access, backup and restore, transaction rollback, and restart with a new empty app directory on PostgreSQL.
