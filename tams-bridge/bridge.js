#!/usr/bin/env node
// TAMS Bridge
// Runs on the school's ERP server. Reads students and classes from the ERP
// (SQL Server, read-only) and sends them to TAMS over HTTPS. Nothing on the
// school network is opened to the internet: the bridge only makes outgoing calls.
//
//   node bridge.js          check in with TAMS once; sync if TAMS says it's time
//                           (Windows runs this every 2 minutes — see install.cmd)
//   node bridge.js check    test the ERP and TAMS connections and print the results
//   node bridge.js sync     sync right now, whatever the schedule says

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = '1.0.0';
const DIR = __dirname;
const LOG_DIR = path.join(DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'bridge.log');
const STATE_FILE = path.join(DIR, 'state.json');
const BATCH = 1000;
const REQUIRED = ['TAMS_URL', 'BRIDGE_KEY', 'ERP_DB_NAME', 'ERP_DB_USER', 'ERP_DB_PASSWORD'];

// ── Logging (kept to ~1 MB, previous file kept as bridge.log.1) ──────────────
function log(level, message) {
  const line = `${new Date().toISOString()} [${level}] ${message}`;
  (level === 'ERROR' ? console.error : console.log)(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1_000_000) {
      fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
    fs.appendFileSync(LOG_FILE, line + os.EOL);
  } catch {
    /* logging must never stop the bridge */
  }
}

// ── Settings from config.env ─────────────────────────────────────────────────
function loadConfig() {
  const file = path.join(DIR, 'config.env');
  if (!fs.existsSync(file)) {
    throw new Error('config.env not found. Copy config.example.env to config.env and fill it in.');
  }
  const cfg = { ERP_DB_SERVER: 'localhost', ERP_DB_PORT: '1433' };
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value) cfg[line.slice(0, eq).trim()] = value;
  }
  const missing = REQUIRED.filter(k => !cfg[k]);
  if (missing.length) throw new Error(`Missing in config.env: ${missing.join(', ')}`);
  cfg.TAMS_URL = cfg.TAMS_URL.replace(/\/+$/, '');
  return cfg;
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), ...patch }, null, 2));
  } catch {
    /* not critical */
  }
}

// ── TAMS (HTTPS) ─────────────────────────────────────────────────────────────
async function tams(cfg, method, route, body) {
  let res;
  try {
    res = await fetch(cfg.TAMS_URL + route, {
      method,
      headers: { 'content-type': 'application/json', 'x-bridge-key': cfg.BRIDGE_KEY },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    throw new Error(`Cannot reach TAMS at ${cfg.TAMS_URL} (${e.cause?.code || e.message}). Check the internet connection and TAMS_URL.`);
  }
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (res.status === 401) throw new Error('TAMS rejected the bridge key. Check BRIDGE_KEY matches ERP_BRIDGE_KEY on Vercel.');
  if (!res.ok) throw new Error(`TAMS ${route} answered ${res.status}: ${json.error || text.slice(0, 200)}`);
  return json;
}

// ── ERP (SQL Server) ─────────────────────────────────────────────────────────
async function connectErp(cfg) {
  const sql = require('mssql');
  const [server, instanceName] = cfg.ERP_DB_SERVER.split('\\');
  try {
    return await new sql.ConnectionPool({
      server,
      database: cfg.ERP_DB_NAME,
      user: cfg.ERP_DB_USER,
      password: cfg.ERP_DB_PASSWORD,
      ...(instanceName ? {} : { port: Number(cfg.ERP_DB_PORT) || 1433 }),
      options: { encrypt: cfg.ERP_DB_ENCRYPT === 'true', trustServerCertificate: true, ...(instanceName ? { instanceName } : {}) },
      connectionTimeout: 15_000,
      requestTimeout: 120_000,
      pool: { max: 2, min: 0 },
    }).connect();
  } catch (e) {
    throw new Error(explainSqlError(e.message));
  }
}

function explainSqlError(msg) {
  if (/Login failed/i.test(msg)) return 'ERP login failed: check ERP_DB_USER and ERP_DB_PASSWORD in config.env (or re-run setup-erp-login.cmd).';
  if (/ETIMEOUT|ESOCKET|ECONNREFUSED|Failed to connect/i.test(msg)) {
    return 'Cannot reach SQL Server: check ERP_DB_SERVER/ERP_DB_PORT and that TCP/IP is enabled in SQL Server Configuration Manager.';
  }
  if (/Cannot open database/i.test(msg)) return 'Cannot open the ERP database: check ERP_DB_NAME in config.env.';
  if (/permission was denied/i.test(msg)) return `Permission denied in the ERP database (re-run setup-erp-login.cmd): ${msg}`;
  return msg;
}

async function institutionName(pool) {
  try {
    const { recordset } = await pool.request().query('SELECT TOP 1 OrgName AS v FROM dbo.SysSetup');
    return (recordset[0]?.v || '').trim() || null;
  } catch {
    return null;
  }
}

// ── Sync ─────────────────────────────────────────────────────────────────────
async function syncStudents(cfg, pool, triggeredBy) {
  const sql = require('mssql');
  const { runId } = await tams(cfg, 'POST', '/api/erp/bridge/students', { action: 'start', triggeredBy });
  let last = '';
  let total = 0;
  try {
    for (;;) {
      const { recordset } = await pool
        .request()
        .input('last', sql.NVarChar(100), last)
        .input('size', sql.Int, BATCH)
        .query(`SELECT TOP (@size) AdmnNo, names, class, StudStatus
                  FROM dbo.Register
                 WHERE AdmnNo > @last
                 ORDER BY AdmnNo`);
      if (!recordset.length) break;
      total += recordset.length;
      last = recordset[recordset.length - 1].AdmnNo;
      await tams(cfg, 'POST', '/api/erp/bridge/students', { action: 'batch', runId, rows: recordset });
    }
    return await tams(cfg, 'POST', '/api/erp/bridge/students', { action: 'finish', runId, total });
  } catch (e) {
    await tams(cfg, 'POST', '/api/erp/bridge/fail', { runId, error: explainSqlError(e.message), triggeredBy }).catch(() => {});
    throw e;
  }
}

async function syncClasses(cfg, pool, triggeredBy) {
  try {
    // Class.programme may hold the programme's ID, Code or name; prefer ID, then Code.
    const { recordset } = await pool.request().query(`
      SELECT c.ID, c.names, c.programme, c.ClassStatus, p.department AS ProgDepartment
      FROM dbo.Class c
      OUTER APPLY (
        SELECT TOP 1 p.department
        FROM dbo.Programme p
        WHERE CAST(p.ID AS nvarchar(100)) = c.programme
           OR CAST(p.Code AS nvarchar(100)) = c.programme
           OR p.names = c.programme
        ORDER BY CASE
          WHEN CAST(p.ID AS nvarchar(100)) = c.programme THEN 0
          WHEN CAST(p.Code AS nvarchar(100)) = c.programme THEN 1
          ELSE 2 END
      ) p`);
    return await tams(cfg, 'POST', '/api/erp/bridge/classes', { rows: recordset, triggeredBy });
  } catch (e) {
    await tams(cfg, 'POST', '/api/erp/bridge/fail', { stage: 'classes', error: explainSqlError(e.message), triggeredBy }).catch(() => {});
    throw e;
  }
}

async function runSync(cfg, triggeredBy) {
  let pool;
  try {
    pool = await connectErp(cfg);
  } catch (e) {
    await tams(cfg, 'POST', '/api/erp/bridge/fail', { error: e.message, triggeredBy }).catch(() => {});
    throw e;
  }
  try {
    const name = await institutionName(pool);
    if (name) writeState({ institution: name });

    const started = Date.now();
    const s = await syncStudents(cfg, pool, triggeredBy);
    log('INFO', `Students: ${s.fetched} read, ${s.created} new, ${s.updated} updated, ${s.missing} no longer in ERP`);
    const c = await syncClasses(cfg, pool, triggeredBy);
    log('INFO', `Classes: ${c.stored} read, ${c.created} new, ${c.renamed} renamed, ${(c.needsDepartment || []).length} need a department in TAMS`);
    log('INFO', `Sync finished in ${Math.round((Date.now() - started) / 1000)}s`);
  } finally {
    await pool.close().catch(() => {});
  }
}

// ── Commands ─────────────────────────────────────────────────────────────────
async function pollOnce(cfg) {
  const q = new URLSearchParams({ hostname: os.hostname(), version: VERSION });
  const { institution } = readState();
  if (institution) q.set('institution', institution);

  const answer = await tams(cfg, 'GET', `/api/erp/bridge/poll?${q}`);
  if (!answer.sync) return;
  log('INFO', `Sync requested (${answer.reason}${answer.triggeredBy ? `, by ${answer.triggeredBy}` : ''})`);
  await runSync(cfg, answer.triggeredBy || 'Bridge');
}

async function check(cfg) {
  let ok = true;
  const line = (good, label, detail) => {
    if (!good) ok = false;
    console.log(`${good ? '  OK  ' : ' FAIL '} ${label.padEnd(22)} ${detail}`);
  };

  console.log(`\nTAMS Bridge ${VERSION} on ${os.hostname()}\n`);

  let pool;
  try {
    pool = await connectErp(cfg);
    line(true, 'ERP connection', `${cfg.ERP_DB_SERVER} / ${cfg.ERP_DB_NAME}`);
    const name = await institutionName(pool);
    line(!!name, 'Institution', name || 'Could not read SysSetup.OrgName (re-run setup-erp-login.cmd)');
    if (name) writeState({ institution: name });

    const probes = [
      ['Active students', "SELECT COUNT(*) AS v FROM dbo.Register WHERE StudStatus = 'Active'"],
      ['Active classes', "SELECT COUNT(*) AS v FROM dbo.Class WHERE ClassStatus = 'Active'"],
      ['Programmes', 'SELECT COUNT(*) AS v FROM dbo.Programme'],
    ];
    for (const [label, query] of probes) {
      try {
        const { recordset } = await pool.request().query(query);
        line(true, label, Number(recordset[0].v).toLocaleString());
      } catch (e) {
        line(false, label, explainSqlError(e.message));
      }
    }
  } catch (e) {
    line(false, 'ERP connection', e.message);
  } finally {
    if (pool) await pool.close().catch(() => {});
  }

  try {
    const q = new URLSearchParams({ hostname: os.hostname(), version: VERSION });
    const { institution } = readState();
    if (institution) q.set('institution', institution);
    await tams(cfg, 'GET', `/api/erp/bridge/poll?${q}`);
    line(true, 'TAMS connection', cfg.TAMS_URL);
  } catch (e) {
    line(false, 'TAMS connection', e.message);
  }

  console.log(ok ? '\nEverything is ready.\n' : '\nFix the FAIL lines above, then run this check again.\n');
  return ok;
}

async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) throw new Error(`Node.js 18 or newer is required (this is ${process.versions.node}).`);

  const command = process.argv[2] || 'poll';
  const cfg = loadConfig();

  if (command === 'check') return (await check(cfg)) ? 0 : 1;
  if (command === 'sync') {
    log('INFO', 'Manual sync started');
    await runSync(cfg, `Manual (${os.hostname()})`);
    return 0;
  }
  if (command === 'poll') {
    await pollOnce(cfg);
    return 0;
  }
  console.log('Usage: node bridge.js [check | sync]');
  return 1;
}

main()
  .then(code => process.exit(code))
  .catch(e => {
    log('ERROR', e.message);
    process.exit(1);
  });
