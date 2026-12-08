// tams-bridge/bridge.js
// TAMS Bridge
// Runs on the school's ERP server. Reads terms, departments, subjects, staff,
// students, classes and trainer assignments from the ERP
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

const VERSION = '1.3.0';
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
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new Error('config.env not found. Run setup-erp-login.cmd, or copy config.example.env to config.env and fill it in.');
    }
    if (e.code === 'EACCES' || e.code === 'EPERM') {
      throw new Error('config.env is protected (it holds the ERP password). Run this from a Command Prompt or PowerShell opened as administrator.');
    }
    throw e;
  }
  const cfg = { ERP_DB_SERVER: 'localhost', ERP_DB_PORT: '1433' };
  for (const raw of text.split(/\r?\n/)) {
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
  if (cfg.TAMS_URL_BACKUP) cfg.TAMS_URL_BACKUP = cfg.TAMS_URL_BACKUP.replace(/\/+$/, '');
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
// TAMS_URL is the main address; TAMS_URL_BACKUP (optional) is tried only when
// the main one can't be reached (no answer, timeout, or a 502/503/504 gateway
// error). A wrong key or a missing route is a setup problem, so it is reported
// as it is instead of being hidden by switching addresses.

const tamsUrls = cfg => [cfg.TAMS_URL, cfg.TAMS_URL_BACKUP].filter(Boolean);
let preferred = 0; // the address that last answered, for the rest of this run

/** One request to one TAMS address. Errors carry .unreachable when a backup should be tried. */
async function tamsAt(cfg, base, method, route, body) {
  let res;
  try {
    res = await fetch(base + route, {
      method,
      headers: { 'content-type': 'application/json', 'x-bridge-key': cfg.BRIDGE_KEY },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    const err = new Error(`Cannot reach TAMS at ${base} (${e.cause?.code || e.message}). Check the internet connection and the TAMS address.`);
    err.unreachable = true;
    throw err;
  }
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if ([502, 503, 504].includes(res.status) && !json.error) {
    const err = new Error(`TAMS at ${base} is not responding (${res.status}).`);
    err.unreachable = true;
    throw err;
  }
  if (res.status === 401) throw new Error(`TAMS at ${base} rejected the bridge key. Check BRIDGE_KEY matches ERP_BRIDGE_KEY on Vercel.`);
  if (res.status === 404) {
    throw new Error(`${base} does not have the bridge routes yet. Deploy the latest TAMS code there (and check the address is this school's TAMS).`);
  }
  if (res.status === 503 && json.error) throw new Error(`TAMS is not ready: ${json.error}`);
  if (/^\s*</.test(text) && !json.error) {
    throw new Error(`TAMS ${route.split('?')[0]} answered ${res.status} with a web page instead of data. Check the TAMS address, and that middleware.ts lets /api/erp/bridge through without a login.`);
  }
  if (!res.ok) throw new Error(`TAMS ${route} answered ${res.status}: ${json.error || text.slice(0, 200)}`);
  return json;
}

/** A request to TAMS, falling back to the backup address if the main one can't be reached. */
async function tams(cfg, method, route, body) {
  const urls = tamsUrls(cfg);
  const order = [preferred, ...urls.keys()].filter((v, i, a) => v < urls.length && a.indexOf(v) === i);
  let lastError;
  for (const i of order) {
    try {
      const result = await tamsAt(cfg, urls[i], method, route, body);
      if (i !== preferred) {
        log('INFO', `Using the ${i === 0 ? 'main' : 'backup'} TAMS address: ${urls[i]}`);
        preferred = i;
      }
      return result;
    } catch (e) {
      lastError = e;
      if (!e.unreachable) throw e;
      if (i === 0 && urls.length > 1) log('INFO', `${e.message} Trying the backup address.`);
    }
  }
  throw lastError;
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
async function syncTerms(cfg, pool, triggeredBy) {
  try {
    // The whole Term table is small; TAMS picks the previous, current and next terms.
    const { recordset } = await pool.request().query('SELECT ID, type, names, starts, ends FROM dbo.Term');
    return await tams(cfg, 'POST', '/api/erp/bridge/terms', { rows: recordset, triggeredBy });
  } catch (e) {
    throw e; // reported by step()
  }
}

/** Run one sync step; report a failure to TAMS but let the other steps carry on. */
async function step(cfg, triggeredBy, stage, label, work) {
  try {
    const result = await work();
    return result;
  } catch (e) {
    log('ERROR', `${label}: ${e.message}`);
    await tams(cfg, 'POST', '/api/erp/bridge/fail', { stage, error: explainSqlError(e.message), triggeredBy }).catch(() => {});
    return null;
  }
}

async function sendRows(cfg, pool, route, query, triggeredBy) {
  const { recordset } = await pool.request().query(query);
  return tams(cfg, 'POST', route, { rows: recordset, triggeredBy });
}

const syncDepartments = (cfg, pool, by) =>
  sendRows(cfg, pool, '/api/erp/bridge/departments', 'SELECT ID, names FROM dbo.Department', by);

const syncSubjects = (cfg, pool, by) =>
  sendRows(cfg, pool, '/api/erp/bridge/subjects', 'SELECT Code, Names, Department, closed FROM dbo.Subjects', by);

// Only the columns TAMS needs: nothing medical, financial or family-related.
const syncStaff = (cfg, pool, by) =>
  sendRows(cfg, pool, '/api/erp/bridge/staff',
    'SELECT EmpNo, Names, IDNo, Gender, Department, Cell, WEmail, PEmail, Terminated FROM dbo.hrpEmployee', by);

/** Trainer assignments for the terms TAMS linked (previous, current, next). */
async function syncTrainers(cfg, pool, by, termNames) {
  const sql = require('mssql');
  const keys = Array.from(new Set(termNames.map(n => n.toLowerCase().replace(/\s+/g, ''))));
  if (!keys.length) return { skipped: true };
  const request = pool.request();
  keys.forEach((k, i) => request.input(`t${i}`, sql.NVarChar(150), k));
  const { recordset } = await request.query(`
    SELECT ts.EmpNo, ts.Term, d.Class, d.Subject
    FROM dbo.TeacherSubject ts
    JOIN dbo.TeacherSubjectDetails d ON d.Ref = ts.ID
    WHERE LOWER(REPLACE(REPLACE(REPLACE(ts.Term, ' ', ''), CHAR(9), ''), CHAR(160), ''))
          IN (${keys.map((_, i) => `@t${i}`).join(', ')})`);
  return tams(cfg, 'POST', '/api/erp/bridge/trainers', { rows: recordset, triggeredBy: by });
}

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
    throw e; // reported by step()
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
    const by = triggeredBy;

    // Order matters: each step can then find what it links to.
    const t = await step(cfg, by, 'terms', 'Terms', () => syncTerms(cfg, pool, by));
    if (t) {
      const summary = (t.items || []).map(i => `${i.erpName} (${i.position}, ${i.action}${i.differences.length ? ', differs' : ''})`).join('; ');
      log('INFO', `Terms: ${summary || 'none in range'}${(t.duplicates || []).length ? `; skipped duplicates: ${t.duplicates.join(', ')}` : ''}`);
    }

    const d = await step(cfg, by, 'departments', 'Departments', () => syncDepartments(cfg, pool, by));
    if (d) log('INFO', `Departments: ${d.created.length} new, ${d.linked.length + d.unchanged} linked`);

    const sub = await step(cfg, by, 'subjects', 'Subjects', () => syncSubjects(cfg, pool, by));
    if (sub) log('INFO', `Subjects: ${sub.received} in ERP, ${sub.matchedInTams} matched in TAMS`);

    const st = await step(cfg, by, 'staff', 'Staff', () => syncStaff(cfg, pool, by));
    if (st) log('INFO', `Staff: ${st.received} in ERP, ${st.linked} newly linked, ${st.added} added to TAMS`);

    const s = await syncStudents(cfg, pool, by);
    log('INFO', `Students: ${s.fetched} read, ${s.created} new, ${s.updated} updated, ${s.missing} no longer in ERP`);

    const c = await step(cfg, by, 'classes', 'Classes', () => syncClasses(cfg, pool, by));
    if (c) log('INFO', `Classes: ${c.stored} read, ${c.created} new, ${c.renamed} renamed, ${(c.needsDepartment || []).length} need a department in TAMS`);

    if (t && (t.items || []).length) {
      const tr = await step(cfg, by, 'trainers', 'Trainer assignments', () => syncTrainers(cfg, pool, by, t.items.map(i => i.erpName)));
      if (tr) log('INFO', `Trainer assignments: ${tr.added} added, ${tr.alreadyInTams} already in TAMS, ${tr.conflicts.length} conflicts, ${tr.unplaced.reduce((n, u) => n + u.count, 0)} not placed`);
    } else {
      log('INFO', 'Trainer assignments: skipped (no terms linked)');
    }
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
      ['Terms', 'SELECT COUNT(*) AS v FROM dbo.Term'],
      ['Departments', 'SELECT COUNT(*) AS v FROM dbo.Department'],
      ['Subjects', 'SELECT COUNT(*) AS v FROM dbo.Subjects'],
      ['Staff', 'SELECT COUNT(EmpNo) AS v FROM dbo.hrpEmployee'],
      ['Trainer assignments', 'SELECT COUNT(*) AS v FROM dbo.TeacherSubjectDetails'],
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

  const q = new URLSearchParams({ hostname: os.hostname(), version: VERSION });
  const { institution } = readState();
  if (institution) q.set('institution', institution);
  for (const [label, url] of [['TAMS connection', cfg.TAMS_URL], ['TAMS backup address', cfg.TAMS_URL_BACKUP]]) {
    if (!url) continue;
    try {
      await tamsAt(cfg, url, 'GET', `/api/erp/bridge/poll?${q}`);
      line(true, label, url);
    } catch (e) {
      line(false, label, e.message);
    }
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