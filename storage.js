'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');

// Only SQL written in this project goes through this adapter. Values are always bound.
function postgresSQL(sql) {
  let index = 0;
  let query = sql.trim().replace(/\?/g, () => '$' + ++index)
    .replace(/\bMAX\(/g, 'GREATEST(').replace(/\bLIKE\b/g, 'ILIKE');
  if (/^INSERT INTO (shops|users|categories|lots|items|sales|customers|expenses|day_closures)\b/i.test(query)) {
    query += ' RETURNING id';
  }
  return query;
}

const requiredTables = ['shops', 'shop_identity', 'users', 'sessions', 'shop_settings', 'media_files', 'shop_snapshots', 'categories', 'lots', 'items', 'customers', 'sales', 'sale_items', 'expenses', 'khata_transactions', 'day_closures', 'checkout_requests', 'sale_returns', 'audit_logs'];

function open(filename) {
  const url = process.env.POS_DATABASE_URL?.trim();
  if (process.env.RENDER && !url) {
    throw new Error('Set POS_DATABASE_URL before deploying to Render. Temporary storage is disabled.');
  }
  // Hosted deployments use an existing database with a DML-only runtime role.
  // Local development can still create the test schema on a clean database.
  const provisioned = !!url && (!!process.env.RENDER || process.env.POS_PREPROVISIONED === 'true');
  const scope = new AsyncLocalStorage();
  let pool, local, tail = Promise.resolve();
  if (url) {
    const { Pool, types } = require('pg');
    let target;
    try { target = new URL(url); } catch { throw new Error('Invalid POS database configuration'); }
    if (!['postgres:', 'postgresql:'].includes(target.protocol) || !target.hostname || target.pathname.length < 2) {
      throw new Error('Provide a PostgreSQL database URL');
    }
    const development = !process.env.RENDER && ['localhost','127.0.0.1','[::1]'].includes(target.hostname);
    // Do not let a URL option (including sslmode=require) replace certificate checks.
    const config = {
      host: target.hostname.replace(/^\[|\]$/g, ''), port: Number(target.port || 5432),
      database: decodeURIComponent(target.pathname.slice(1)),
      user: decodeURIComponent(target.username), password: decodeURIComponent(target.password),
      ssl: development ? false : { rejectUnauthorized: true },
      enableChannelBinding: true, max: 4, idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 15000, application_name: 'retail-pos',
      types: { getTypeParser(oid, format) {
        return (oid === 1700 || oid === 20) && format !== 'binary' ? Number : types.getTypeParser(oid, format);
      }}
    };
    pool = new Pool(config);
    pool.on('error', () => console.error('Idle database connection closed.'));
  } else {
    const { DatabaseSync } = require('node:sqlite');
    local = new DatabaseSync(filename);
    local.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  }

  function context() {
    const tx = scope.getStore();
    if (!tx?.active) throw new Error('Database request outside transaction');
    return tx;
  }

  function prepare(sql) {
    if (local) return local.prepare(sql);
    const query = postgresSQL(sql);
    const run = async values => {
      const tx = context();
      try { return await tx.client.query(query, values); }
      catch (err) {
        // A caught statement failure must never turn into a successful checkout.
        tx.failed = true;
        console.error('Database statement failed', err.code || 'connection');
        if (err.code === '23505') throw new Error('This record already exists. Refresh and try again.');
        throw new Error('Database operation failed. Check the records before retrying.');
      }
    };
    return {
      async all(...values) { return (await run(values)).rows; },
      async get(...values) { return (await run(values)).rows[0]; },
      async run(...values) {
        const result = await run(values);
        return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id };
      }
    };
  }

  // Every request owns a connection and a consistent snapshot. Never keep a
  // connection while waiting for an HTTP upload or a server-sent event stream.
  async function transaction(fn, { token, write = false, initialize = false, snapshot = false, snapshotShop } = {}) {
    let release, client, broken = false, started = false;
    if (pool) client = await pool.connect();
    else {
      const previous = tail;
      tail = new Promise(done => { release = done; });
      await previous;
    }
    const tx = { client, active: true, effects: [] };
    const execute = sql => client ? client.query(sql) : local.exec(sql);
    try {
      const begin = !pool ? 'BEGIN' : snapshot && !snapshotShop ? 'BEGIN ISOLATION LEVEL REPEATABLE READ'
        : write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
      await execute(begin);
      started = true;
      if (pool) {
        if (initialize && !provisioned) {
          await client.query('SELECT pg_advisory_xact_lock(452100,0)');
          await client.query('CREATE SCHEMA IF NOT EXISTS retail_pos');
        }
        const schema = provisioned ? 'public' : 'retail_pos';
        await client.query(`SET LOCAL search_path = ${schema}; SET LOCAL statement_timeout = '25s'; SET LOCAL lock_timeout = '10s'`);
        if (snapshotShop) await client.query('SELECT pg_advisory_xact_lock(452100,$1)',[snapshotShop]);
        if (write && token) {
          // Serialize competing checkouts for one shop before reading its stock.
          await client.query('SELECT pg_advisory_xact_lock(452100,shop_id) FROM sessions WHERE token=$1', [token]);
        }
      }
      let result;
      if (initialize && provisioned) {
        const { rows } = await client.query(`
          SELECT count(*)::integer AS n FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relkind='r' AND c.relname=ANY($1::text[])
            AND has_table_privilege(c.oid,'SELECT')
            AND has_table_privilege(c.oid,'INSERT')
            AND has_table_privilege(c.oid,'UPDATE')
            AND has_table_privilege(c.oid,'DELETE')`, [requiredTables]);
        if (rows[0].n !== requiredTables.length) throw new Error('Database setup is incomplete');
      } else {
        result = await scope.run(tx, fn);
      }
      if (tx.failed && !tx.cancel) throw new Error('Database transaction failed');
      const completed = await execute(tx.cancel ? 'ROLLBACK' : 'COMMIT');
      started = false;
      if (client && !tx.cancel && completed.command !== 'COMMIT') throw new Error('Save not confirmed');
      if (!tx.cancel) for (const effect of tx.effects) {
        try { effect(); } catch { console.error('Post-commit notification failed'); }
      }
      tx.reply?.();
      return result;
    } catch (err) {
      if (started) {
        try { await execute('ROLLBACK'); } catch { broken = true; }
      }
      throw err;
    } finally {
      tx.active = false;
      if (client) client.release(broken);
      else release();
    }
  }

  return {
    postgres: Boolean(pool), prepare, transaction,
    outside(fn) { return scope.exit(fn); },
    exec(sql) {
      const cmd = ({BEGIN:'SAVEPOINT operation',COMMIT:'RELEASE SAVEPOINT operation',
        ROLLBACK:'ROLLBACK TO SAVEPOINT operation'})[sql] || sql;
      return pool ? context().client.query(cmd) : local.exec(cmd);
    },
    stage(status, reply) {
      const tx = scope.getStore();
      if (!tx?.active) return false;
      tx.cancel = status >= 400;
      tx.reply = reply;
      return true;
    },
    afterCommit(fn) { context().effects.push(fn); }
  };
}

module.exports = {open};

function warning(used,limit) {
  return [95,85,70].find(n=>limit && used>=limit*n/100) || 0;
}
module.exports.warning=warning;
